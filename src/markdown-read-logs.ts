import { getApp } from 'firebase-admin/app';

import { dayKey, markdownReadTarget, type LoggedRead } from './app/shared/markdown-reads';
import { agentName } from './app/shared/user-agents';

const PROJECT_ID = 'fluindotio-website-93127';
/** App Hosting's CDN request log: the only place the client's real User-Agent is kept */
const REQUEST_LOG = `projects/${PROJECT_ID}/logs/firebaseapphosting.googleapis.com%2Frequests`;
/** The default log bucket keeps 30 days */
const RETENTION_DAYS = 30;
const PAGE_SIZE = 1000;
/** Enough for a burst of crawling; anything past this is picked up by the next pull */
const MAX_PAGES = 10;

interface LogEntry {
    timestamp: string;
    httpRequest?: { requestUrl?: string; userAgent?: string };
}

/**
 * Successful reads of /llms.txt and /blog/<id>.md from App Hosting's request logs, oldest first, logged after `since`
 * (an RFC 3339 timestamp from a previous pull), or from the last 30 days the first time.
 *
 * Reading logs needs the Logs Viewer role (roles/logging.viewer) on the service account the server runs as.
 */
export async function loggedMarkdownReads(since: string | undefined, now = new Date()) {
    const oldest = new Date(now.getTime() - RETENTION_DAYS * 24 * 60 * 60 * 1000).toISOString();
    const filter = [
        `logName="${REQUEST_LOG}"`,
        'httpRequest.requestMethod="GET"',
        'httpRequest.status=200',
        '(httpRequest.requestUrl:"/llms.txt" OR httpRequest.requestUrl:".md")',
        since ? `timestamp>"${since}"` : `timestamp>="${oldest}"`,
    ].join(' AND ');

    const credential = getApp().options.credential;
    if (!credential) {
        throw new Error('No Google credentials to read logs with');
    }
    const { access_token } = await credential.getAccessToken();

    const reads: LoggedRead[] = [];
    let through = since;
    let pageToken: string | undefined;
    let pages = 0;
    do {
        const response = await fetch('https://logging.googleapis.com/v2/entries:list', {
            method: 'POST',
            headers: { Authorization: `Bearer ${access_token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ resourceNames: [`projects/${PROJECT_ID}`], filter, orderBy: 'timestamp asc', pageSize: PAGE_SIZE, pageToken }),
        });
        if (!response.ok) {
            const body = (await response.json().catch(() => null)) as { error?: { message?: string } } | null;
            throw new Error(`Cloud Logging returned ${response.status}: ${body?.error?.message ?? response.statusText}`);
        }
        const page = (await response.json()) as { entries?: LogEntry[]; nextPageToken?: string };
        for (const entry of page.entries ?? []) {
            through = entry.timestamp;
            let path: string;
            try {
                path = new URL(entry.httpRequest?.requestUrl ?? '').pathname;
            } catch {
                continue;
            }
            const target = markdownReadTarget(path);
            if (target) {
                reads.push({ target, agent: agentName(entry.httpRequest?.userAgent), day: dayKey(new Date(entry.timestamp)) });
            }
        }
        pageToken = page.nextPageToken;
        pages++;
    } while (pageToken && pages < MAX_PAGES);

    return { reads, through, complete: !pageToken };
}
