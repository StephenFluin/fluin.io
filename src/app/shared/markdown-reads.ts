/**
 * Counts of reads of /llms.txt and /blog/<id>.md, kept in the realtime db at `markdownReads`. The server adds to them
 * on every read; the admin traffic page reads them. Dependency-free, so the server, the admin and Node's test runner
 * can all load it.
 *
 * App Hosting's CDN replaces every User-Agent with "Google" before a request reaches the server, so the server counts
 * each read under the agent `unknown`. Only App Hosting's request logs keep the real User-Agent: "Pull data" on the
 * traffic page reads them and moves each logged read from `unknown` to its agent (`enrichReads`).
 *
 * markdownReads/
 *   llms/              { total, lastRead, agents: { <agent>: count } }
 *   posts/<post id>/   { total, lastRead, agents: { <agent>: count } }
 *   days/<YYYY-MM-DD>/ { total, agents: { <agent>: count } }   (day in REPORT_TIME_ZONE)
 *   enrichedThrough    timestamp of the newest request log entry applied (RFC 3339, from Cloud Logging)
 *   enrichedAt         when "Pull data" last ran (milliseconds since the epoch)
 */

export const MARKDOWN_READS_PATH = 'markdownReads';

/** Days are counted and times are shown in this zone */
export const REPORT_TIME_ZONE = 'America/Chicago';

/** The agent every read is counted under until "Pull data" matches it to a request log entry */
export const UNKNOWN_AGENT = 'unknown';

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
    enrichedThrough?: string;
    enrichedAt?: number;
}

/** Realtime db keys can't contain . $ # [ ] or / */
export function dbKey(text: string) {
    return text.replace(/[.$#[\]/]/g, '-') || 'unknown';
}

/** What a request path reads, or null if it isn't /llms.txt or /blog/<id>.md */
export function markdownReadTarget(path: string): MarkdownReadTarget | null {
    if (path === '/llms.txt') {
        return { kind: 'llms.txt' };
    }
    const id = path.match(/^\/blog\/([^/]+)\.md$/)?.[1];
    if (!id) {
        return null;
    }
    try {
        return { kind: 'post', id: decodeURIComponent(id) };
    } catch {
        return null;
    }
}

function targetBase(target: MarkdownReadTarget) {
    return target.kind === 'llms.txt' ? 'llms' : `posts/${dbKey(target.id)}`;
}

/** Paths under markdownReads to add one to for a read, and the path to stamp with its time */
export function readCountPaths(target: MarkdownReadTarget, agent: string, day: string) {
    const base = targetBase(target);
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

/** A read found in App Hosting's request logs */
export interface LoggedRead {
    target: MarkdownReadTarget;
    agent: string;
    /** Day of the read in REPORT_TIME_ZONE */
    day: string;
}

/**
 * Before reads were counted as `unknown`, the server named them from the User-Agent it saw, which was always the
 * CDN's "Google" and so always came out as `other`. Those are unknown too.
 */
function relabelLegacyAgents(counts: ReadCounts | undefined) {
    const other = counts?.agents?.['other'];
    if (counts?.agents && other) {
        counts.agents[UNKNOWN_AGENT] = (counts.agents[UNKNOWN_AGENT] ?? 0) + other;
        delete counts.agents['other'];
    }
}

/** Move one read from `unknown` to `agent`. False if there's no unknown read left to move. */
function moveFromUnknown(counts: ReadCounts | undefined, agent: string) {
    const agents = counts?.agents;
    if (!agents || !agents[UNKNOWN_AGENT]) {
        return false;
    }
    agents[UNKNOWN_AGENT] -= 1;
    if (!agents[UNKNOWN_AGENT]) {
        delete agents[UNKNOWN_AGENT];
    }
    const key = dbKey(agent);
    agents[key] = (agents[key] ?? 0) + 1;
    return true;
}

/**
 * Give logged reads their agents: each one moves a count from `unknown` to its agent, on its page and on its day.
 * Totals never change, since the server already counted every read. A logged read with no unknown read left to claim
 * on its page (say, from before counting began) is skipped. Returns a changed copy of `reads`.
 */
export function enrichReads(reads: MarkdownReads, logged: LoggedRead[], options: { relabelLegacy: boolean }) {
    const result: MarkdownReads = structuredClone(reads);
    if (options.relabelLegacy) {
        for (const counts of [result.llms, ...Object.values(result.posts ?? {}), ...Object.values(result.days ?? {})]) {
            relabelLegacyAgents(counts);
        }
    }
    let enriched = 0;
    for (const read of logged) {
        const page = read.target.kind === 'llms.txt' ? result.llms : result.posts?.[dbKey(read.target.id)];
        if (!moveFromUnknown(page, read.agent)) {
            continue;
        }
        enriched++;
        // The server and the log can disagree on the day for a read right at midnight; the page still counts it
        moveFromUnknown(result.days?.[read.day], read.agent);
    }
    return { reads: result, enriched, skipped: logged.length - enriched };
}

/** Reads still counted as `unknown` across all pages */
export function unknownReads(reads: MarkdownReads) {
    return [reads.llms, ...Object.values(reads.posts ?? {})].reduce((sum, counts) => sum + (counts?.agents?.[UNKNOWN_AGENT] ?? 0), 0);
}
