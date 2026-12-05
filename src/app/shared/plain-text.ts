/**
 * Markdown as plain text, for meta descriptions and social cards. A light regex pass that covers the inline
 * syntax posts use, so the blog page doesn't need to load the full markdown renderer.
 */
export function markdownToPlainText(markdown: string): string {
    return (
        markdown
            // Images, then links, keeping link text
            .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
            .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
            .replace(/<[^>]+>/g, '')
            .replace(/`([^`]*)`/g, '$1')
            // Bold and italics. Underscores only count at word edges, so snake_case survives.
            .replace(/(\*\*|__)(.+?)\1/g, '$2')
            .replace(/\*([^*\s][^*]*)\*/g, '$1')
            .replace(/(^|\W)_([^_\s][^_]*)_(?=\W|$)/g, '$1$2')
            // Block markers: quotes and list bullets
            .replace(/^\s*(?:>\s*)+/, '')
            .replace(/^\s*(?:[-*+]|\d+\.)\s+/, '')
            .replace(/\s+/g, ' ')
            .trim()
    );
}

/**
 * The first paragraph of a post's markdown (skipping headings, code fences, and image-only lines)
 * as plain text, for descriptions and excerpts. Truncates cleanly at a word boundary when `maxLength` is set.
 */
export function summarizeMarkdown(body: string, maxLength?: number): string {
    const lines = body.split('\n');
    let inFence = false;

    for (const rawLine of lines) {
        const trimmed = rawLine.trim();
        if (/^(?:`{3,}|~{3,})/.test(trimmed)) {
            inFence = !inFence;
            continue;
        }
        if (inFence || !trimmed || trimmed.startsWith('#')) {
            continue;
        }
        const plain = markdownToPlainText(trimmed);
        if (plain) {
            return maxLength ? truncateAtWord(plain, maxLength) : plain;
        }
    }

    return '';
}

function truncateAtWord(text: string, maxLength: number): string {
    if (text.length <= maxLength) {
        return text;
    }
    const slice = text.slice(0, maxLength - 1);
    const lastSpace = slice.lastIndexOf(' ');
    const cut = lastSpace > maxLength * 0.6 ? slice.slice(0, lastSpace) : slice;
    return `${cut.replace(/[.,;:!?-]+$/, '')}…`;
}

/** Rough reading time in minutes (minimum 1) based on ~220 words per minute */
export function estimateReadingTimeMinutes(body = ''): number {
    const words = markdownToPlainText(body).split(/\s+/).filter(Boolean).length;
    return Math.max(1, Math.round(words / 220));
}
