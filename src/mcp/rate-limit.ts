import type { NextFunction, Request, Response } from 'express';

/**
 * Fixed-window counters kept in memory, so with several instances the effective limit is per instance.
 * That's fine for stopping bursts.
 */
const windows = new Map<string, { start: number; count: number }>();
const WINDOW_MS = 60_000;
const MAX_TRACKED = 10_000;

/** Counts one request for key, and says whether it's within limit */
export function hit(key: string, limit: number, now = Date.now()) {
    let entry = windows.get(key);
    if (!entry || now - entry.start >= WINDOW_MS) {
        entry = { start: now, count: 0 };
        windows.set(key, entry);
    }
    if (windows.size > MAX_TRACKED) {
        for (const [k, e] of windows) {
            if (now - e.start >= WINDOW_MS) windows.delete(k);
        }
    }
    entry.count++;
    return { ok: entry.count <= limit, retryAfterSeconds: Math.ceil((entry.start + WINDOW_MS - now) / 1000) };
}

/** Limits requests per minute by client IP */
export const ipLimit = (name: string, perMinute: number) => (req: Request, res: Response, next: NextFunction) => {
    const result = hit(`${name}:${req.ip ?? 'unknown'}`, perMinute);
    if (!result.ok) {
        res.setHeader('Retry-After', String(result.retryAfterSeconds));
        res.status(429).json({ error: 'Too many requests. Try again shortly.' });
        return;
    }
    next();
};
