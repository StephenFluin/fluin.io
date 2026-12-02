/** Tags are stored on a post as one comma-separated string (e.g. "Angular, Web performance"), so they're easy to edit */
export function parseTags(tags: string | undefined): string[] {
    const seen = new Set<string>();
    return (tags ?? '')
        .split(',')
        .map((tag) => tag.trim())
        .filter((tag) => tag && !seen.has(tagSlug(tag)) && seen.add(tagSlug(tag)));
}

/** The URL form of a tag, used in /blog?tag=… and to match tags regardless of case or spacing */
export function tagSlug(tag: string) {
    return tag
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '');
}

/** Just what relatedPosts() needs from a post */
interface TaggedPost {
    id?: string;
    tags?: string;
}

export interface RelatedPosts<T extends TaggedPost> {
    /** What the list is, for its heading: "More on Angular", "Related posts", or "Recent posts" */
    heading: string;
    posts: T[];
}

/**
 * Posts to read after `post`: the ones sharing the most tags with it (newest first among equals), topped up with the
 * newest posts when too few share a tag. `posts` is newest first. Posts in `exclude` (like the older and newer
 * neighbours, which the page already links to) are skipped.
 */
export function relatedPosts<T extends TaggedPost>(
    post: TaggedPost,
    posts: T[],
    count = 3,
    exclude: (TaggedPost | undefined)[] = []
): RelatedPosts<T> {
    const skipped = new Set([post.id, ...exclude.map((excluded) => excluded?.id)]);
    const candidates = posts.filter((candidate) => !skipped.has(candidate.id));
    const tags = parseTags(post.tags).map(tagSlug);
    const sharedTags = (candidate: T) => parseTags(candidate.tags).filter((tag) => tags.includes(tagSlug(tag))).length;

    // Array.prototype.sort is stable, so posts with the same score keep their newest-first order
    const related = candidates
        .map((candidate) => ({ candidate, score: sharedTags(candidate) }))
        .filter(({ score }) => score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, count)
        .map(({ candidate }) => candidate);

    if (!related.length) {
        return { heading: 'Recent posts', posts: candidates.slice(0, count) };
    }

    // Name the topic when one of this post's tags is on every pick
    const topic = parseTags(post.tags).find((tag) =>
        related.every((candidate) => parseTags(candidate.tags).some((other) => tagSlug(other) === tagSlug(tag)))
    );
    const topUp = candidates.filter((candidate) => !related.includes(candidate)).slice(0, count - related.length);
    return {
        heading: topic && !topUp.length ? `More on ${topic}` : 'Related posts',
        posts: [...related, ...topUp],
    };
}
