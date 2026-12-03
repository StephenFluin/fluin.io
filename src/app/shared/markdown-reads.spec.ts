import assert from 'node:assert/strict';
import { test } from 'node:test';

import { agentTotals, dateTimeKey, dayKey, dbKey, lastDays, readCountPaths, topAgent } from './markdown-reads.ts';

test('a post read counts toward the post, its agent, and the day', () => {
    assert.deepEqual(readCountPaths({ kind: 'post', id: 'state-of-ssr' }, 'ClaudeBot', '2026-12-02'), {
        increment: [
            'posts/state-of-ssr/total',
            'posts/state-of-ssr/agents/ClaudeBot',
            'days/2026-12-02/total',
            'days/2026-12-02/agents/ClaudeBot',
        ],
        lastRead: 'posts/state-of-ssr/lastRead',
    });
    assert.equal(readCountPaths({ kind: 'llms.txt' }, 'curl', '2026-12-02').lastRead, 'llms/lastRead');
});

test('characters the realtime db rejects in keys are replaced', () => {
    assert.equal(dbKey('a.b$c#d[e]f/g'), 'a-b-c-d-e-f-g');
    assert.equal(dbKey(''), 'unknown');
});

test('days and times are in central time', () => {
    // 03:30 UTC on Dec 3 is still the evening of Dec 2 in Chicago (UTC-6 in winter, UTC-5 in summer)
    assert.equal(dayKey(new Date('2026-12-03T03:30:00Z')), '2026-12-02');
    assert.equal(dateTimeKey(new Date('2026-12-03T03:30:00Z')), '2026-12-02 21:30');
    assert.equal(dateTimeKey(new Date('2026-07-01T04:05:00Z')), '2026-06-30 23:05');
    assert.equal(dateTimeKey(new Date('2026-12-03T06:00:00Z')), '2026-12-03 00:00');
});

test('the last days run oldest first and cross month boundaries', () => {
    assert.deepEqual(lastDays(new Date('2026-12-02T23:00:00Z'), 3), ['2026-11-30', '2026-12-01', '2026-12-02']);
    assert.deepEqual(lastDays(new Date('2026-12-01T03:00:00Z'), 2), ['2026-11-29', '2026-11-30']);
    assert.deepEqual(lastDays(new Date('2026-11-02T12:00:00Z'), 3), ['2026-10-31', '2026-11-01', '2026-11-02']);
});

test('agent totals add up llms.txt and every post', () => {
    const reads = {
        llms: { total: 3, agents: { GPTBot: 2, curl: 1 } },
        posts: { a: { total: 2, agents: { GPTBot: 1, ClaudeBot: 1 } }, b: { total: 1, agents: { ClaudeBot: 1 } } },
    };
    assert.deepEqual(agentTotals(reads), [
        { agent: 'GPTBot', count: 3 },
        { agent: 'ClaudeBot', count: 2 },
        { agent: 'curl', count: 1 },
    ]);
    assert.equal(topAgent(reads.posts.a), 'GPTBot');
    assert.equal(topAgent(undefined), undefined);
    assert.deepEqual(agentTotals({}), []);
});
