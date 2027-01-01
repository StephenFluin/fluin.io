// Measuring an image by URL, for storing a post's cover dimensions. Used by the server (for covers set through
// /mcp) and by scripts/backfill-cover-sizes.mts. Keep it free of app imports so the script can load it directly.
import sharp from 'sharp';

const FETCH_TIMEOUT_MS = 10_000;
const MAX_IMAGE_BYTES = 15 * 1024 * 1024;

/**
 * The image's width and height as a browser shows it (after EXIF rotation), or null if it can't be fetched or read.
 * Callers decide which URLs are safe to fetch.
 */
export async function fetchImageSize(url: string): Promise<{ width: number; height: number } | null> {
    try {
        const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
        if (!response.ok || Number(response.headers.get('content-length')) > MAX_IMAGE_BYTES) {
            return null;
        }
        const bytes = await response.arrayBuffer();
        if (bytes.byteLength > MAX_IMAGE_BYTES) {
            return null;
        }
        const { width, height, orientation } = await sharp(Buffer.from(bytes), { failOn: 'none' }).metadata();
        if (!width || !height) {
            return null;
        }
        // EXIF orientations 5-8 are rotated a quarter turn
        return orientation && orientation >= 5 ? { width: height, height: width } : { width, height };
    } catch {
        return null;
    }
}
