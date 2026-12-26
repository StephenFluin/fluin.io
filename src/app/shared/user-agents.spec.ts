import assert from 'node:assert/strict';
import { test } from 'node:test';

import { AGENT_NAMES, agentName } from './user-agents.ts';

test('AI crawlers and assistants are named', () => {
    assert.equal(agentName('Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; GPTBot/1.2; +https://openai.com/gptbot'), 'GPTBot');
    assert.equal(agentName('Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; ClaudeBot/1.0; +claudebot@anthropic.com)'), 'ClaudeBot');
    assert.equal(agentName('Mozilla/5.0 (compatible; Claude-User/1.0; +Claude-User@anthropic.com)'), 'Claude-User');
    assert.equal(agentName('Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)'), 'Bingbot');
    assert.equal(
        agentName('Mozilla/5.0 (Macintosh) Chrome/145.0.0.0 Safari/537.36 (compatible; meta-webindexer/1.1 (+https://developers.facebook.com/docs/sharing/webmasters/crawler))'),
        'Meta-WebIndexer'
    );
});

test('plain HTTP clients are named', () => {
    assert.equal(agentName('curl/8.5.0'), 'curl');
    assert.equal(agentName('python-requests/2.32.3'), 'python-requests');
    assert.equal(agentName('undici'), 'node');
});

test('everything else is a browser, another bot, or other', () => {
    assert.equal(agentName('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131.0 Safari/537.36'), 'browser');
    assert.equal(agentName('SomeNewCrawler/1.0'), 'other-bot');
    assert.equal(agentName('my-script/1.0'), 'other');
    assert.equal(agentName(undefined), 'unknown');
});

test('every name agentName returns is listed in AGENT_NAMES', () => {
    for (const userAgent of ['GPTBot/1.2', 'bingbot/2.0', 'meta-externalagent/1.1', 'curl/8.5.0', 'undici', 'SomeNewCrawler/1.0', 'Mozilla/5.0 Chrome', 'my-script/1.0', undefined]) {
        assert.ok(AGENT_NAMES.has(agentName(userAgent)), String(userAgent));
    }
});
