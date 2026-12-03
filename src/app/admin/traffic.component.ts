import { Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';

import {
    MARKDOWN_READS_PATH,
    agentTotals,
    dateTimeKey,
    lastDays,
    topAgent,
    unknownReads,
    type MarkdownReads,
    type ReadCounts,
} from '../shared/markdown-reads';
import { PostService } from '../shared/post.service';
import { FirebaseService } from './firebase.service';

const CHART_DAYS = 30;

/** Who reads /llms.txt and the markdown versions of posts, from the counts the server keeps at markdownReads */
@Component({
    template: `
        <div class="admin-page traffic">
            <header class="toolbar">
                <a routerLink="..">← Posts</a>
                <h1>Markdown traffic</h1>
                <p class="muted">
                    Reads of <a href="/llms.txt" target="_blank" rel="noopener">/llms.txt</a> and each post's .md version.
                    Updates live. Days and times are US Central.
                </p>
                <p class="muted">
                    Reads are counted as they happen, but the agent stays <code>unknown</code> because App Hosting's CDN
                    hides it from the server. Pull data matches reads to App Hosting's request logs (kept 30 days) to fill
                    in the agent.
                </p>
                <div class="pull">
                    <button type="button" (click)="pull()" [disabled]="pulling()">
                        {{ pulling() ? 'Pulling...' : 'Pull data' }}
                    </button>
                    <span class="muted" role="status">
                        @if (pullMessage(); as message) {
                            {{ message }}
                        } @else if (reads()?.enrichedAt; as enrichedAt) {
                            Last pulled {{ formatTime(enrichedAt) }}.
                        } @else {
                            Never pulled.
                        }
                    </span>
                </div>
            </header>

            @if (error(); as error) {
                <p class="error" role="alert">
                    Couldn't load traffic: {{ error }}. If it's a permission error, the database rules for
                    <code>markdownReads</code> haven't been deployed yet.
                </p>
            } @else if (reads() === undefined) {
                <p class="muted">Loading traffic...</p>
            } @else if (!allTime()) {
                <p class="muted">
                    No reads yet. Counting starts once this version is live, and only in production, not on a local server.
                </p>
            } @else {
                <dl class="totals">
                    <div>
                        <dt>All time</dt>
                        <dd>{{ allTime() }}</dd>
                    </div>
                    <div>
                        <dt>Last 7 days</dt>
                        <dd>{{ lastWeek() }}</dd>
                    </div>
                    <div>
                        <dt>Last 30 days</dt>
                        <dd>{{ lastMonth() }}</dd>
                    </div>
                    <div>
                        <dt>llms.txt</dt>
                        <dd>{{ reads()?.llms?.total ?? 0 }}</dd>
                    </div>
                    <div>
                        <dt>Agent unknown</dt>
                        <dd>{{ unknown() }}</dd>
                    </div>
                </dl>

                <section aria-labelledby="daily-heading">
                    <h2 id="daily-heading">Reads per day</h2>
                    <ol class="chart" aria-label="Reads per day for the last 30 days">
                        @for (day of daily(); track day.date) {
                            <li [title]="day.date + ': ' + day.count">
                                <span class="bar" [style.height.%]="day.height"></span>
                                <span class="visually-hidden">{{ day.date }}: {{ day.count }}</span>
                            </li>
                        }
                    </ol>
                    <div class="chart-axis muted" aria-hidden="true">
                        <span>{{ daily()[0].date }}</span>
                        <span>{{ daily()[daily().length - 1].date }}</span>
                    </div>
                </section>

                <div class="tables">
                    <section aria-labelledby="agents-heading">
                        <h2 id="agents-heading">By agent</h2>
                        <table>
                            <thead>
                                <tr>
                                    <th scope="col">Agent</th>
                                    <th scope="col" class="number">Reads</th>
                                    <th scope="col" class="number">Share</th>
                                </tr>
                            </thead>
                            <tbody>
                                @for (row of agents(); track row.agent) {
                                    <tr>
                                        <td>{{ row.agent }}</td>
                                        <td class="number">{{ row.count }}</td>
                                        <td class="number">{{ row.share }}%</td>
                                    </tr>
                                }
                            </tbody>
                        </table>
                    </section>

                    <section aria-labelledby="posts-heading">
                        <h2 id="posts-heading">By page</h2>
                        <table>
                            <thead>
                                <tr>
                                    <th scope="col">Page</th>
                                    <th scope="col" class="number">Reads</th>
                                    <th scope="col">Top agent</th>
                                    <th scope="col">Last read (CT)</th>
                                </tr>
                            </thead>
                            <tbody>
                                @for (row of pages(); track row.key) {
                                    <tr>
                                        <td>
                                            <a [href]="row.url" target="_blank" rel="noopener">{{ row.title }}</a>
                                        </td>
                                        <td class="number">{{ row.counts.total ?? 0 }}</td>
                                        <td>{{ row.topAgent ?? '–' }}</td>
                                        <td class="date">{{ row.lastRead }}</td>
                                    </tr>
                                }
                            </tbody>
                        </table>
                    </section>
                </div>
            }
        </div>
    `,
    styles: `
        .traffic {
            max-width: 1100px;
        }
        .toolbar {
            display: flex;
            flex-direction: column;
            gap: 8px;
        }
        .toolbar h1 {
            font-size: 32px;
        }
        h2 {
            margin: 32px 0 12px;
            font-size: 18px;
        }
        h2::after {
            content: none;
        }
        .error {
            color: #b42318;
        }
        .pull {
            display: flex;
            flex-wrap: wrap;
            align-items: center;
            gap: 8px 16px;
            margin-top: 8px;
        }
        .totals {
            display: flex;
            flex-wrap: wrap;
            gap: 16px 48px;
            margin: 24px 0 0;
        }
        .totals dt {
            color: var(--muted-text-color);
            font-size: 14px;
        }
        .totals dd {
            margin: 0;
            font-size: 28px;
            font-weight: bold;
            font-variant-numeric: tabular-nums;
        }
        .chart {
            display: flex;
            align-items: flex-end;
            gap: 3px;
            height: 120px;
            padding: 0;
            list-style: none;
            border-bottom: 1px solid var(--border-color);
        }
        .chart li {
            flex: 1;
            height: 100%;
            display: flex;
            align-items: flex-end;
        }
        .bar {
            width: 100%;
            min-height: 1px;
            background: var(--link-color);
            border-radius: 2px 2px 0 0;
        }
        .chart-axis {
            display: flex;
            justify-content: space-between;
            margin-top: 4px;
            font-family: var(--font-mono);
        }
        .tables {
            display: grid;
            grid-template-columns: minmax(0, 1fr) minmax(0, 2fr);
            gap: 0 40px;
        }
        @media (max-width: 800px) {
            .tables {
                grid-template-columns: minmax(0, 1fr);
            }
        }
        table {
            width: 100%;
            border-collapse: collapse;
            font-size: 14px;
        }
        th {
            text-align: left;
            color: var(--muted-text-color);
            font-weight: normal;
        }
        th,
        td {
            padding: 8px 8px 8px 0;
            border-bottom: 1px solid var(--border-color);
            vertical-align: top;
        }
        .number {
            text-align: right;
            font-variant-numeric: tabular-nums;
        }
        .date {
            font-family: var(--font-mono);
            white-space: nowrap;
        }
    `,
    imports: [RouterLink],
})
export class TrafficComponent {
    private readonly postList = inject(PostService).postList;

    /** undefined while loading, null when nothing has been counted yet */
    readonly reads = signal<MarkdownReads | null | undefined>(undefined);
    readonly error = signal<string | null>(null);
    readonly pulling = signal(false);
    readonly pullMessage = signal<string | null>(null);
    private readonly firebase = inject(FirebaseService);

    readonly unknown = computed(() => unknownReads(this.reads() ?? {}));

    readonly allTime = computed(() => {
        const reads = this.reads();
        return (reads?.llms?.total ?? 0) + Object.values(reads?.posts ?? {}).reduce((sum, counts) => sum + (counts.total ?? 0), 0);
    });

    readonly daily = computed(() => {
        const days = this.reads()?.days ?? {};
        const counts = lastDays(new Date(), CHART_DAYS).map((date) => ({ date, count: days[date]?.total ?? 0 }));
        const max = Math.max(1, ...counts.map((day) => day.count));
        return counts.map((day) => ({ ...day, height: (day.count / max) * 100 }));
    });
    readonly lastWeek = computed(() => this.daily().slice(-7).reduce((sum, day) => sum + day.count, 0));
    readonly lastMonth = computed(() => this.daily().reduce((sum, day) => sum + day.count, 0));

    readonly agents = computed(() => {
        const totals = agentTotals(this.reads() ?? {});
        const all = totals.reduce((sum, row) => sum + row.count, 0) || 1;
        return totals.map((row) => ({ ...row, share: Math.round((row.count / all) * 100) }));
    });

    /** llms.txt and every post that's been read, most read first */
    readonly pages = computed(() => {
        const reads = this.reads();
        const titles = new Map(this.postList().map((post) => [post.id, post.title]));
        const row = (key: string, title: string, url: string, counts: ReadCounts) => ({
            key,
            title,
            url,
            counts,
            topAgent: topAgent(counts),
            lastRead: counts.lastRead ? this.formatTime(counts.lastRead) : '–',
        });
        const rows = Object.entries(reads?.posts ?? {}).map(([id, counts]) =>
            row(id, titles.get(id) ?? id, `/blog/${id}.md`, counts)
        );
        if (reads?.llms) {
            rows.push(row('llms', '/llms.txt', '/llms.txt', reads.llms));
        }
        return rows.sort((a, b) => (b.counts.total ?? 0) - (a.counts.total ?? 0));
    });

    formatTime(milliseconds: number) {
        return dateTimeKey(new Date(milliseconds));
    }

    /** Fill in agents from App Hosting's request logs; the counts update live once the server writes them */
    async pull() {
        this.pulling.set(true);
        this.pullMessage.set(null);
        try {
            const token = await this.firebase.auth.currentUser?.getIdToken();
            if (!token) {
                throw new Error('sign in again');
            }
            const response = await fetch('/api/admin/markdown-reads/enrich', {
                method: 'POST',
                headers: { Authorization: `Bearer ${token}` },
            });
            if (!response.ok) {
                throw new Error((await response.text()) || `the server returned ${response.status}`);
            }
            const result: { logged: number; enriched: number; skipped: number; unknown: number; complete: boolean } =
                await response.json();
            const parts = [`Found ${result.logged} new reads in the logs, ${result.enriched} matched.`];
            if (result.skipped) {
                parts.push(`${result.skipped} had no unknown read to match.`);
            }
            parts.push(`${result.unknown} still unknown.`);
            if (!result.complete) {
                parts.push('More to go: pull again.');
            }
            this.pullMessage.set(parts.join(' '));
        } catch (error) {
            this.pullMessage.set(`Couldn't pull data: ${error instanceof Error ? error.message : error}`);
        } finally {
            this.pulling.set(false);
        }
    }

    constructor() {
        const stop = this.firebase.watch<MarkdownReads>(
            MARKDOWN_READS_PATH,
            (value) => this.reads.set(value),
            (error) => this.error.set(error.message)
        );
        inject(DestroyRef).onDestroy(stop);
    }
}
