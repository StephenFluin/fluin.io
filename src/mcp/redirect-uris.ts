// Which redirect URIs an OAuth app may register and use. No imports, so `npm test` can run its spec directly.

/** URI schemes an app may never be redirected to */
const BLOCKED_SCHEMES = new Set([
    'javascript:',
    'data:',
    'vbscript:',
    'file:',
    'about:',
    'blob:',
    'filesystem:',
    'ftp:',
    'ws:',
    'wss:',
]);
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * Whether a redirect URI is one an app may register: HTTPS, HTTP to the user's own computer (native apps, RFC 8252),
 * or an app's own custom scheme. Never a fragment, credentials, or a script-running scheme.
 */
export function isAllowedRedirectUri(value: unknown): value is string {
    if (typeof value !== 'string' || value.length > 2000) {
        return false;
    }
    let url: URL;
    try {
        url = new URL(value);
    } catch {
        return false;
    }
    if (url.hash || value.includes('#') || url.username || url.password) {
        return false;
    }
    if (url.protocol === 'https:') {
        return !!url.hostname;
    }
    if (url.protocol === 'http:') {
        return LOOPBACK_HOSTS.has(url.hostname);
    }
    return /^[a-z][a-z0-9+.-]*:$/.test(url.protocol) && !BLOCKED_SCHEMES.has(url.protocol);
}

/** Whether redirectUri matches one the client registered: exactly, except loopback redirects may use any port */
export function matchesRedirectUri(registered: string[], redirectUri: string) {
    return registered.some((uri) => {
        if (uri === redirectUri) {
            return true;
        }
        try {
            const a = new URL(uri);
            const b = new URL(redirectUri);
            return (
                a.protocol === 'http:' &&
                b.protocol === 'http:' &&
                LOOPBACK_HOSTS.has(a.hostname) &&
                a.hostname === b.hostname &&
                a.pathname === b.pathname &&
                a.search === b.search
            );
        } catch {
            return false;
        }
    });
}

/** Where a redirect URI sends the user, for the consent page: its host, or its scheme for an app link */
export function redirectHost(uri: string) {
    try {
        const url = new URL(uri);
        return (url.host || url.protocol).slice(0, 255);
    } catch {
        return '';
    }
}
