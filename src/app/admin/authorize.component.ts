import { Component, inject, signal } from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { FirebaseService } from './firebase.service';

/** What the server says about an authorization request: the app asking, or why it can't be approved */
interface AuthorizeInfo {
    client?: { name: string; redirectHost: string };
    error?: string;
    redirectTo?: string | null;
}

/**
 * The OAuth consent page an MCP client (like Claude) sends the admin to, so it can draft posts through /mcp.
 * The admin shell has already made sure the admin is signed in. The server checks the request again on approval.
 */
@Component({
    template: `
        <div class="admin-page authorize">
            <h1>Connect an app</h1>
            @if (loading()) {
                <p class="muted">Checking the request...</p>
            } @else if (info()?.client; as client) {
                <p>
                    <strong>{{ client.name }}</strong> wants to read your blog posts and create and edit drafts. It
                    can't delete posts or change ones that are already published.
                </p>
                <p class="muted">
                    The app named itself; that name isn't verified. After you approve, you'll be sent to
                    <strong>{{ client.redirectHost }}</strong>. Only approve if you just started connecting it.
                </p>
                <div class="actions">
                    <button type="button" class="button primary" [disabled]="busy()" (click)="decide(true)">
                        Approve
                    </button>
                    <button type="button" class="button" [disabled]="busy()" (click)="decide(false)">Deny</button>
                </div>
            }
            @if (error()) {
                <p class="error" role="alert">{{ error() }}</p>
                @if (redirectTo(); as url) {
                    <p><a [href]="url">Return to the app</a></p>
                }
            }
            <p><a routerLink="../connections">Connected apps</a></p>
        </div>
    `,
    styles: `
        .actions {
            display: flex;
            gap: 0.5rem;
            margin: 1.5rem 0;
        }
        .error {
            color: #c62828;
        }
    `,
    imports: [RouterLink],
})
export class AuthorizeComponent {
    private firebase = inject(FirebaseService);
    /** The OAuth parameters, exactly as the app sent them */
    private params = Object.fromEntries(
        Object.entries(inject(ActivatedRoute).snapshot.queryParams).filter(([, v]) => typeof v === 'string')
    ) as Record<string, string>;

    loading = signal(true);
    busy = signal(false);
    info = signal<AuthorizeInfo | null>(null);
    error = signal('');
    redirectTo = signal<string | null>(null);

    constructor() {
        this.load();
    }

    private async call(method: 'GET' | 'POST', body?: unknown): Promise<AuthorizeInfo> {
        const token = await this.firebase.auth.currentUser?.getIdToken();
        if (!token) {
            throw new Error('Sign in again.');
        }
        const query = method === 'GET' ? '?' + new URLSearchParams(this.params) : '';
        const response = await fetch(`/api/oauth/authorize${query}`, {
            method,
            headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
            body: body ? JSON.stringify(body) : undefined,
        });
        const data: AuthorizeInfo = await response
            .json()
            .catch(() => ({ error: `The server returned ${response.status}.` }));
        if (!response.ok) {
            this.redirectTo.set(data.redirectTo ?? null);
            throw new Error(data.error || `The server returned ${response.status}.`);
        }
        return data;
    }

    private async load() {
        try {
            this.info.set(await this.call('GET'));
        } catch (e) {
            this.error.set(e instanceof Error ? e.message : String(e));
        } finally {
            this.loading.set(false);
        }
    }

    async decide(approve: boolean) {
        this.busy.set(true);
        this.error.set('');
        try {
            const { redirectTo } = await this.call('POST', { params: this.params, approve });
            if (redirectTo) {
                window.location.assign(redirectTo);
                return;
            }
        } catch (e) {
            this.error.set(e instanceof Error ? e.message : String(e));
        }
        this.busy.set(false);
    }
}
