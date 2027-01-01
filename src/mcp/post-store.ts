// Reading and writing blog posts for the MCP server. Posts live at posts/<slug> in the realtime db, in the same
// shape the admin editor saves (see EditablePostService), so a post started here opens in /admin/<slug> as usual.
//
// The MCP server is for drafting ideas, so it's careful about what goes live: new posts are undated drafts unless a
// date is given, a date that would publish the post at once needs an explicit confirmation, and posts that are
// already live can't be changed here at all (edit those in the admin).
import type { Database } from 'firebase-admin/database';
import type { CoverSize } from '../app/shared/image-url';
import { isPostDate, isPublished, publishToday } from '../app/shared/post-dates';
import { postSlug } from '../app/shared/post-slug';
import { parseTags } from '../app/shared/post-tags';

/** A post as stored in the realtime db */
export interface StoredPost {
    id: string;
    title?: string;
    date?: string;
    image?: string;
    /** The cover's pixel size, so the post page can show it uncropped. null when unknown. */
    imageWidth?: number | null;
    imageHeight?: number | null;
    body?: string;
    tags?: string;
}

export type PostStatus = 'draft' | 'scheduled' | 'published';

/** A problem with what was asked, worded for the assistant to fix or relay */
export class PostError extends Error {}

/** Firebase keys can't contain . # $ [ ] or /. Same rule as the admin editor. */
const VALID_SLUG = /^[A-Za-z0-9_-]{3,100}$/;
/** Slugs the admin's own pages use (/admin/new, /admin/links...), so a post there couldn't be opened */
const RESERVED_SLUGS = new Set(['new', 'links', 'traffic', 'authorize', 'connections']);
export const MAX_TITLE = 300;
export const MAX_BODY = 200_000;

export function statusOf(post: { date?: unknown }): PostStatus {
    if (isPublished(post)) {
        return 'published';
    }
    return isPostDate(post.date) ? 'scheduled' : 'draft';
}

export interface PostChanges {
    title?: string;
    body?: string;
    tags?: string[] | string;
    /** YYYY-MM-DD, or '' / null for no date (a draft) */
    date?: string | null;
    image?: string;
}

export function createPostStore(
    getDatabase: () => Database | null,
    onChange: () => void,
    /** Measures a cover image, or returns null if it can't be */
    measureCover: (url: string) => Promise<CoverSize | null> = async () => null
) {
    const db = () => {
        const database = getDatabase();
        if (!database) {
            throw new Error('The database is unavailable');
        }
        return database;
    };

    async function all(): Promise<StoredPost[]> {
        const value = ((await db().ref('posts').get()).val() ?? {}) as Record<string, StoredPost>;
        return Object.entries(value).map(([key, post]) => ({ ...post, id: key }));
    }

    async function get(id: string): Promise<StoredPost | null> {
        if (!VALID_SLUG.test(id)) {
            return null;
        }
        const post = (await db().ref(`posts/${id}`).get()).val() as StoredPost | null;
        return post ? { ...post, id } : null;
    }

    /**
     * Checks a date, and that it isn't one that would publish the post right away unless that was confirmed.
     * Returns what to store: '' for no date.
     */
    function checkDate(date: string | null | undefined, confirmPublish: boolean | undefined) {
        if (date === undefined || date === null || date === '') {
            return '';
        }
        if (!isPostDate(date)) {
            throw new PostError(`"${date}" isn't a real date. Use YYYY-MM-DD, or leave the date out for a draft.`);
        }
        if (date <= publishToday() && !confirmPublish) {
            throw new PostError(
                `${date} is today or earlier, so the post would go live on fluin.io immediately. ` +
                    'Ask the user whether they mean to publish it now; only if they say yes, call again with confirm_publish: true. ' +
                    'Otherwise leave the date out (a draft) or use a future date.'
            );
        }
        return date;
    }

    function cleanText(value: string, max: number, field: string) {
        if (value.length > max) {
            throw new PostError(`The ${field} is too long (over ${max.toLocaleString('en-US')} characters).`);
        }
        return value;
    }

    /** The fields that record a cover's size. null clears what was stored for the previous cover. */
    async function coverSizeFields(image: string) {
        const size = image ? await measureCover(image) : null;
        return { imageWidth: size?.width ?? null, imageHeight: size?.height ?? null };
    }

    function normalizeTags(tags: string[] | string | undefined) {
        return parseTags(Array.isArray(tags) ? tags.join(',') : tags).join(', ');
    }

    async function create(input: PostChanges & { slug?: string; confirmPublish?: boolean }) {
        const title = cleanText((input.title ?? '').trim(), MAX_TITLE, 'title');
        if (!title) {
            throw new PostError('A post needs a title.');
        }
        const id = input.slug?.trim() || postSlug(title);
        if (!VALID_SLUG.test(id) || RESERVED_SLUGS.has(id)) {
            throw new PostError(
                `"${id}" can't be a slug: use 3-100 letters, numbers, dashes or underscores (not ${[...RESERVED_SLUGS].join(', ')}).`
            );
        }
        const image = input.image?.trim() ?? '';
        const post: StoredPost = {
            id,
            title,
            image,
            ...(await coverSizeFields(image)),
            date: checkDate(input.date, input.confirmPublish),
            body: cleanText(input.body ?? '', MAX_BODY, 'body'),
            tags: normalizeTags(input.tags),
        };
        // A transaction, so two creates with the same slug can't overwrite each other
        let existed = false;
        const result = await db()
            .ref(`posts/${id}`)
            .transaction((current) => {
                existed = current !== null;
                return existed ? undefined : post;
            });
        if (existed || !result.committed) {
            throw new PostError(`There's already a post at /blog/${id}. Choose another slug, or update that post.`);
        }
        onChange();
        return post;
    }

    async function update(id: string, changes: PostChanges & { appendBody?: string; confirmPublish?: boolean }) {
        const current = await get(id);
        if (!current) {
            throw new PostError(`There's no post with the slug "${id}". list_posts shows the slugs.`);
        }
        if (isPublished(current)) {
            throw new PostError(
                `"${current.title}" is already published, so it can't be changed here. Edit it in the admin at https://fluin.io/admin/${id}.`
            );
        }
        const fields: Partial<StoredPost> = {};
        if (changes.title !== undefined) {
            const title = cleanText(changes.title.trim(), MAX_TITLE, 'title');
            if (!title) {
                throw new PostError("The title can't be empty.");
            }
            fields.title = title;
        }
        if (changes.body !== undefined || changes.appendBody !== undefined) {
            let body = changes.body ?? current.body ?? '';
            if (changes.appendBody) {
                body = body.trimEnd() ? `${body.trimEnd()}\n\n${changes.appendBody}` : changes.appendBody;
            }
            fields.body = cleanText(body, MAX_BODY, 'body');
        }
        if (changes.tags !== undefined) {
            fields.tags = normalizeTags(changes.tags);
        }
        if (changes.image !== undefined) {
            fields.image = changes.image.trim();
            Object.assign(fields, await coverSizeFields(fields.image));
        }
        if (changes.date !== undefined) {
            fields.date = checkDate(changes.date, changes.confirmPublish);
        }
        if (!Object.keys(fields).length) {
            throw new PostError('Nothing to change: give at least one field.');
        }
        // update() leaves other children of the post (like the editor's uploaded `images`) alone
        await db().ref(`posts/${id}`).update(fields);
        onChange();
        return { ...current, ...fields };
    }

    return { all, get, create, update };
}

export type PostStore = ReturnType<typeof createPostStore>;
