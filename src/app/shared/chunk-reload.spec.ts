import assert from 'node:assert/strict';
import { test } from 'node:test';

import { canReload, isChunkLoadError } from './chunk-reload.ts';

test('recognizes a failed lazy chunk in each browser', () => {
    assert.ok(
        isChunkLoadError(
            new TypeError('Failed to fetch dynamically imported module: https://fluin.io/bio.component-DHc8hTmL.js')
        )
    );
    assert.ok(isChunkLoadError(new TypeError('error loading dynamically imported module: https://fluin.io/a.js')));
    assert.ok(isChunkLoadError(new TypeError('Importing a module script failed.')));
});

test('other errors are left alone', () => {
    assert.equal(isChunkLoadError(new TypeError('Failed to fetch')), false);
    assert.equal(isChunkLoadError(new Error('Cannot match any routes')), false);
    assert.equal(isChunkLoadError(undefined), false);
});

test('reloads once, then waits out the cooldown', () => {
    assert.ok(canReload(NaN, 1_000_000));
    assert.equal(canReload(1_000_000, 1_005_000), false);
    assert.ok(canReload(1_000_000, 1_031_000));
});
