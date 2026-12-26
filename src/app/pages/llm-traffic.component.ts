import { httpResource } from '@angular/common/http';
import { Component, computed, effect, inject } from '@angular/core';
import { RouterLink } from '@angular/router';

import { UNKNOWN_AGENT, type PublicTraffic } from '../shared/markdown-reads';
import { PageHeadService } from '../shared/page-head.service';

/** Same as the route's title, which the description below replaces once the numbers load */
const LLM_TRAFFIC_TITLE = 'Who actually reads llms.txt? | fluin.io';

/** Who runs each agent, for readers who don't know the User-Agent tokens by heart */
const OPERATORS: Record<string, string> = {
    'ChatGPT-User': 'OpenAI',
    'OAI-SearchBot': 'OpenAI',
    GPTBot: 'OpenAI',
    'Claude-User': 'Anthropic',
    'Claude-SearchBot': 'Anthropic',
    ClaudeBot: 'Anthropic',
    'anthropic-ai': 'Anthropic',
    'Perplexity-User': 'Perplexity',
    PerplexityBot: 'Perplexity',
    'Google-CloudVertexBot': 'Google',
    Googlebot: 'Google',
    Bingbot: 'Microsoft',
    Applebot: 'Apple',
    DuckAssistBot: 'DuckDuckGo',
    'Meta-ExternalAgent': 'Meta',
    'Meta-WebIndexer': 'Meta',
    Amazonbot: 'Amazon',
    Bytespider: 'ByteDance',
    CCBot: 'Common Crawl',
    'cohere-ai': 'Cohere',
    'MistralAI-User': 'Mistral',
    Diffbot: 'Diffbot',
};

/** Names for the buckets that aren't a single agent */
const AGENT_LABELS: Record<string, string> = {
    [UNKNOWN_AGENT]: 'Not yet identified',
    browser: 'Browser (or something claiming to be one)',
    'other-bot': 'Other bots',
    other: 'Other clients',
    node: 'Node.js fetch',
};

const number = new Intl.NumberFormat('en-US');
const longDate = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric', year: 'numeric' });
const shortDate = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric' });

/** A YYYY-MM-DD day as a date; formatted in UTC so the server and every browser print the same day */
function day(date: string) {
    return new Date(`${date}T00:00:00Z`);
}

/** Public counts of who reads /llms.txt and the markdown versions of posts, from /api/llm-traffic */
@Component({
    template: `
        <section class="llm-traffic container">
            <h1>Who actually reads llms.txt?</h1>
            <p class="intro">
                This site publishes an <a href="/llms.txt">llms.txt</a> and a Markdown version of every post (add
                <code>.md</code> to a post's address) for AI agents. This page counts who fetches them. One read is one
                successful request for either; ordinary page views aren't included.
            </p>

            @if (traffic.error()) {
                <p role="alert">The numbers couldn't be loaded just now. Try again in a few minutes.</p>
            } @else if (!data()) {
                <p class="muted">Loading the numbers...</p>
            } @else if (!data()!.total) {
                <p class="muted">Nothing has been counted yet.</p>
            } @else {
                <dl class="totals">
                    <div>
                        <dt>Reads since {{ since() }}</dt>
                        <dd>{{ format(data()!.total) }}</dd>
                    </div>
                    <div>
                        <dt>Last 30 days</dt>
                        <dd>{{ format(data()!.last30Days) }}</dd>
                    </div>
                    <div>
                        <dt>Last 7 days</dt>
                        <dd>{{ format(data()!.last7Days) }}</dd>
                    </div>
                    <div>
                        <dt>Of llms.txt itself</dt>
                        <dd>{{ format(data()!.llmsTxt) }}</dd>
                    </div>
                    <div>
                        <dt>Agent types</dt>
                        <dd>{{ namedAgents() }}</dd>
                    </div>
                </dl>

                <section aria-labelledby="traffic-daily">
                    <h2 id="traffic-daily">Reads per day</h2>
                    <div class="chart-frame">
                        <span class="chart-max" aria-hidden="true">{{ format(maxDay()) }}</span>
                        <ol class="chart" [class.dense]="days().length > 45">
                            @for (day of days(); track day.date) {
                                <li tabindex="0" [attr.data-tip]="day.label">
                                    <span class="bar" [style.height.%]="day.height"></span>
                                    <span class="visually-hidden">{{ day.label }}</span>
                                </li>
                            }
                        </ol>
                    </div>
                    <div class="chart-axis" aria-hidden="true">
                        <span>{{ days()[0].short }}</span>
                        <span>{{ days()[days().length - 1].short }}</span>
                    </div>
                </section>

                <section aria-labelledby="traffic-agents">
                    <h2 id="traffic-agents">By agent</h2>
                    <table class="agents">
                        <thead>
                            <tr>
                                <th scope="col">Agent</th>
                                <th scope="col" class="number">Reads</th>
                                <th scope="col" class="number">Share</th>
                                <th scope="col" class="meter-cell"><span class="visually-hidden">Share, as a bar</span></th>
                            </tr>
                        </thead>
                        <tbody>
                            @for (row of agents(); track row.agent) {
                                <tr [class.unidentified]="row.unidentified">
                                    <th scope="row">
                                        {{ row.label }}
                                        @if (row.operator) {
                                            <span class="operator">{{ row.operator }}</span>
                                        }
                                    </th>
                                    <td class="number">{{ format(row.count) }}</td>
                                    <td class="number">{{ row.share }}</td>
                                    <td class="meter-cell" aria-hidden="true">
                                        <span class="meter" [style.width.%]="row.width"></span>
                                    </td>
                                </tr>
                            }
                        </tbody>
                    </table>
                    @if (data()!.unidentified) {
                        <p class="note">
                            The server can't see who is asking, because the CDN in front of it replaces the User-Agent. Agents
                            are filled in later from the CDN's request logs, so the newest reads wait as "not yet identified".
                        </p>
                    }
                </section>

                <section aria-labelledby="traffic-pages">
                    <h2 id="traffic-pages">Most read</h2>
                    <table>
                        <thead>
                            <tr>
                                <th scope="col">Page</th>
                                <th scope="col" class="number">Reads</th>
                                <th scope="col">Read most by</th>
                            </tr>
                        </thead>
                        <tbody>
                            @for (page of data()!.pages; track page.path) {
                                <tr>
                                    <th scope="row">
                                        @if (page.path === '/llms.txt') {
                                            <a href="/llms.txt">/llms.txt</a>
                                        } @else {
                                            <a [routerLink]="page.path">{{ page.title }}</a>
                                        }
                                    </th>
                                    <td class="number">{{ format(page.count) }}</td>
                                    <td>{{ page.topAgent ?? '–' }}</td>
                                </tr>
                            }
                        </tbody>
                    </table>
                </section>

                <p class="note">
                    Counting began {{ since() }}. Days are US Central. Agents are named from the User-Agent they send, which
                    anything can fake. Only totals are kept: no IP addresses and no individual requests. The numbers refresh
                    every few minutes.
                </p>
            }
        </section>
    `,
    styles: `
        .llm-traffic {
            max-width: 60em;
            margin: 0 auto;
        }
        .intro {
            max-width: 65ch;
        }
        .muted,
        .note {
            color: var(--muted-text-color);
        }
        .note {
            max-width: 75ch;
            margin-top: 16px;
            font-size: 14px;
        }
        .totals {
            display: flex;
            flex-wrap: wrap;
            gap: 20px 48px;
            margin: 32px 0 0;
        }
        .totals dt {
            color: var(--muted-text-color);
            font-size: 14px;
        }
        .totals dd {
            margin: 0;
            font-size: 32px;
            font-weight: bold;
            font-variant-numeric: tabular-nums;
        }
        .totals div:first-child dd {
            font-size: 48px;
            line-height: 1.1;
        }
        .chart-frame {
            position: relative;
        }
        .chart-max {
            position: absolute;
            top: -18px;
            left: 0;
            color: var(--muted-text-color);
            font-size: 12px;
            font-variant-numeric: tabular-nums;
        }
        .chart {
            display: flex;
            align-items: flex-end;
            gap: 2px;
            height: 160px;
            margin: 24px 0 0;
            padding: 0;
            list-style: none;
            border-top: 1px dashed var(--border-color);
            border-bottom: 1px solid var(--border-color);
        }
        .chart.dense {
            gap: 1px;
        }
        .chart li {
            position: relative;
            flex: 1;
            height: 100%;
            display: flex;
            align-items: flex-end;
            outline-offset: 1px;
        }
        .bar {
            width: 100%;
            max-width: 24px;
            margin: 0 auto;
            background: var(--link-color);
            border-radius: 4px 4px 0 0;
        }
        .chart.dense .bar {
            border-radius: 2px 2px 0 0;
        }
        .chart li:hover,
        .chart li:focus-visible {
            background: var(--subtle-background);
        }
        .chart li:hover .bar,
        .chart li:focus-visible .bar {
            background: var(--link-hover-color);
        }
        .chart li:hover::after,
        .chart li:focus-visible::after {
            content: attr(data-tip);
            position: absolute;
            bottom: 100%;
            left: 50%;
            z-index: 1;
            transform: translateX(-50%);
            margin-bottom: 4px;
            padding: 4px 8px;
            border-radius: 4px;
            background: var(--header-background);
            color: var(--on-dark-text-color);
            font-size: 12px;
            white-space: nowrap;
            pointer-events: none;
        }
        /* Keep the first and last tooltips inside the chart */
        .chart li:first-child::after {
            left: 0;
            transform: none;
        }
        .chart li:last-child::after {
            left: auto;
            right: 0;
            transform: none;
        }
        .chart-axis {
            display: flex;
            justify-content: space-between;
            margin-top: 4px;
            color: var(--muted-text-color);
            font-size: 12px;
        }
        table {
            width: 100%;
            border-collapse: collapse;
            font-size: 15px;
        }
        thead th {
            color: var(--muted-text-color);
            font-size: 13px;
            font-weight: normal;
        }
        th,
        td {
            padding: 8px 16px 8px 0;
            border-bottom: 1px solid var(--border-color);
            text-align: left;
            vertical-align: baseline;
        }
        tbody th {
            font-weight: normal;
        }
        .number {
            text-align: right;
            font-variant-numeric: tabular-nums;
            white-space: nowrap;
        }
        .operator {
            margin-left: 6px;
            color: var(--muted-text-color);
            font-size: 13px;
        }
        .unidentified th {
            color: var(--muted-text-color);
        }
        .meter-cell {
            width: 35%;
            padding-right: 0;
            vertical-align: middle;
        }
        .meter {
            display: block;
            height: 10px;
            min-width: 2px;
            background: var(--link-color);
            border-radius: 0 4px 4px 0;
        }
        .unidentified .meter {
            background: var(--muted-text-color);
            opacity: 0.5;
        }
        @media (max-width: 600px) {
            .meter-cell {
                display: none;
            }
            .totals {
                gap: 16px 32px;
            }
        }
    `,
    imports: [RouterLink],
})
export class LlmTrafficComponent {
    protected readonly traffic = httpResource<PublicTraffic>(() => '/api/llm-traffic');
    protected readonly data = computed(() => (this.traffic.hasValue() ? this.traffic.value() : undefined));

    protected readonly since = computed(() => {
        const since = this.data()?.since;
        return since ? longDate.format(day(since)) : '';
    });

    protected readonly maxDay = computed(() => Math.max(1, ...(this.data()?.days ?? []).map((entry) => entry.count)));

    protected readonly days = computed(() => {
        const max = this.maxDay();
        return (this.data()?.days ?? []).map((entry) => {
            const short = shortDate.format(day(entry.date));
            return {
                ...entry,
                short,
                label: `${short}: ${number.format(entry.count)} ${entry.count === 1 ? 'read' : 'reads'}`,
                height: (entry.count / max) * 100,
            };
        });
    });

    /** Named agents first, most reads first; reads nobody has been matched to go last */
    protected readonly agents = computed(() => {
        const rows = this.data()?.agents ?? [];
        const total = rows.reduce((sum, row) => sum + row.count, 0) || 1;
        const max = Math.max(1, ...rows.map((row) => row.count));
        return rows
            .map((row) => {
                const percent = (row.count / total) * 100;
                return {
                    ...row,
                    label: AGENT_LABELS[row.agent] ?? row.agent,
                    operator: OPERATORS[row.agent],
                    unidentified: row.agent === UNKNOWN_AGENT,
                    share: percent > 0 && percent < 1 ? '<1%' : `${Math.round(percent)}%`,
                    width: (row.count / max) * 100,
                };
            })
            .sort((a, b) => Number(a.unidentified) - Number(b.unidentified));
    });

    protected readonly namedAgents = computed(() => this.agents().filter((row) => !row.unidentified).length);

    protected format(value: number) {
        return number.format(value);
    }

    constructor() {
        const pageHead = inject(PageHeadService);
        // Once the numbers are in, the description (and so the card a shared link shows) leads with them
        effect(() => {
            const data = this.data();
            if (!data?.total || !data.since) {
                return;
            }
            const top = this.agents().find((row) => !row.unidentified);
            pageHead.update({
                path: '/llm-traffic',
                title: LLM_TRAFFIC_TITLE,
                description:
                    `${number.format(data.total)} reads of fluin.io's llms.txt and Markdown posts since ${this.since()}` +
                    (top ? `, led by ${top.label}` : '') +
                    '. Live counts by day, by agent, and by page.',
            });
        });
    }
}
