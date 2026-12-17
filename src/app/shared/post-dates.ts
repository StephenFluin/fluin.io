/**
 * Posts go live at midnight in the author's time zone, no matter where the server or the reader is.
 * Shared by the app and the server (sitemap, RSS) so they agree on what's public.
 */
export const PUBLISH_TIME_ZONE = 'America/Chicago';

/** Today's date in the publishing time zone, as YYYY-MM-DD (the same format posts store) */
function todayInPublishTimeZone() {
    const parts = new Intl.DateTimeFormat('en-US', {
        timeZone: PUBLISH_TIME_ZONE,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
    }).formatToParts(new Date());
    const part = (type: string) => parts.find((p) => p.type === type)!.value;
    return `${part('year')}-${part('month')}-${part('day')}`;
}

/** Whether a value is a real calendar date written YYYY-MM-DD, the only form a post date may take */
export function isPostDate(date: unknown): date is string {
    if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
        return false;
    }
    // Rejects dates like 2026-02-30, which Date.parse would roll over to March
    const parsed = new Date(`${date}T00:00:00Z`);
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(date);
}

/**
 * A post is published once its date has arrived. Posts without a date are drafts, and so is anything whose date
 * isn't a real YYYY-MM-DD date (a stray space or "TBD"), so a post never goes live by accident.
 */
export function isPublished(post: { date?: unknown }): boolean {
    return isPostDate(post.date) && post.date <= todayInPublishTimeZone();
}

/** Today's date in the publishing time zone, YYYY-MM-DD */
export function publishToday() {
    return todayInPublishTimeZone();
}

/** The publishing time zone's offset from UTC at a given moment, in milliseconds (e.g. -5 hours in summer) */
function offsetAt(moment: number) {
    const name = new Intl.DateTimeFormat('en-US', { timeZone: PUBLISH_TIME_ZONE, timeZoneName: 'longOffset' })
        .formatToParts(moment)
        .find((p) => p.type === 'timeZoneName')!.value; // "GMT-05:00", or "GMT" for UTC
    const [, sign, hours, minutes] = name.match(/([+-])(\d{2}):(\d{2})/) ?? ['', '+', '0', '0'];
    return (sign === '-' ? -1 : 1) * (Number(hours) * 60 + Number(minutes)) * 60_000;
}

/** The moment a post went live: midnight on its date in the publishing time zone */
export function publishedAt(date: string): Date {
    const midnightUtc = Date.parse(`${date}T00:00:00Z`);
    // Guess with the offset at UTC midnight, then correct it with the offset in effect at the guess,
    // which matters on days the clocks change
    const guess = midnightUtc - offsetAt(midnightUtc);
    return new Date(midnightUtc - offsetAt(guess));
}
