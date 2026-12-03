/**
 * Counts of reads of /llms.txt and /blog/<id>.md, kept in the realtime db at `markdownReads`. The server adds to them
 * on every read; the admin traffic page reads them. Dependency-free, so the server, the admin and Node's test runner
 * can all load it.
 *
 * markdownReads/
 *   llms/              { total, lastRead, agents: { <agent>: count } }
 *   posts/<post id>/   { total, lastRead, agents: { <agent>: count } }
 *   days/<YYYY-MM-DD>/ { total, agents: { <agent>: count } }   (day in REPORT_TIME_ZONE)
 */

export const MARKDOWN_READS_PATH = 'markdownReads';

/** Days are counted and times are shown in this zone */
export const REPORT_TIME_ZONE = 'America/Chicago';

export type MarkdownReadTarget = { kind: 'llms.txt' } | { kind: 'post'; id: string };

export interface ReadCounts {
    total?: number;
    /** Milliseconds since the epoch */
    lastRead?: number;
    agents?: Record<string, number>;
}

export interface MarkdownReads {
    llms?: ReadCounts;
    posts?: Record<string, ReadCounts>;
    days?: Record<string, ReadCounts>;
}

/** Realtime db keys can't contain . $ # [ ] or / */
export function dbKey(text: string) {
    return text.replace(/[.$#[\]/]/g, '-') || 'unknown';
}

/** Paths under markdownReads to add one to for a read, and the path to stamp with its time */
export function readCountPaths(target: MarkdownReadTarget, agent: string, day: string) {
    const base = target.kind === 'llms.txt' ? 'llms' : `posts/${dbKey(target.id)}`;
    const agentKey = dbKey(agent);
    return {
        increment: [`${base}/total`, `${base}/agents/${agentKey}`, `days/${day}/total`, `days/${day}/agents/${agentKey}`],
        lastRead: `${base}/lastRead`,
    };
}

function zonedParts(date: Date, timeZone: string, options: Intl.DateTimeFormatOptions) {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', ...options }).formatToParts(date);
    return Object.fromEntries(parts.map((part) => [part.type, part.value]));
}

/** The calendar day of `date` in `timeZone`, as YYYY-MM-DD */
export function dayKey(date: Date, timeZone = REPORT_TIME_ZONE) {
    const { year, month, day } = zonedParts(date, timeZone, { year: 'numeric', month: '2-digit', day: '2-digit' });
    return `${year}-${month}-${day}`;
}

/** `date` in `timeZone` as YYYY-MM-DD HH:mm */
export function dateTimeKey(date: Date, timeZone = REPORT_TIME_ZONE) {
    const { hour, minute } = zonedParts(date, timeZone, { hour: '2-digit', minute: '2-digit' });
    return `${dayKey(date, timeZone)} ${hour}:${minute}`;
}

/** The last `count` days as YYYY-MM-DD in `timeZone`, oldest first, ending with the day of `now` */
export function lastDays(now: Date, count: number, timeZone = REPORT_TIME_ZONE): string[] {
    // Step back through calendar days from today's date there; plain UTC date math, so DST changes don't matter
    const today = new Date(`${dayKey(now, timeZone)}T00:00:00Z`);
    return Array.from({ length: count }, (_, index) => {
        const day = new Date(today);
        day.setUTCDate(day.getUTCDate() - (count - 1 - index));
        return day.toISOString().slice(0, 10);
    });
}

/** Read counts per agent across every target, most first */
export function agentTotals(reads: MarkdownReads): { agent: string; count: number }[] {
    const totals = new Map<string, number>();
    for (const counts of [reads.llms, ...Object.values(reads.posts ?? {})]) {
        for (const [agent, count] of Object.entries(counts?.agents ?? {})) {
            totals.set(agent, (totals.get(agent) ?? 0) + count);
        }
    }
    return [...totals].map(([agent, count]) => ({ agent, count })).sort((a, b) => b.count - a.count || a.agent.localeCompare(b.agent));
}

/** The agent with the most reads in `counts`, if any */
export function topAgent(counts: ReadCounts | undefined): string | undefined {
    return Object.entries(counts?.agents ?? {}).sort(([, a], [, b]) => b - a)[0]?.[0];
}
