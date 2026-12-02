/**
 * Plain-markdown versions of the site for AI agents and other tools: /llms.txt (see llmstxt.org) and each post at
 * /blog/<id>.md. The server builds them per request from the posts in the database, like /feed.xml.
 * Dependency-free, so the server and Node's test runner can both load it.
 */

export const SITE = 'https://fluin.io';

export interface MarkdownPost {
    id: string;
    title?: string;
    date?: string;
    /** Already parsed, e.g. with parseTags() */
    tags: string[];
    body?: string;
}

export interface LlmsPost {
    id: string;
    title?: string;
    date?: string;
    /** Plain text, e.g. from summarizeMarkdown() */
    summary: string;
}

/** A post as a markdown document: its title and details, then the body exactly as written */
export function postMarkdown(post: MarkdownPost): string {
    const details = [
        '- Author: Stephen Fluin',
        post.date ? `- Published: ${post.date}` : '',
        post.tags.length ? `- Tags: ${post.tags.join(', ')}` : '',
        `- URL: ${SITE}/blog/${post.id}`,
    ].filter(Boolean);
    return `# ${post.title ?? post.id}\n\n${details.join('\n')}\n\n${(post.body ?? '').trim()}\n`;
}

/** /llms.txt: who Stephen is, the main pages, and every published post (newest first) with a link to its markdown */
export function llmsTxt(posts: LlmsPost[]): string {
    const postLinks = posts.map((post) => {
        const summary = shorten(post.summary, 160);
        const details = [post.date, summary].filter(Boolean).join(': ');
        return `- [${escapeLinkText(post.title ?? post.id)}](${SITE}/blog/${post.id}.md)${details ? `: ${details}` : ''}`;
    });

    return `# fluin.io

> Stephen Fluin is Head of DevRel at Buildkite, a former Angular core team member, and an Angular GDE. He writes about building and running real products end to end with AI coding agents: what worked, what broke, and why.

Every post is available as markdown by adding .md to its URL, as linked below. Posts are listed newest first, with their publish date (ISO 8601) and opening line.

## Pages

- [Bio](${SITE}/bio): Stephen's background, talks, and a bio and headshot for event organizers
- [Projects](${SITE}/projects): apps Stephen builds and runs, with links to each live app and its source
- [RSS feed](${SITE}/feed.xml): the ${Math.min(posts.length, 20)} newest posts with full content

## Posts

${postLinks.join('\n')}
`;
}

/** Cut text to at most `max` characters at a word boundary, adding an ellipsis when it was cut */
export function shorten(text: string, max: number): string {
    const clean = text.replace(/\s+/g, ' ').trim();
    if (clean.length <= max) {
        return clean;
    }
    // Leave room for the ellipsis, and keep the last word only if it ends right at the cut
    const cut = clean.slice(0, max - 1);
    const lastSpace = clean[max - 1] === ' ' ? cut.length : cut.lastIndexOf(' ');
    return `${(lastSpace > max / 2 ? cut.slice(0, lastSpace) : cut).replace(/[\s,;:.]+$/, '')}…`;
}

/** Brackets in a title would end the link text early */
function escapeLinkText(text: string) {
    return text.replace(/([[\]\\])/g, '\\$1');
}
