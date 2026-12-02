import assert from 'node:assert/strict';
import { test } from 'node:test';

import { parseTags, tagSlug, relatedPosts } from './post-tags.ts';

test('parseTags trims tags and drops empty ones', () => {
    assert.deepEqual(parseTags(' Angular ,Web perf,, '), ['Angular', 'Web perf']);
    assert.deepEqual(parseTags(undefined), []);
    assert.deepEqual(parseTags(''), []);
});

test('parseTags keeps the first spelling of tags with the same slug', () => {
    assert.deepEqual(parseTags('Web Perf, web-perf, WEB PERF, Angular'), ['Web Perf', 'Angular']);
});

test('tagSlug is lowercase with dashes for everything else', () => {
    assert.equal(tagSlug('Web Performance'), 'web-performance');
    assert.equal(tagSlug('  C++ & Node.js!  '), 'c-node-js');
    assert.equal(tagSlug('AI'), 'ai');
});

// Newest first, like PostService.postList
const posts = [
    { id: 'e', tags: 'Firebase' },
    { id: 'd', tags: 'Angular, SSR' },
    { id: 'c', tags: 'Career' },
    { id: 'b', tags: 'angular' },
    { id: 'a', tags: 'Angular, SSR, Web performance' },
];
const ids = (result: { posts: { id?: string }[] }) => result.posts.map((post) => post.id);

test('posts sharing more tags come first, then newer ones', () => {
    const result = relatedPosts({ id: 'x', tags: 'Angular, SSR' }, posts, 3);
    assert.deepEqual(ids(result), ['d', 'a', 'b']);
    assert.equal(result.heading, 'More on Angular');
});

test('the post itself and excluded posts are skipped', () => {
    const result = relatedPosts(posts[1], posts, 3, [posts[4], undefined]);
    assert.deepEqual(ids(result), ['b', 'e', 'c']);
    assert.equal(result.heading, 'Related posts');
});

test('without shared tags it falls back to the newest posts', () => {
    const result = relatedPosts({ id: 'x', tags: 'Wearables' }, posts, 2);
    assert.deepEqual(ids(result), ['e', 'd']);
    assert.equal(result.heading, 'Recent posts');
});

test('mixed topics get a generic heading', () => {
    const result = relatedPosts({ id: 'x', tags: 'Career, Firebase' }, posts, 2);
    assert.deepEqual(ids(result), ['e', 'c']);
    assert.equal(result.heading, 'Related posts');
});
