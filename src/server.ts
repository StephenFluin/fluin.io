import {
    AngularNodeAppEngine,
    createNodeRequestHandler,
    isMainModule,
    writeResponseToNodeResponse,
} from '@angular/ssr/node';
import express from 'express';
import { dirname, join } from 'node:path';
import { createHash, timingSafeEqual } from 'node:crypto';
import compression from 'compression';
import sharp from 'sharp';
import { initializeApp, getApps } from 'firebase-admin/app';
import { getStorage } from 'firebase-admin/storage';
import { getAuth } from 'firebase-admin/auth';
import { getDatabaseWithUrl, ServerValue, type Database, type Reference } from 'firebase-admin/database';
import {
    ALLOWED_IMAGE_QUALITIES,
    ALLOWED_IMAGE_SIZES,
    UNCROPPED_IMAGE_WIDTHS,
    coverSize,
    isOptimizableImage,
} from './app/shared/image-url';
import { fetchImageSize } from './image-size';
import { isPublished, publishedAt } from './app/shared/post-dates';
import { getMarkdownRenderer } from './app/shared/markdown';
import { summarizeMarkdown } from './app/shared/plain-text';
import { llmsTxt, postMarkdown } from './app/shared/post-markdown';
import {
    MARKDOWN_READS_PATH,
    UNKNOWN_AGENT,
    dayKey,
    enrichReads,
    publicTraffic,
    readCountPaths,
    unknownReads,
    type MarkdownReadTarget,
    type MarkdownReads,
    type PublicTraffic,
} from './app/shared/markdown-reads';
import { AGENT_NAMES } from './app/shared/user-agents';
import { loggedMarkdownReads } from './markdown-read-logs';
import { parseTags, tagSlug } from './app/shared/post-tags';
import { isValidLinkTarget, slugProblem, type QuickLink } from './app/shared/quick-links';
import { createProjectInfoCache } from './project-info';
import { createMcpRouter } from './mcp/mcp';
import { createOAuth } from './mcp/oauth';
import { createPostStore } from './mcp/post-store';

/** The one account allowed into the admin (matches database.rules.json and the admin's AuthService) */
const ADMIN_UID = 'uFgljRJxq9Th4bkTIaDsQFwJuhJ2';

// Initialize firebase-admin once (uses Application Default Credentials in App Hosting / Cloud Run).
let cacheBucket: ReturnType<ReturnType<typeof getStorage>['bucket']> | null = null;
let database: Database | null = null;
let projectInfoRef: Reference | null = null;
let markdownReadsRef: Reference | null = null;
let markdownReadsAdminRef: Reference | null = null;
try {
    // The project ID lets verifyIdToken work outside Google Cloud too; credentials still come from ADC
    if (!getApps().length) initializeApp({ projectId: 'fluindotio-website-93127' });
    cacheBucket = getStorage().bucket('fluindotio-website-93127.appspot.com');
    // The admin SDK bypasses database rules, which only let the admin account read. So drafts, future-dated posts
    // and caches can't be read straight from the database; the public gets what this server chooses to send.
    database = getDatabaseWithUrl('https://fluindotio-website-93127.firebaseio.com');
    projectInfoRef = database.ref('_cache/projectInfo');
    // Only count reads in production (Cloud Run sets K_SERVICE), so local testing doesn't add to the real numbers
    markdownReadsRef = process.env['K_SERVICE'] ? database.ref(MARKDOWN_READS_PATH) : null;
    // For "Pull data" in the admin, which only runs when the admin asks
    markdownReadsAdminRef = database.ref(MARKDOWN_READS_PATH);
} catch (e) {
    console.warn('firebase-admin init failed — posts, links and caches are unavailable', e);
}

/**
 * Two-tier image cache.
 *
 * L1 — in-process Map<key, Buffer>: instant for repeat requests within the
 *       same instance lifetime.  Evicts oldest entry when over MEM_CACHE_MAX.
 *
 * L2 — Firebase Storage at `_image-cache/…`: persistent across restarts and
 *       shared across instances.  knownInStorage tracks keys already verified
 *       present so we only pay a Storage round-trip once per key per cold start.
 */
const memCache = new Map<string, { buf: Buffer; type: string }>();
const MEM_CACHE_MAX = 100;
const knownInStorage = new Set<string>();
const imageInFlight = new Map<string, Promise<{ buf: Buffer; cacheStatus: string }>>();
const FETCH_TIMEOUT_MS = 10_000;
const MAX_IMAGE_BYTES = 15 * 1024 * 1024;

/**
 * The cache is keyed on the image's path alone. The query string (Firebase's download token) is still sent when
 * fetching, but can't be varied to fill the cache with copies of one image.
 */
function imageCacheKey(url: string, w: number, h: number | undefined, q: number, fit: string, fmt: string) {
    return `${w}|${h ?? ''}|${q}|${fit}|${fmt}|${url}`;
}

function imageCachePath(url: string, w: number, h: number | undefined, q: number, fit: string, fmt: string) {
    const hash = createHash('sha1').update(url).digest('hex').slice(0, 16);
    const basename = url.split('/').pop() ?? 'img';
    // v3: keyed on the image's path, without its query string
    return `_image-cache/v3/${fmt}/${w}x${h ?? '0'}_q${q}_${fit}/${hash}_${basename}.${fmt}`;
}

/**
 * The executable that `npm run build:bun` makes has this file inside it, under Bun's virtual `/$bunfs/` path, while the
 * browser files stay on disk. It is written next to server.mjs, so both find them from their own folder.
 */
const serverFolder = import.meta.url.startsWith('file:///$bunfs/') ? dirname(process.execPath) : import.meta.dirname;
const browserDistFolder = join(serverFolder, '../browser');

const app = express();
app.disable('x-powered-by');
app.use((_req, res, next) => {
  res.setHeader('Strict-Transport-Security', 'max-age=31536000');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Content-Security-Policy', "frame-ancestors 'none'; object-src 'none'; base-uri 'self'");
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  next();
});
app.use(compression());

/** /projects/ and /projects are the same page, so send search engines and visitors to the one without the slash */
app.use((req, res, next) => {
    if (req.path.length > 1 && req.path.endsWith('/')) {
        const query = req.url.slice(req.path.length);
        // Collapse leading slashes too, so "//example.com/" can't become a redirect to another site
        res.redirect(301, '/' + req.path.replace(/^\/+|\/+$/g, '') + query);
        return;
    }
    next();
});

const angularApp = new AngularNodeAppEngine();

/**
 * The MCP server at /mcp, for drafting posts from an AI assistant, and the OAuth endpoints apps use to connect to it.
 * The consent page they send the admin to is /admin/authorize.
 */
const oauth = createOAuth({ getDatabase: () => database, isAdminRequest });
app.use(oauth.router);
app.use(
    '/mcp',
    createMcpRouter(
        createPostStore(
            () => database,
            () => (postsCache = null),
            // Only our own bucket's images are fetched, like /api/image
            async (url) => (isOptimizableImage(url) ? fetchImageSize(url) : null)
        ),
        oauth.verifyAccessToken
    )
);

/** A post as stored in the realtime db */
interface StoredPost {
    id: string;
    title?: string;
    date?: string;
    image?: string;
    imageWidth?: number;
    imageHeight?: number;
    body?: string;
    tags?: string;
}

function parseFit(value: unknown) {
    return value === 'inside' ? 'inside' : 'cover';
}

function pickOutputFormat(acceptHeader: string | undefined) {
    const accept = acceptHeader || '';

    if (accept.includes('image/avif')) {
        return 'avif' as const;
    }

    if (accept.includes('image/webp')) {
        return 'webp' as const;
    }

    return 'jpeg' as const;
}

/**
 * Example Express Rest API endpoints can be defined here.
 * Uncomment and define endpoints as necessary.
 *
 * Example:
 * ```ts
 * app.get('/api/{*splat}', (req, res) => {
 *   // Handle API request
 * });
 * ```
 */
/** Read a path of the realtime db with the admin SDK, giving up after FETCH_TIMEOUT_MS */
async function readDatabase<T>(path: string): Promise<T | null> {
    if (!database) {
        throw new Error('The database is unavailable');
    }
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`Reading ${path} timed out`)), FETCH_TIMEOUT_MS);
    });
    try {
        return (await Promise.race([database.ref(path).get(), timeout])).val();
    } finally {
        clearTimeout(timer);
    }
}

const VALID_POST_ID = /^[A-Za-z0-9_-]+$/;

/**
 * Server-side cache for Firebase posts.json.
 * Reduces redundant fetches from /api/posts, /api/posts/:id, /sitemap.xml, /feed.xml.
 * TTL: 60 seconds, matches HTTP cache max-age.
 */
interface PostsCache {
    data: Record<string, StoredPost>;
    timestamp: number;
}
let postsCache: PostsCache | null = null;
let postsInFlight: Promise<Record<string, StoredPost>> | null = null;
const CACHE_TTL_MS = 60 * 1000;

async function getPostsFromFirebase(): Promise<Record<string, StoredPost>> {
    const now = Date.now();
    if (postsCache && now - postsCache.timestamp < CACHE_TTL_MS) {
        return postsCache.data;
    }

    postsInFlight ??= (async () => {
        const data = (await readDatabase<Record<string, StoredPost>>('posts')) ?? {};
        postsCache = { data, timestamp: Date.now() };
        return data;
    })().finally(() => {
        postsInFlight = null;
    });

    return postsInFlight;
}

/**
 * Get a single post, or null if it doesn't exist.
 * Posts missing from the cached list are checked directly, so a just-published post is visible immediately.
 */
async function getPostFromFirebase(id: string): Promise<StoredPost | null> {
    if (!VALID_POST_ID.test(id)) {
        return null;
    }

    const posts = await getPostsFromFirebase();
    if (Object.hasOwn(posts, id)) {
        return posts[id];
    }

    return readDatabase<StoredPost>(`posts/${id}`);
}

app.get('/api/posts', async (_req, res) => {
    try {
        const data = await getPostsFromFirebase();

        // List views only need title/date/id/image/tags. Full content is served by /api/posts/:id.
        const summaries: Record<string, Record<string, unknown>> = {};
        let newestKey: string | undefined;
        for (const key of Object.keys(data)) {
            // Drafts and future-dated posts are only visible in the admin, which reads the realtime db itself
            if (!isPublished(data[key])) {
                continue;
            }
            const { id, title, date, image, tags } = data[key];
            summaries[key] = { id, title, date, image, tags };
            if (!newestKey || (date ?? '') > (data[newestKey].date ?? '')) {
                newestKey = key;
            }
        }
        // The home page leads with the newest post and its opening paragraph. Only that post gets an excerpt,
        // since this list is also inlined into every server-rendered page.
        if (newestKey && typeof data[newestKey].body === 'string') {
            summaries[newestKey]['excerpt'] = summarizeMarkdown(data[newestKey].body!);
        }

        res.setHeader('Cache-Control', 'public, max-age=60, s-maxage=60, stale-while-revalidate=300');
        res.json(summaries);
    } catch (error) {
        console.error('Posts proxy error', error);
        res.status(500).send('Unable to load posts.');
    }
});

app.get('/api/posts/:id', async (req, res) => {
    const id = req.params['id'];

    try {
        const post = await getPostFromFirebase(id);

        // An unpublished post looks the same as one that doesn't exist
        if (!post || !isPublished(post)) {
            res.status(404).send('Post not found.');
            return;
        }

        // Render markdown server-side so blog pages don't need to download
        // markdown-it in the browser during hydration.
        const markdown = await getMarkdownRenderer();
        const renderedBody = typeof post.body === 'string' ? await markdown.render(post.body) : '';
        const { id: postId, title, date, image, body, tags } = post;
        const size = coverSize(post);
        const responsePost = {
            id: postId,
            title,
            date,
            image,
            ...(size ? { imageWidth: size.width, imageHeight: size.height } : {}),
            body,
            tags,
            renderedBody,
        };

        res.setHeader('Cache-Control', 'public, max-age=60, s-maxage=60, stale-while-revalidate=300');
        res.json(responsePost);
    } catch (error) {
        console.error('Post proxy error', error);
        res.status(500).send('Unable to load post.');
    }
});

const projectInfo = createProjectInfoCache(projectInfoRef);

app.get('/api/project-info', async (_req, res) => {
    try {
        res.setHeader('Cache-Control', 'public, max-age=300, s-maxage=300');
        res.json(await projectInfo.get());
    } catch (error) {
        console.error('Project info error', error);
        res.status(500).send('Unable to load project info.');
    }
});

/**
 * Rescan every project. Called hourly by Cloud Scheduler with the PROJECT_INFO_UPDATE_TOKEN secret,
 * and waits for the scan so it runs while the request is open and the instance has CPU.
 */
app.post('/internal/update-project-info', async (req, res) => {
    const expected = process.env['PROJECT_INFO_UPDATE_TOKEN'];
    if (!expected) {
        res.status(503).send('PROJECT_INFO_UPDATE_TOKEN is not configured.');
        return;
    }

    const bearer = req.header('authorization')?.match(/^Bearer (.+)$/)?.[1];
    const provided = Buffer.from(req.header('x-update-token') ?? bearer ?? '');
    const wanted = Buffer.from(expected);
    if (provided.length !== wanted.length || !timingSafeEqual(provided, wanted)) {
        res.status(401).send('Unauthorized.');
        return;
    }

    try {
        await projectInfo.update();
        res.status(204).end();
    } catch (error) {
        console.error('Project info update error', error);
        res.status(500).send('Unable to update project info.');
    }
});

app.get('/api/image', async (req, res) => {
    const source = Array.isArray(req.query['url']) ? req.query['url'][0] : req.query['url'];

    if (typeof source !== 'string' || !source) {
        res.status(400).send('Missing image URL.');
        return;
    }

    if (!isOptimizableImage(source)) {
        res.status(400).send('Unsupported image host.');
        return;
    }
    const remoteUrl = new URL(source);

    // Only serve the sizes the app uses, so the cache can't be filled with arbitrary variants
    const width = Number(req.query['w']);
    const quality = Number(req.query['q']);
    const fit = parseFit(req.query['fit']);
    // Without a height the image keeps its own shape, scaled down to the width
    const uncropped = fit === 'inside' && req.query['h'] === undefined;
    const height = uncropped ? undefined : Number(req.query['h']);
    const sizeAllowed = uncropped ? UNCROPPED_IMAGE_WIDTHS.includes(width) : ALLOWED_IMAGE_SIZES.has(`${width}x${height}`);
    if (!sizeAllowed || !ALLOWED_IMAGE_QUALITIES.has(quality)) {
        res.status(400).send('Unsupported image size or quality.');
        return;
    }
    const format = pickOutputFormat(req.headers.accept);
    const contentType = `image/${format}` as const;

    const sourcePath = remoteUrl.origin + remoteUrl.pathname;
    const cacheKey = imageCacheKey(sourcePath, width, height, quality, fit, format);

    // ── L1: in-memory LRU cache ──────────────────────────────────────────────
    const cached = memCache.get(cacheKey);
    if (cached) {
        memCache.delete(cacheKey);
        memCache.set(cacheKey, cached);
        res.setHeader('Cache-Control', 'public, max-age=31536000, s-maxage=31536000, stale-while-revalidate=604800');
        res.setHeader('Content-Type', cached.type);
        res.setHeader('Vary', 'Accept');
        res.setHeader('X-Cache', 'HIT-MEMORY');
        res.send(cached.buf);
        return;
    }

    const storagePath = imageCachePath(sourcePath, width, height, quality, fit, format);

    async function loadOrProcess(): Promise<{ buf: Buffer; cacheStatus: string }> {
        // ── L2: Firebase Storage cache ──────────────────────────────────────
        if (cacheBucket) {
            const wasKnown = knownInStorage.has(cacheKey);
            try {
                const [buf] = await cacheBucket.file(storagePath).download();
                knownInStorage.add(cacheKey);
                return { buf, cacheStatus: wasKnown ? 'HIT-STORAGE' : 'HIT-STORAGE-COLD' };
            } catch {
                // Not in Storage yet (or removed) — fall through to process.
                knownInStorage.delete(cacheKey);
            }
        }

        // ── Process from source ─────────────────────────────────────────────
        const response = await fetch(remoteUrl, {
            headers: { Accept: 'image/avif,image/webp,image/*,*/*;q=0.8' },
            redirect: 'error',
            signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        });

        if (!response.ok) {
            throw Object.assign(new Error(`Upstream returned ${response.status}`), { statusCode: 502 });
        }

        const declaredLength = Number(response.headers.get('content-length'));
        if (Number.isFinite(declaredLength) && declaredLength > MAX_IMAGE_BYTES) {
            throw Object.assign(new Error('Image exceeds maximum allowed size.'), { statusCode: 413 });
        }

        const arrayBuffer = await response.arrayBuffer();
        if (arrayBuffer.byteLength > MAX_IMAGE_BYTES) {
            throw Object.assign(new Error('Image exceeds maximum allowed size.'), { statusCode: 413 });
        }

        const pipeline = sharp(Buffer.from(arrayBuffer), { failOn: 'none' })
            .rotate()
            .resize({ width, height, fit, withoutEnlargement: true });

        const output =
            format === 'avif'
                ? // AVIF's quality scale is steeper than JPEG's: 20 points lower looks the same at about half the size
                  await pipeline.avif({ quality: quality - 20 }).toBuffer()
                : format === 'webp'
                  ? await pipeline.webp({ quality }).toBuffer()
                  : await pipeline.jpeg({ quality, mozjpeg: true }).toBuffer();

        // Write to Storage in the background — don't block the response.
        if (cacheBucket) {
            cacheBucket
                .file(storagePath)
                .save(output, { metadata: { contentType } })
                .then(() => knownInStorage.add(cacheKey))
                .catch((err) => console.error('Image cache write failed', err));
        }

        return { buf: output, cacheStatus: 'MISS' };
    }

    // Coalesce concurrent requests for the same variant so we only download or encode once
    let pending = imageInFlight.get(cacheKey);
    if (!pending) {
        pending = loadOrProcess().finally(() => imageInFlight.delete(cacheKey));
        imageInFlight.set(cacheKey, pending);
    }

    try {
        const { buf, cacheStatus } = await pending;
        // Populate L1
        if (memCache.size >= MEM_CACHE_MAX) {
            memCache.delete(memCache.keys().next().value!);
        }
        memCache.set(cacheKey, { buf, type: contentType });

        res.setHeader('Cache-Control', 'public, max-age=31536000, s-maxage=31536000, stale-while-revalidate=604800');
        res.setHeader('Content-Type', contentType);
        res.setHeader('Vary', 'Accept');
        res.setHeader('X-Cache', cacheStatus);
        res.send(buf);
    } catch (error) {
        const statusCode =
            typeof error === 'object' && error !== null && 'statusCode' in error ? Number(error.statusCode) : 500;
        if (statusCode === 413) {
            res.status(413).send('Image too large.');
            return;
        }
        if (statusCode === 502) {
            res.status(502).send('Unable to fetch image.');
            return;
        }
        console.error('Image proxy error', error);
        res.status(500).send('Unable to optimize image.');
    }
});

/** Posts whose date has arrived, newest first */
function publishedPosts(posts: Record<string, StoredPost>) {
    return Object.values(posts)
        .filter(isPublished)
        .sort((a, b) => b.date!.localeCompare(a.date!));
}

/**
 * The /blog/tag/<slug> pages worth listing: tags on at least two posts, each dated by its newest post.
 * `posts` is newest first.
 */
function topicPages(posts: StoredPost[]) {
    const topics = new Map<string, { lastmod?: string; count: number }>();
    for (const post of posts) {
        for (const slug of parseTags(post.tags).map(tagSlug)) {
            const topic = topics.get(slug) ?? { lastmod: post.date, count: 0 };
            topic.count++;
            topics.set(slug, topic);
        }
    }
    return [...topics]
        .filter(([slug, topic]) => slug && topic.count >= 2)
        .map(([slug, topic]) => ({ path: `/blog/tag/${slug}`, lastmod: topic.lastmod }));
}

/** Topic pages used to be /blog?tag=<slug>. Send old links, and search engines, to the new address. */
app.get('/blog', (req, res, next) => {
    const tag = req.query['tag'];
    if (typeof tag !== 'string' || tagSlug(tag) !== tag || !tag) {
        next();
        return;
    }
    const q = typeof req.query['q'] === 'string' ? `?q=${encodeURIComponent(req.query['q'])}` : '';
    res.redirect(301, `/blog/tag/${tag}${q}`);
});

/** Sitemap with each page's last change, so crawlers can tell what's worth refetching */
app.get('/sitemap.xml', async (_req, res) => {
    try {
        // Drafts and future-dated posts stay out of search engines until they're published
        const posts = publishedPosts(await getPostsFromFirebase());
        const newestPost = posts[0]?.date;
        const newestProject = Object.values(await projectInfo.get().catch(() => ({})))
            .map((info) => info.updatedAt?.slice(0, 10))
            .filter((date): date is string => !!date)
            .sort()
            .at(-1);

        const pages: { path: string; lastmod?: string }[] = [
            { path: '', lastmod: newestPost },
            { path: '/blog', lastmod: newestPost },
            { path: '/bio' },
            { path: '/projects', lastmod: newestProject },
            { path: '/llm-traffic' },
            ...posts.map((post) => ({ path: `/blog/${post.id}`, lastmod: post.date })),
            ...topicPages(posts),
        ];
        const urls = pages.map(
            ({ path, lastmod }) =>
                `  <url><loc>${escapeXml(`https://fluin.io${path}`)}</loc>${lastmod ? `<lastmod>${lastmod}</lastmod>` : ''}</url>`
        );

        res.setHeader('Content-Type', 'application/xml; charset=utf-8');
        res.setHeader('Cache-Control', 'public, max-age=600, s-maxage=600');
        res.send(`<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.join('\n')}
</urlset>
`);
    } catch (err) {
        console.error('Sitemap error', err);
        res.status(500).send('Unable to generate sitemap.');
    }
});

/** The old plain-text sitemap, which search consoles may still have on file */
app.get('/sitemap.txt', (_req, res) => res.redirect(301, '/sitemap.xml'));

const FEED_SIZE = 20;

function escapeXml(text: string) {
    return text.replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' })[c]!);
}

/** Wrap HTML for an XML element, splitting any "]]>" that would end the CDATA section early */
function cdata(html: string) {
    return `<![CDATA[${html.replaceAll(']]>', ']]]]><![CDATA[>')}]]>`;
}

/** RSS 2.0 feed of the most recent published posts, with full content */
app.get('/feed.xml', async (req, res) => {
    try {
        const [rawPosts, markdown] = await Promise.all([getPostsFromFirebase(), getMarkdownRenderer()]);
        const posts = publishedPosts(rawPosts).slice(0, FEED_SIZE);
        const rfc822 = (date: string) => publishedAt(date).toUTCString();

        const items = await Promise.all(
            posts.map(async (post) => {
                const url = `https://fluin.io/blog/${post.id}`;
                const cover = post.image ? `<p><img src="${escapeXml(post.image)}" alt="" /></p>` : '';
                const rendered = await markdown.render(post.body ?? '');
                return `
    <item>
      <title>${escapeXml(post.title ?? post.id)}</title>
      <link>${url}</link>
      <guid isPermaLink="true">${url}</guid>
      <pubDate>${rfc822(post.date!)}</pubDate>${parseTags(post.tags)
                    .map((tag) => `\n      <category>${escapeXml(tag)}</category>`)
                    .join('')}
      <description>${escapeXml(summarizeMarkdown(post.body ?? ''))}</description>
      <content:encoded>${cdata(cover + rendered)}</content:encoded>
    </item>`;
            })
        );

        const feed = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:content="http://purl.org/rss/1.0/modules/content/">
  <channel>
    <title>fluin.io blog</title>
    <link>https://fluin.io/blog</link>
    <description>Stephen Fluin on building real products with AI coding agents: what worked, what broke, and why.</description>
    <language>en-us</language>
    <atom:link href="https://fluin.io/feed.xml" rel="self" type="application/rss+xml" />
    <lastBuildDate>${posts.length ? rfc822(posts[0].date!) : new Date().toUTCString()}</lastBuildDate>${items.join('')}
  </channel>
</rss>
`;

        res.setHeader('Content-Type', 'application/rss+xml; charset=utf-8');
        res.setHeader('Cache-Control', 'public, max-age=600, s-maxage=600');
        res.send(feed);
    } catch (err) {
        console.error('Feed error', err);
        res.status(500).send('Unable to generate feed.');
    }
});

/**
 * Reads of the markdown versions (/llms.txt and /blog/<id>.md), which no analytics script can see since they aren't
 * web pages. Each one is counted in the realtime db (shown on the admin traffic page) and logged as a structured line
 * (Cloud Logging filter: jsonPayload.event="markdown_read"). When GA_API_SECRET is set, each is also sent to Google
 * Analytics as a `markdown_read` event through the Measurement Protocol.
 */
const GA_MEASUREMENT_ID = 'G-QMN47NKMMS';
const GA_API_SECRET = process.env['GA_API_SECRET'];

function trackMarkdownRead(req: express.Request, res: express.Response, target: MarkdownReadTarget, body: string) {
    const kind = target.kind;
    // HEAD requests only check that the file exists
    if (req.method !== 'GET') {
        return;
    }
    // A client that already has this version is answered with a 304 and no content, which isn't a read. Setting the
    // ETag here lets us tell before responding, while the instance still has CPU to record the count.
    res.setHeader('ETag', `"${createHash('sha1').update(body).digest('base64')}"`);
    if (req.fresh) {
        return;
    }
    // App Hosting's CDN replaces the client's User-Agent with "Google" and forwards it in no other header, so the
    // agent is unknown here. "Pull data" on the admin traffic page fills it in later from App Hosting's request logs.
    const userAgent = req.get('user-agent') ?? '';
    const agent = UNKNOWN_AGENT;
    console.log(JSON.stringify({ severity: 'INFO', message: `markdown read: ${req.path}`, event: 'markdown_read', kind, path: req.path }));

    if (markdownReadsRef) {
        // One multi-path update, so the post, agent and day counts move together
        const paths = readCountPaths(target, agent, dayKey(new Date()));
        const changes: Record<string, unknown> = { [paths.lastRead]: ServerValue.TIMESTAMP };
        for (const path of paths.increment) {
            changes[path] = ServerValue.increment(1);
        }
        markdownReadsRef.update(changes).catch((error) => console.error('Markdown read count error', error));
    }

    if (!GA_API_SECRET) {
        return;
    }
    // Agents have no GA cookie. A hash of the User-Agent (never the IP) groups repeat reads by the same client software.
    const clientId = createHash('sha256').update(userAgent).digest('hex').slice(0, 32);
    const url = `https://www.google-analytics.com/mp/collect?measurement_id=${GA_MEASUREMENT_ID}&api_secret=${encodeURIComponent(GA_API_SECRET)}`;
    fetch(url, {
        method: 'POST',
        body: JSON.stringify({
            client_id: clientId,
            events: [
                {
                    name: 'markdown_read',
                    params: { kind, agent, page_location: `https://fluin.io${req.path}`, engagement_time_msec: 1 },
                },
            ],
        }),
    }).catch((error) => console.error('Analytics error', error));
}

/**
 * Markdown is cheap to build from the cached posts, so the CDN passes every request through (s-maxage=0) and each
 * read gets counted. Browsers and agents may still keep a copy for five minutes.
 */
const MARKDOWN_CACHE_CONTROL = 'public, max-age=300, s-maxage=0';

/** llms.txt (llmstxt.org): a markdown overview of the site for AI agents, linking to each post's markdown */
app.get('/llms.txt', async (req, res) => {
    try {
        const posts = publishedPosts(await getPostsFromFirebase()).map((post) => ({
            id: post.id,
            title: post.title,
            date: post.date,
            summary: summarizeMarkdown(post.body ?? ''),
        }));
        const body = llmsTxt(posts);
        trackMarkdownRead(req, res, { kind: 'llms.txt' }, body);
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        res.setHeader('Cache-Control', MARKDOWN_CACHE_CONTROL);
        res.send(body);
    } catch (error) {
        console.error('llms.txt error', error);
        res.status(500).send('Unable to generate llms.txt.');
    }
});

/** Each post as markdown at /blog/<id>.md. Anything else under /blog/ falls through to the site. */
app.get('/blog/:file', async (req, res, next) => {
    const id = req.params['file'].match(/^(.+)\.md$/)?.[1];
    if (!id) {
        next();
        return;
    }

    try {
        const post = VALID_POST_ID.test(id) ? await getPostFromFirebase(id) : null;
        // An unpublished post looks the same as one that doesn't exist
        if (!post || !isPublished(post)) {
            res.status(404).type('text/plain').send('Post not found.');
            return;
        }
        const body = postMarkdown({ ...post, id: post.id ?? id, tags: parseTags(post.tags) });
        trackMarkdownRead(req, res, { kind: 'post', id: post.id ?? id }, body);
        res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
        res.setHeader('Cache-Control', MARKDOWN_CACHE_CONTROL);
        res.setHeader('Link', `<https://fluin.io/blog/${id}>; rel="canonical"`);
        res.send(body);
    } catch (error) {
        console.error('Markdown post error', error);
        res.status(500).type('text/plain').send('Unable to load post.');
    }
});

/** Whether the request carries a Firebase ID token for the admin account */
async function isAdminRequest(req: express.Request) {
    const token = req.get('authorization')?.match(/^Bearer (.+)$/)?.[1];
    if (!token) {
        return false;
    }
    try {
        return (await getAuth().verifyIdToken(token)).uid === ADMIN_UID;
    } catch {
        return false;
    }
}

/**
 * "Pull data" on the admin traffic page: read App Hosting's request logs since the last pull and move each logged read
 * from the `unknown` agent to its real one (see enrichReads). Runs in a transaction, since the server keeps adding
 * reads while it works.
 */
app.post('/api/admin/markdown-reads/enrich', async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    if (!(await isAdminRequest(req))) {
        res.status(403).type('text/plain').send('Admins only.');
        return;
    }
    if (!markdownReadsAdminRef) {
        res.status(503).type('text/plain').send('The database is unavailable.');
        return;
    }
    try {
        const start = await markdownReadsAdminRef.child('enrichedThrough').get();
        const since: string | undefined = start.val() ?? undefined;
        const logged = await loggedMarkdownReads(since);
        let enriched = 0;
        let skipped = 0;
        let unknown = 0;
        const result = await markdownReadsAdminRef.transaction((current: MarkdownReads | null) => {
            // The first call can come before the data has loaded. Returning null then makes the database run this
            // again with the real data (or, if there really are no reads yet, leaves it empty).
            if (current === null) {
                return null;
            }
            // Another pull got here first; leave it to that one
            if ((current.enrichedThrough ?? undefined) !== since) {
                return undefined;
            }
            const next = enrichReads(current, logged.reads, { relabelLegacy: !since });
            enriched = next.enriched;
            skipped = next.skipped;
            unknown = unknownReads(next.reads);
            return { ...next.reads, enrichedThrough: logged.through ?? null, enrichedAt: Date.now() };
        });
        if (!result.committed) {
            res.status(409).type('text/plain').send('Another pull is already running. Try again in a moment.');
            return;
        }
        res.json({ logged: logged.reads.length, enriched, skipped, unknown, complete: logged.complete });
    } catch (error) {
        console.error('Markdown read enrich error', error);
        res.status(502).type('text/plain').send(error instanceof Error ? error.message : 'Unable to read the request logs.');
    }
});

/**
 * The public summary of those counts, for /llm-traffic. The counts themselves stay admin-only in the database; this
 * sends totals only, and names no page but /llms.txt and published posts (see publicTraffic). Kept for five minutes,
 * so visitors never wait on the database and can't make the server read it more often than that.
 */
const TRAFFIC_TTL_MS = 5 * 60 * 1000;
let trafficCache: { data: PublicTraffic; timestamp: number } | null = null;
let trafficInFlight: Promise<PublicTraffic> | null = null;

async function getPublicTraffic(): Promise<PublicTraffic> {
    if (trafficCache && Date.now() - trafficCache.timestamp < TRAFFIC_TTL_MS) {
        return trafficCache.data;
    }

    trafficInFlight ??= (async () => {
        const [reads, posts] = await Promise.all([
            readDatabase<MarkdownReads>(MARKDOWN_READS_PATH),
            getPostsFromFirebase(),
        ]);
        const data = publicTraffic(reads, publishedPosts(posts), AGENT_NAMES);
        trafficCache = { data, timestamp: Date.now() };
        return data;
    })().finally(() => {
        trafficInFlight = null;
    });

    return trafficInFlight;
}

app.get('/api/llm-traffic', async (_req, res) => {
    try {
        const traffic = await getPublicTraffic();
        res.setHeader('Cache-Control', 'public, max-age=300, s-maxage=300, stale-while-revalidate=600');
        res.json(traffic);
    } catch (error) {
        console.error('LLM traffic error', error);
        res.status(500).send('Unable to load traffic.');
    }
});

/** Short, so a link changed in the admin takes effect within a minute */
const LINKS_TTL_MS = 30 * 1000;
let linksCache: { data: Record<string, QuickLink>; timestamp: number } | null = null;
let linksInFlight: Promise<Record<string, QuickLink>> | null = null;

async function getLinksFromFirebase(): Promise<Record<string, QuickLink>> {
    const now = Date.now();
    if (linksCache && now - linksCache.timestamp < LINKS_TTL_MS) {
        return linksCache.data;
    }

    linksInFlight ??= (async () => {
        const data = (await readDatabase<Record<string, QuickLink>>('links')) ?? {};
        linksCache = { data, timestamp: Date.now() };
        return data;
    })().finally(() => {
        linksInFlight = null;
    });

    return linksInFlight;
}

/** Quick links managed in the admin, like fluin.io/meet. Anything that isn't one falls through to the site. */
app.get('/:slug', async (req, res, next) => {
    const slug = req.params['slug'];
    if (slugProblem(slug)) {
        next();
        return;
    }

    try {
        const url = (await getLinksFromFirebase())[slug]?.url;
        if (!url || !isValidLinkTarget(url)) {
            next();
            return;
        }
        // Temporary, so browsers and CDNs ask again and the target can be changed later
        res.redirect(302, url);
    } catch (error) {
        // If links can't be loaded, the rest of the site should still work
        console.error('Quick links error', error);
        next();
    }
});

/**
 * Serve static files from /browser.
 * Build output is content-hashed (e.g. chunk-Cx8mLFjm.js) so it can be cached forever. Everything else
 * (images, icons, robots.txt) keeps its name when it changes, so it gets a short cache.
 */
const HASHED_BUILD_FILE = /-[A-Za-z0-9_-]{8}\.(?:js|css)$/;
app.use(
    express.static(browserDistFolder, {
        index: false,
        redirect: false,
        setHeaders: (res, path) => {
            res.setHeader(
                'Cache-Control',
                HASHED_BUILD_FILE.test(path)
                    ? 'public, max-age=31536000, immutable'
                    : 'public, max-age=3600, stale-while-revalidate=86400'
            );
        },
    })
);

/**
 * Handle all other requests by rendering the Angular application.
 */
app.use((req, res, next) => {
    angularApp
        .handle(req)
        .then((response) => {
            if (!response) {
                return next();
            }
            if (!response.headers.has('cache-control')) {
                if (req.path === '/admin' || req.path.startsWith('/admin/')) {
                    res.setHeader('Cache-Control', 'private, no-store');
                } else if (response.status === 200) {
                    res.setHeader('Cache-Control', 'public, max-age=60, s-maxage=300, stale-while-revalidate=600');
                }
            }
            return writeResponseToNodeResponse(response, res);
        })
        .catch(next);
});

/**
 * Start the server if this module is the main entry point.
 * The server listens on the port defined by the `PORT` environment variable, or defaults to 4000.
 */
if (isMainModule(import.meta.url)) {
    const port = process.env['PORT'] || 4000;
    app.listen(port, (error) => {
        if (error) {
            throw error;
        }

        console.log(`Node Express server listening on http://localhost:${port}`);
    });
}

/**
 * Request handler used by the Angular CLI (for dev-server and during build) or Firebase Cloud Functions.
 */
export const reqHandler = createNodeRequestHandler(app);

console.log('App request handler created');
