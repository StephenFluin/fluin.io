import assert from 'node:assert/strict';
import { test } from 'node:test';

import { isAllowedRedirectUri, matchesRedirectUri, redirectHost } from './redirect-uris.ts';

test('apps may register https, loopback http, and their own schemes', () => {
    assert.equal(isAllowedRedirectUri('https://claude.ai/api/mcp/auth_callback'), true);
    assert.equal(isAllowedRedirectUri('http://localhost:6274/oauth/callback'), true);
    assert.equal(isAllowedRedirectUri('http://127.0.0.1/cb'), true);
    assert.equal(isAllowedRedirectUri('cursor://anysphere.cursor-mcp/oauth/callback'), true);
});

test('apps may not register redirects that leak codes or run scripts', () => {
    assert.equal(isAllowedRedirectUri('http://example.com/cb'), false);
    assert.equal(isAllowedRedirectUri('https://example.com/cb#frag'), false);
    assert.equal(isAllowedRedirectUri('https://user:pw@example.com/cb'), false);
    assert.equal(isAllowedRedirectUri('javascript:alert(1)'), false);
    assert.equal(isAllowedRedirectUri('data:text/html,hi'), false);
    assert.equal(isAllowedRedirectUri('not a url'), false);
    assert.equal(isAllowedRedirectUri(42), false);
});

test('redirects must match a registered one, except loopback ports', () => {
    const registered = ['https://claude.ai/api/mcp/auth_callback', 'http://localhost:3000/cb'];
    assert.equal(matchesRedirectUri(registered, 'https://claude.ai/api/mcp/auth_callback'), true);
    assert.equal(matchesRedirectUri(registered, 'https://claude.ai/api/mcp/auth_callback?x=1'), false);
    assert.equal(matchesRedirectUri(registered, 'https://evil.example/api/mcp/auth_callback'), false);
    assert.equal(matchesRedirectUri(registered, 'http://localhost:55555/cb'), true);
    assert.equal(matchesRedirectUri(registered, 'http://localhost:55555/other'), false);
});

test('redirectHost names where the user is sent', () => {
    assert.equal(redirectHost('https://claude.ai/api/mcp/auth_callback'), 'claude.ai');
    assert.equal(redirectHost('cursor://anysphere.cursor-mcp/cb'), 'anysphere.cursor-mcp');
    assert.equal(redirectHost('nonsense'), '');
});
