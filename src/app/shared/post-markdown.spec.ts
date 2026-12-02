import assert from 'node:assert/strict';
import { test } from 'node:test';

import { llmsTxt, postMarkdown, shorten } from './post-markdown.ts';

test('a post becomes a markdown document with its details above the body', () => {
    const markdown = postMarkdown({
        id: 'state-of-ssr',
        title: 'The State of SSR in Angular',
        date: '2025-10-18',
        tags: ['Angular', 'SSR'],
        body: '\nFirst paragraph.\n\n## A section\n',
    });
    assert.equal(
        markdown,
        [
            '# The State of SSR in Angular',
            '',
            '- Author: Stephen Fluin',
            '- Published: 2025-10-18',
            '- Tags: Angular, SSR',
            '- URL: https://fluin.io/blog/state-of-ssr',
            '',
            'First paragraph.',
            '',
            '## A section',
            '',
        ].join('\n')
    );
});

test('missing details are left out', () => {
    assert.equal(postMarkdown({ id: 'x', tags: [] }), '# x\n\n- Author: Stephen Fluin\n- URL: https://fluin.io/blog/x\n\n\n');
});

test('llms.txt links each post to its markdown with its date and summary', () => {
    const text = llmsTxt([
        { id: 'b', title: 'Use [brackets] carefully', date: '2026-11-18', summary: 'Opening line.' },
        { id: 'a', title: 'Older', date: '2024-01-02', summary: '' },
    ]);
    assert.ok(text.startsWith('# fluin.io\n\n> Stephen Fluin'));
    assert.ok(text.includes('- [Use \\[brackets\\] carefully](https://fluin.io/blog/b.md): 2026-11-18: Opening line.\n'));
    assert.ok(text.includes('- [Older](https://fluin.io/blog/a.md): 2024-01-02\n'));
    assert.ok(text.includes('the 2 newest posts'));
});

test('long summaries are cut at a word boundary', () => {
    assert.equal(shorten('short enough', 20), 'short enough');
    assert.equal(shorten('one two three four, five six', 20), 'one two three four…');
});
