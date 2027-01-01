// Stores imageWidth/imageHeight on posts that have a cover image but no recorded size, so the post page can show
// the cover uncropped. New covers get their size when they're set (in the admin editor or through /mcp); this is
// for posts from before that.
//
// Lists what it would change:   node scripts/backfill-cover-sizes.mts
// Writes the changes:           node scripts/backfill-cover-sizes.mts --write
//
// Uses Application Default Credentials (gcloud auth application-default login), like the server does locally.
import { initializeApp } from 'firebase-admin/app';
import { getDatabaseWithUrl } from 'firebase-admin/database';
import { fetchImageSize } from '../src/image-size.ts';

const write = process.argv.includes('--write');

initializeApp({ projectId: 'fluindotio-website-93127' });
const database = getDatabaseWithUrl('https://fluindotio-website-93127.firebaseio.com');

interface StoredPost {
    image?: string;
    imageWidth?: number;
    imageHeight?: number;
}
const posts: Record<string, StoredPost> = (await database.ref('posts').get()).val() ?? {};

let measured = 0;
let failed = 0;
for (const [slug, post] of Object.entries(posts)) {
    if (!post.image || (post.imageWidth && post.imageHeight)) {
        continue;
    }
    const size = /^https:\/\//.test(post.image) ? await fetchImageSize(post.image) : null;
    if (!size) {
        failed++;
        console.log(`${slug}: couldn't measure ${post.image}`);
        continue;
    }
    measured++;
    const ratio = (size.width / size.height).toFixed(2);
    console.log(`${slug}: ${size.width}x${size.height} (${ratio}:1)`);
    if (write) {
        await database.ref(`posts/${slug}`).update({ imageWidth: size.width, imageHeight: size.height });
    }
}

console.log(
    `\n${measured} post${measured === 1 ? '' : 's'} ${write ? 'updated' : 'to update (run again with --write)'}, ${failed} couldn't be measured.`
);
process.exit(0);
