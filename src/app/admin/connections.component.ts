import { Component, inject, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { RouterLink } from '@angular/router';
import { FirebaseService } from './firebase.service';

interface Connection {
    id: string;
    clientName: string;
    redirectHost: string;
    createdAt: string;
    lastUsedAt: string;
}

/** Apps connected to the blog's MCP server (fluin.io/mcp), and a way to disconnect them */
@Component({
    template: `
        <div class="admin-page connections">
            <header class="toolbar">
                <a routerLink="..">← Posts</a>
                <h1>Connected apps</h1>
            </header>
            <p class="muted">
                Apps like Claude can draft posts through the MCP server at <code>https://fluin.io/mcp</code>. Add it as
                a custom connector; you'll be asked to approve it here.
            </p>
            @if (connections() === null) {
                <p class="muted">Loading...</p>
            } @else if (!connections()!.length) {
                <p>No apps are connected.</p>
            } @else {
                <ul class="connection-list">
                    @for (c of connections(); track c.id) {
                        <li>
                            <div>
                                <strong>{{ c.clientName }}</strong> <span class="muted">({{ c.redirectHost }})</span>
                                <div class="muted">
                                    Connected {{ c.createdAt | date: 'mediumDate' }} · last used
                                    {{ c.lastUsedAt | date: 'medium' }}
                                </div>
                            </div>
                            <button type="button" class="button small danger" (click)="disconnect(c)">
                                Disconnect
                            </button>
                        </li>
                    }
                </ul>
            }
            <p class="error" role="alert">{{ error() }}</p>
        </div>
    `,
    styles: `
        .connection-list {
            list-style: none;
            padding: 0;
        }
        .connection-list li {
            display: flex;
            justify-content: space-between;
            align-items: center;
            gap: 1rem;
            padding: 0.75rem 0;
            border-bottom: 1px solid rgba(128, 128, 128, 0.3);
        }
        .error {
            color: #c62828;
        }
    `,
    imports: [RouterLink, DatePipe],
})
export class ConnectionsComponent {
    private firebase = inject(FirebaseService);
    connections = signal<Connection[] | null>(null);
    error = signal('');

    constructor() {
        this.load();
    }

    private async call(path: string, method = 'GET') {
        const token = await this.firebase.auth.currentUser?.getIdToken();
        if (!token) {
            throw new Error('Sign in again.');
        }
        const response = await fetch(`/api/oauth/${path}`, { method, headers: { Authorization: `Bearer ${token}` } });
        if (!response.ok) {
            throw new Error(`The server returned ${response.status}.`);
        }
        return response.json();
    }

    private async load() {
        try {
            this.connections.set(await this.call('grants'));
        } catch (e) {
            this.error.set(`Couldn't load connected apps: ${e instanceof Error ? e.message : e}`);
        }
    }

    async disconnect(connection: Connection) {
        if (!confirm(`Disconnect ${connection.clientName}? It will need your approval to connect again.`)) {
            return;
        }
        try {
            await this.call(`grants/${encodeURIComponent(connection.id)}`, 'DELETE');
            await this.load();
        } catch (e) {
            this.error.set(`Not disconnected: ${e instanceof Error ? e.message : e}`);
        }
    }
}
