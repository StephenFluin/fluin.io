// OAuth 2.1 for the MCP server, so apps like Claude can connect to /mcp after the admin signs in and approves them,
// as the MCP authorization spec describes:
//
// 1. The app finds this server from /mcp's 401 (RFC 9728 protected resource metadata, then RFC 8414 authorization
//    server metadata).
// 2. It registers itself (RFC 7591). Clients are public: no secrets. A registration alone grants nothing.
// 3. It sends the user to /admin/authorize, the consent page, which only the admin account can use. It shows which app
//    is asking and where it will send them back.
// 4. The app exchanges the single-use code (PKCE S256 required) at /oauth/token for an hour-long access token and a
//    refresh token that rotates on every use. Replaying a used code or an old refresh token ends the whole approval,
//    in case it was stolen.
//
// Everything is kept in the realtime db under _oauth/, which only the admin SDK (and the admin account) can read.
// Codes and tokens are stored as SHA-256 hashes, never as themselves.
import express, { type NextFunction, type Request, type Response, Router } from 'express';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { Database } from 'firebase-admin/database';
import { isAllowedRedirectUri, matchesRedirectUri, redirectHost } from './redirect-uris';
import { ipLimit } from './rate-limit';

const ACCESS_TOKEN_SECONDS = 60 * 60;
/** Refresh tokens last this long after their last use */
const REFRESH_TOKEN_DAYS = 90;
const CODE_SECONDS = 5 * 60;
const MAX_REDIRECT_URIS = 10;
const MAX_CLIENTS = 200;
/** Registrations never approved are forgotten after this */
const UNUSED_CLIENT_MS = 3 * 24 * 60 * 60 * 1000;
export const SCOPE = 'posts';
const RESOURCE_NAME = 'fluin.io blog';

const DAY_MS = 24 * 60 * 60 * 1000;

interface StoredClient {
    name: string;
    redirectUris: string[];
    createdAt: number;
}

interface StoredCode {
    clientId: string;
    redirectUri: string;
    codeChallenge: string;
    expiresAt: number;
    usedAt?: number;
    grantId?: string;
}

interface StoredGrant {
    clientId: string;
    clientName: string;
    redirectHost: string;
    refreshHash: string;
    previousRefreshHash?: string;
    refreshExpiresAt: number;
    createdAt: number;
    lastUsedAt: number;
    revokedAt?: number;
    /** Access token hashes this approval issued, with when each expires, so they can be cleared out */
    tokens?: Record<string, number>;
}

interface StoredToken {
    grantId: string;
    expiresAt: number;
}

/** Who an access token acts for */
export interface TokenPrincipal {
    grantId: string;
    clientName: string;
    expiresAt: number;
}

const hash = (token: string) => createHash('sha256').update(token).digest('base64url');
const sha256Base64Url = (text: string) => createHash('sha256').update(text).digest('base64url');

/** A display name without control characters, or '' if none was given */
const cleanName = (value: unknown) =>
    typeof value === 'string'
        ? value
              .replace(/[\p{Cc}\p{Cf}]/gu, '')
              .trim()
              .slice(0, 100)
        : '';

/** The redirect URI with the given parameters added */
const withParams = (redirectUri: string, params: Record<string, string | null>) => {
    const url = new URL(redirectUri);
    for (const [key, value] of Object.entries(params)) {
        if (value !== null) url.searchParams.set(key, value);
    }
    return url.toString();
};

/**
 * This server's public origin: PUBLIC_ORIGIN if set, the request's own origin on localhost (development), and
 * https://fluin.io otherwise. App Hosting forwards with a Cloud Run Host header, so production can't trust it.
 */
export const publicOrigin = (req: Request) => {
    const configured = process.env['PUBLIC_ORIGIN'];
    if (configured) {
        return configured.replace(/\/$/, '');
    }
    return ['localhost', '127.0.0.1', '[::1]'].includes(req.hostname)
        ? `${req.protocol}://${req.get('host')}`
        : 'https://fluin.io';
};

const mcpResource = (req: Request) => publicOrigin(req) + '/mcp';
const isOurResource = (req: Request, resource: string) => resource.replace(/\/$/, '') === mcpResource(req);

/** Where /mcp's 401s point clients to discover how to sign in (RFC 9728) */
export const resourceMetadataUrl = (req: Request) => publicOrigin(req) + '/.well-known/oauth-protected-resource/mcp';

class OAuthError extends Error {
    constructor(
        readonly error: string,
        description: string,
        readonly status = 400
    ) {
        super(description);
    }
}

interface AuthorizationRequest {
    clientId: string;
    client: StoredClient;
    redirectUri: string;
    state: string | null;
    codeChallenge: string;
}

type AuthorizationCheck =
    | { ok: true; request: AuthorizationRequest }
    /** The client or redirect URI can't be trusted: show the error, never redirect */
    | { ok: false; error: string; redirectTo: null }
    /** A problem the app should hear about: send the user back with the error */
    | { ok: false; error: string; redirectTo: string };

export function createOAuth(options: {
    getDatabase: () => Database | null;
    /** Whether the request carries the admin's Firebase ID token */
    isAdminRequest: (req: Request) => Promise<boolean>;
}) {
    const db = () => {
        const database = options.getDatabase();
        if (!database) {
            throw new Error('The database is unavailable');
        }
        return database;
    };
    const ref = (path: string) => db().ref(`_oauth/${path}`);
    const read = async <T>(path: string) => (await ref(path).get()).val() as T | null;

    async function getClient(clientId: unknown): Promise<StoredClient | null> {
        if (typeof clientId !== 'string' || !/^fic_[A-Za-z0-9_-]{22}$/.test(clientId)) {
            return null;
        }
        return read<StoredClient>(`clients/${clientId}`);
    }

    /** Validates an authorization request's parameters (RFC 6749 4.1.1, with PKCE and RFC 8707) */
    async function checkAuthorizationRequest(
        params: Record<string, unknown>,
        req: Request
    ): Promise<AuthorizationCheck> {
        const str = (key: string) => (typeof params[key] === 'string' ? (params[key] as string) : null);
        const clientId = str('client_id');
        const client = await getClient(clientId);
        if (!client || !clientId) {
            return {
                ok: false,
                error: 'This app is not registered, or its registration has expired.',
                redirectTo: null,
            };
        }
        const requested = str('redirect_uri');
        const redirectUri = requested ?? (client.redirectUris.length === 1 ? client.redirectUris[0] : null);
        if (!redirectUri || !matchesRedirectUri(client.redirectUris, redirectUri)) {
            return { ok: false, error: "The app's redirect address doesn't match its registration.", redirectTo: null };
        }
        const state = str('state');
        const fail = (error: string, description: string): AuthorizationCheck => ({
            ok: false,
            error: description,
            redirectTo: withParams(redirectUri, {
                error,
                error_description: description,
                state,
                iss: publicOrigin(req),
            }),
        });
        if (str('response_type') !== 'code') {
            return fail('unsupported_response_type', 'Only the authorization code flow is supported.');
        }
        const challenge = str('code_challenge');
        if (str('code_challenge_method') !== 'S256' || !challenge || !/^[A-Za-z0-9_-]{43,128}$/.test(challenge)) {
            return fail('invalid_request', 'PKCE with code_challenge_method S256 is required.');
        }
        if (state !== null && state.length > 1000) {
            return fail('invalid_request', 'state is too long.');
        }
        const resource = str('resource');
        if (resource !== null && !isOurResource(req, resource)) {
            return fail('invalid_target', `This server only issues tokens for ${mcpResource(req)}.`);
        }
        return { ok: true, request: { clientId, client, redirectUri, state, codeChallenge: challenge } };
    }

    /** Ends an approval. Its access tokens stop working at once, since every check reads the approval. */
    async function revokeGrant(grantId: string) {
        if (!/^[0-9a-f-]{36}$/.test(grantId) || !(await read<StoredGrant>(`grants/${grantId}`))) {
            return false;
        }
        await ref(`grants/${grantId}/revokedAt`).set(Date.now());
        return true;
    }

    async function issueAccessToken(grantId: string) {
        const token = 'fia_' + randomBytes(32).toString('base64url');
        const expiresAt = Date.now() + ACCESS_TOKEN_SECONDS * 1000;
        const tokenHash = hash(token);
        await db()
            .ref('_oauth')
            .update({
                [`tokens/${tokenHash}`]: { grantId, expiresAt } satisfies StoredToken,
                [`grants/${grantId}/tokens/${tokenHash}`]: expiresAt,
            });
        return token;
    }

    /** Deletes this approval's access tokens that expired over a day ago */
    async function clearExpiredTokens(grantId: string) {
        const tokens = (await read<Record<string, number>>(`grants/${grantId}/tokens`)) ?? {};
        const changes: Record<string, null> = {};
        for (const [tokenHash, expiresAt] of Object.entries(tokens)) {
            if (expiresAt < Date.now() - DAY_MS) {
                changes[`tokens/${tokenHash}`] = null;
                changes[`grants/${grantId}/tokens/${tokenHash}`] = null;
            }
        }
        if (Object.keys(changes).length) {
            await db().ref('_oauth').update(changes);
        }
    }

    const tokenResponse = (accessToken: string, refreshToken: string) => ({
        access_token: accessToken,
        token_type: 'Bearer',
        expires_in: ACCESS_TOKEN_SECONDS,
        refresh_token: refreshToken,
        scope: SCOPE,
    });

    async function exchangeCode(body: Record<string, unknown>, req: Request) {
        const { code, redirect_uri, client_id, code_verifier, resource } = body;
        if (
            typeof code !== 'string' ||
            typeof client_id !== 'string' ||
            typeof code_verifier !== 'string' ||
            typeof redirect_uri !== 'string'
        ) {
            throw new OAuthError('invalid_request', 'code, client_id, redirect_uri and code_verifier are required.');
        }
        if (!/^[A-Za-z0-9._~-]{43,128}$/.test(code_verifier)) {
            throw new OAuthError('invalid_request', 'code_verifier is malformed.');
        }
        if (resource !== undefined && !isOurResource(req, String(resource))) {
            throw new OAuthError('invalid_target', `Tokens are only issued for ${mcpResource(req)}.`);
        }
        if (code.length > 200) {
            throw new OAuthError('invalid_grant', 'The code is invalid.');
        }
        const client = await getClient(client_id);
        if (!client) {
            throw new OAuthError('invalid_client', 'Unknown client.', 401);
        }

        // Use the code up in a transaction, so it can only ever be exchanged once
        const grantId = randomUUID();
        let outcome = 'missing' as 'missing' | 'used' | 'ok';
        let stored: StoredCode | null = null;
        const result = await ref(`codes/${hash(code)}`).transaction((current: StoredCode | null) => {
            stored = current;
            if (current === null) {
                outcome = 'missing';
                return null;
            }
            if (current.usedAt) {
                outcome = 'used';
                return undefined;
            }
            outcome = 'ok';
            return { ...current, usedAt: Date.now(), grantId };
        });
        const row = stored as StoredCode | null;
        if (outcome === 'used' && row) {
            // A replayed code may have been stolen: undo what it granted
            if (row.grantId) await revokeGrant(row.grantId);
            throw new OAuthError('invalid_grant', 'The code was already used.');
        }
        if (outcome !== 'ok' || !result.committed || !row || row.clientId !== client_id) {
            throw new OAuthError('invalid_grant', 'The code is invalid.');
        }
        if (row.expiresAt < Date.now()) {
            throw new OAuthError('invalid_grant', 'The code has expired.');
        }
        if (row.redirectUri !== redirect_uri) {
            throw new OAuthError('invalid_grant', "redirect_uri doesn't match the authorization request.");
        }
        if (sha256Base64Url(code_verifier) !== row.codeChallenge) {
            throw new OAuthError('invalid_grant', "code_verifier doesn't match the code_challenge.");
        }

        const refreshToken = 'fir_' + randomBytes(32).toString('base64url');
        const now = Date.now();
        await db()
            .ref('_oauth')
            .update({
                [`refresh/${hash(refreshToken)}`]: { grantId },
                [`grants/${grantId}`]: {
                    clientId: client_id,
                    clientName: client.name,
                    redirectHost: redirectHost(row.redirectUri),
                    refreshHash: hash(refreshToken),
                    refreshExpiresAt: now + REFRESH_TOKEN_DAYS * DAY_MS,
                    createdAt: now,
                    lastUsedAt: now,
                } satisfies StoredGrant,
            });
        const accessToken = await issueAccessToken(grantId);
        clearOldCodes().catch((e) => console.error('Clearing old OAuth codes failed', e));
        return tokenResponse(accessToken, refreshToken);
    }

    async function refresh(body: Record<string, unknown>) {
        const { refresh_token, client_id } = body;
        if (typeof refresh_token !== 'string' || typeof client_id !== 'string') {
            throw new OAuthError('invalid_request', 'refresh_token and client_id are required.');
        }
        const invalid = () => new OAuthError('invalid_grant', 'The refresh token is invalid, expired, or revoked.');
        const match = /^fir_[A-Za-z0-9_-]{43}$/.test(refresh_token)
            ? await read<{ grantId: string }>(`refresh/${hash(refresh_token)}`)
            : null;
        if (!match) {
            throw invalid();
        }
        const presented = hash(refresh_token);
        const newRefresh = 'fir_' + randomBytes(32).toString('base64url');
        let outcome = 'missing' as 'missing' | 'replayed' | 'wrong-client' | 'ok';
        let before: StoredGrant | null = null;
        // Rotate in a transaction, so a refresh token works exactly once
        const result = await ref(`grants/${match.grantId}`).transaction((grant: StoredGrant | null) => {
            before = grant;
            if (grant === null) {
                outcome = 'missing';
                return null;
            }
            if (grant.revokedAt || grant.refreshExpiresAt < Date.now()) {
                outcome = 'missing';
                return undefined;
            }
            if (grant.refreshHash !== presented) {
                outcome = 'replayed';
                return undefined;
            }
            if (grant.clientId !== client_id) {
                outcome = 'wrong-client';
                return undefined;
            }
            outcome = 'ok';
            return {
                ...grant,
                previousRefreshHash: presented,
                refreshHash: hash(newRefresh),
                refreshExpiresAt: Date.now() + REFRESH_TOKEN_DAYS * DAY_MS,
                lastUsedAt: Date.now(),
            };
        });
        const grant = before as StoredGrant | null;
        if (outcome === 'replayed') {
            // An already-rotated refresh token was used again: it may have been stolen, so end the approval
            await revokeGrant(match.grantId);
            throw invalid();
        }
        if (outcome === 'wrong-client') {
            throw new OAuthError('invalid_grant', 'The refresh token belongs to another client.');
        }
        if (outcome !== 'ok' || !result.committed || !grant) {
            throw invalid();
        }
        // Keep the old token findable (so a replay is caught), and forget the one before it
        await db()
            .ref('_oauth')
            .update({
                [`refresh/${hash(newRefresh)}`]: { grantId: match.grantId },
                ...(grant.previousRefreshHash ? { [`refresh/${grant.previousRefreshHash}`]: null } : {}),
            });
        await clearExpiredTokens(match.grantId);
        const accessToken = await issueAccessToken(match.grantId);
        return tokenResponse(accessToken, newRefresh);
    }

    async function clearOldCodes() {
        const codes = (await read<Record<string, StoredCode>>('codes')) ?? {};
        const changes: Record<string, null> = {};
        for (const [codeHash, code] of Object.entries(codes)) {
            if (code.expiresAt < Date.now() - DAY_MS) changes[`codes/${codeHash}`] = null;
        }
        if (Object.keys(changes).length) await db().ref('_oauth').update(changes);
    }

    /** Forgets registrations a few days old that were never approved, or whose approvals have all ended */
    async function clearUnusedClients() {
        const [clients, grants] = await Promise.all([
            read<Record<string, StoredClient>>('clients'),
            read<Record<string, StoredGrant>>('grants'),
        ]);
        const inUse = new Set(
            Object.values(grants ?? {})
                .filter((g) => !g.revokedAt && g.refreshExpiresAt > Date.now())
                .map((g) => g.clientId)
        );
        const changes: Record<string, null> = {};
        for (const [id, client] of Object.entries(clients ?? {})) {
            if (!inUse.has(id) && client.createdAt < Date.now() - UNUSED_CLIENT_MS) changes[`clients/${id}`] = null;
        }
        // Ended approvals are kept a while so a replayed token is still recognized, then dropped
        for (const [id, grant] of Object.entries(grants ?? {})) {
            const ended = grant.revokedAt ?? grant.refreshExpiresAt;
            if (ended < Date.now() - 30 * DAY_MS) {
                changes[`grants/${id}`] = null;
                changes[`refresh/${grant.refreshHash}`] = null;
                if (grant.previousRefreshHash) changes[`refresh/${grant.previousRefreshHash}`] = null;
                for (const tokenHash of Object.keys(grant.tokens ?? {})) changes[`tokens/${tokenHash}`] = null;
            }
        }
        if (Object.keys(changes).length) await db().ref('_oauth').update(changes);
        return Object.keys(clients ?? {}).length - Object.keys(changes).filter((k) => k.startsWith('clients/')).length;
    }

    /** The approval behind an access token, or null if it's unknown, expired, or revoked */
    async function verifyAccessToken(token: string): Promise<TokenPrincipal | null> {
        if (!/^fia_[A-Za-z0-9_-]{43}$/.test(token)) {
            return null;
        }
        const stored = await read<StoredToken>(`tokens/${hash(token)}`);
        if (!stored || stored.expiresAt < Date.now()) {
            return null;
        }
        const grant = await read<StoredGrant>(`grants/${stored.grantId}`);
        if (!grant || grant.revokedAt || grant.refreshExpiresAt < Date.now()) {
            return null;
        }
        return { grantId: stored.grantId, clientName: grant.clientName, expiresAt: stored.expiresAt };
    }

    // -------------------------------------------------------------------------------------------------------------
    // Routes

    /** Lets browser-based MCP clients call discovery and token endpoints. No cookies are used. */
    const cors = (req: Request, res: Response, next: NextFunction) => {
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, MCP-Protocol-Version');
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
        if (req.method === 'OPTIONS') {
            res.status(204).end();
            return;
        }
        next();
    };

    const noStore = (_req: Request, res: Response, next: NextFunction) => {
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('Pragma', 'no-cache');
        next();
    };

    const router = Router();

    const protectedResource = (req: Request, res: Response) => {
        res.json({
            resource: mcpResource(req),
            authorization_servers: [publicOrigin(req)],
            scopes_supported: [SCOPE],
            bearer_methods_supported: ['header'],
            resource_name: RESOURCE_NAME,
        });
    };
    router.use('/.well-known', cors);
    router.get('/.well-known/oauth-protected-resource', protectedResource);
    router.get('/.well-known/oauth-protected-resource/mcp', protectedResource);
    router.get('/.well-known/oauth-authorization-server', (req, res) => {
        const origin = publicOrigin(req);
        res.json({
            issuer: origin,
            authorization_endpoint: origin + '/admin/authorize',
            token_endpoint: origin + '/oauth/token',
            registration_endpoint: origin + '/oauth/register',
            revocation_endpoint: origin + '/oauth/revoke',
            response_types_supported: ['code'],
            grant_types_supported: ['authorization_code', 'refresh_token'],
            code_challenge_methods_supported: ['S256'],
            token_endpoint_auth_methods_supported: ['none'],
            revocation_endpoint_auth_methods_supported: ['none'],
            scopes_supported: [SCOPE],
            authorization_response_iss_parameter_supported: true,
        });
    });

    const oauth = Router();
    oauth.use(cors, noStore);
    oauth.use(express.json({ limit: '16kb' }));
    oauth.use(express.urlencoded({ extended: false, limit: '16kb' }));

    // RFC 7591 dynamic client registration, open to anyone, as MCP clients expect. A registration alone grants
    // nothing: the admin still has to sign in and approve the app.
    oauth.post('/register', ipLimit('oauth-register', 10), async (req, res) => {
        const body = req.body ?? {};
        const redirectUris = body.redirect_uris;
        const authMethod = body.token_endpoint_auth_method ?? 'none';
        const grantTypes: unknown = body.grant_types ?? ['authorization_code', 'refresh_token'];
        if (
            !Array.isArray(redirectUris) ||
            redirectUris.length === 0 ||
            redirectUris.length > MAX_REDIRECT_URIS ||
            !redirectUris.every(isAllowedRedirectUri)
        ) {
            res.status(400).json({
                error: 'invalid_redirect_uri',
                error_description: `Give 1-${MAX_REDIRECT_URIS} redirect_uris: https, http on localhost, or an app's own scheme, without fragments.`,
            });
            return;
        }
        if (
            authMethod !== 'none' ||
            !Array.isArray(grantTypes) ||
            !grantTypes.every((g) => g === 'authorization_code' || g === 'refresh_token')
        ) {
            res.status(400).json({
                error: 'invalid_client_metadata',
                error_description:
                    'Only public clients (token_endpoint_auth_method "none") using authorization_code and refresh_token are supported.',
            });
            return;
        }
        if ((await clearUnusedClients()) >= MAX_CLIENTS) {
            res.status(503).json({ error: 'temporarily_unavailable', error_description: 'Too many registered apps.' });
            return;
        }
        const id = 'fic_' + randomBytes(16).toString('base64url');
        const name = cleanName(body.client_name) || 'Unnamed app';
        await ref(`clients/${id}`).set({ name, redirectUris, createdAt: Date.now() } satisfies StoredClient);
        res.status(201).json({
            client_id: id,
            client_id_issued_at: Math.floor(Date.now() / 1000),
            client_name: name,
            redirect_uris: redirectUris,
            token_endpoint_auth_method: 'none',
            grant_types: grantTypes,
            response_types: ['code'],
        });
    });

    oauth.post('/token', ipLimit('oauth-token', 60), async (req, res) => {
        const body = (req.body ?? {}) as Record<string, unknown>;
        try {
            if (body['grant_type'] === 'authorization_code') {
                res.json(await exchangeCode(body, req));
            } else if (body['grant_type'] === 'refresh_token') {
                res.json(await refresh(body));
            } else {
                throw new OAuthError('unsupported_grant_type', 'Use authorization_code or refresh_token.');
            }
        } catch (e) {
            if (e instanceof OAuthError) {
                res.status(e.status).json({ error: e.error, error_description: e.message });
                return;
            }
            throw e;
        }
    });

    // RFC 7009: revoking either token ends the whole approval. Always 200.
    oauth.post('/revoke', ipLimit('oauth-revoke', 60), async (req, res) => {
        const token = req.body?.token;
        if (typeof token === 'string' && token.length < 200) {
            const tokenHash = hash(token);
            const [access, refreshed] = await Promise.all([
                read<StoredToken>(`tokens/${tokenHash}`),
                read<{ grantId: string }>(`refresh/${tokenHash}`),
            ]);
            const grantId = access?.grantId ?? refreshed?.grantId;
            if (grantId) await revokeGrant(grantId);
        }
        res.status(200).end();
    });

    router.use('/oauth', oauth);

    // The admin's side: what the consent page shows, the decision, and the list of connected apps.
    // Only a Firebase sign-in as the admin (never an MCP access token) can approve an app.
    const admin = Router();
    admin.use(noStore, express.json({ limit: '16kb' }), ipLimit('oauth-admin', 60), async (req, res, next) => {
        if (!(await options.isAdminRequest(req))) {
            res.status(403).json({ error: 'Only the site admin can do this.', redirectTo: null });
            return;
        }
        next();
    });

    admin.get('/authorize', async (req, res) => {
        const check = await checkAuthorizationRequest(req.query as Record<string, unknown>, req);
        if (!check.ok) {
            res.status(400).json({ error: check.error, redirectTo: check.redirectTo });
            return;
        }
        res.json({
            client: { name: check.request.client.name, redirectHost: redirectHost(check.request.redirectUri) },
        });
    });

    admin.post('/authorize', async (req, res) => {
        const { params, approve } = req.body ?? {};
        if (typeof params !== 'object' || !params || typeof approve !== 'boolean') {
            res.status(400).json({ error: 'Give params and approve', redirectTo: null });
            return;
        }
        const check = await checkAuthorizationRequest(params, req);
        if (!check.ok) {
            res.status(400).json({ error: check.error, redirectTo: check.redirectTo });
            return;
        }
        const { clientId, redirectUri, state, codeChallenge } = check.request;
        const iss = publicOrigin(req);
        if (!approve) {
            res.json({ redirectTo: withParams(redirectUri, { error: 'access_denied', state, iss }) });
            return;
        }
        const code = randomBytes(32).toString('base64url');
        await ref(`codes/${hash(code)}`).set({
            clientId,
            redirectUri,
            codeChallenge,
            expiresAt: Date.now() + CODE_SECONDS * 1000,
        } satisfies StoredCode);
        res.json({ redirectTo: withParams(redirectUri, { code, state, iss }) });
    });

    admin.get('/grants', async (_req, res) => {
        const grants = (await read<Record<string, StoredGrant>>('grants')) ?? {};
        res.json(
            Object.entries(grants)
                .filter(([, g]) => !g.revokedAt && g.refreshExpiresAt > Date.now())
                .sort(([, a], [, b]) => b.createdAt - a.createdAt)
                .map(([id, g]) => ({
                    id,
                    clientName: g.clientName,
                    redirectHost: g.redirectHost,
                    createdAt: new Date(g.createdAt).toISOString(),
                    lastUsedAt: new Date(g.lastUsedAt).toISOString(),
                }))
        );
    });

    admin.delete('/grants/:id', async (req, res) => {
        if (!(await revokeGrant(String(req.params['id'])))) {
            res.status(404).json({ error: 'Connected app not found' });
            return;
        }
        res.json({ status: 'ok' });
    });

    router.use('/api/oauth', admin);

    router.use(['/oauth', '/api/oauth'], (error: unknown, _req: Request, res: Response, _next: NextFunction) => {
        const err = error as { type?: string } | null;
        if (err?.type === 'entity.parse.failed' || err?.type === 'entity.too.large') {
            res.status(400).json({ error: 'invalid_request', error_description: 'Malformed request' });
            return;
        }
        console.error('OAuth request failed', err);
        res.status(500).json({ error: 'server_error' });
    });

    return { router, verifyAccessToken };
}
