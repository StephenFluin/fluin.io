import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
    agentTotals,
    dateTimeKey,
    dayKey,
    dbKey,
    enrichReads,
    lastDays,
    markdownReadTarget,
    readCountPaths,
    topAgent,
    unknownReads,
} from './markdown-reads.ts';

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

test('only llms.txt and post markdown paths are reads', () => {
    assert.deepEqual(markdownReadTarget('/llms.txt'), { kind: 'llms.txt' });
    assert.deepEqual(markdownReadTarget('/blog/state-of-ssr.md'), { kind: 'post', id: 'state-of-ssr' });
    assert.deepEqual(markdownReadTarget('/blog/caf%C3%A9.md'), { kind: 'post', id: 'café' });
    assert.equal(markdownReadTarget('/blog/state-of-ssr'), null);
    assert.equal(markdownReadTarget('/blog/a/b.md'), null);
    assert.equal(markdownReadTarget('/blog/%E0.md'), null);
});

test('logged reads move counts from unknown to their agent, without changing totals', () => {
    const reads = {
        llms: { total: 1, agents: { unknown: 1 } },
        posts: { a: { total: 3, agents: { unknown: 2, GPTBot: 1 } } },
        days: { '2026-12-03': { total: 4, agents: { unknown: 3, GPTBot: 1 } } },
    };
    const result = enrichReads(
        reads,
        [
            { target: { kind: 'post', id: 'a' }, agent: 'ClaudeBot', day: '2026-12-03' },
            { target: { kind: 'llms.txt' }, agent: 'curl', day: '2026-12-03' },
            // Nothing unknown left on this page, so it's skipped
            { target: { kind: 'llms.txt' }, agent: 'curl', day: '2026-12-03' },
            // The day bucket is gone (counted before midnight), but the page still gets its agent
            { target: { kind: 'post', id: 'a' }, agent: 'ClaudeBot', day: '2026-12-04' },
        ],
        { relabelLegacy: false }
    );
    assert.equal(result.enriched, 3);
    assert.equal(result.skipped, 1);
    assert.deepEqual(result.reads.posts?.['a'], { total: 3, agents: { GPTBot: 1, ClaudeBot: 2 } });
    assert.deepEqual(result.reads.llms, { total: 1, agents: { curl: 1 } });
    assert.deepEqual(result.reads.days?.['2026-12-03']?.agents, { unknown: 1, GPTBot: 1, ClaudeBot: 1, curl: 1 });
    assert.equal(unknownReads(result.reads), 0);
    // The input is left alone
    assert.equal(reads.posts.a.agents.unknown, 2);
});

test('reads counted as other before the fix are relabeled unknown, then enriched', () => {
    const reads = { posts: { a: { total: 2, agents: { other: 2 } } }, days: { d: { total: 2, agents: { other: 2 } } } };
    const result = enrichReads(reads, [{ target: { kind: 'post', id: 'a' }, agent: 'Meta', day: 'd' }], { relabelLegacy: true });
    assert.deepEqual(result.reads.posts?.['a']?.agents, { unknown: 1, Meta: 1 });
    assert.deepEqual(result.reads.days?.['d']?.agents, { unknown: 1, Meta: 1 });
    assert.equal(unknownReads(result.reads), 1);
});
