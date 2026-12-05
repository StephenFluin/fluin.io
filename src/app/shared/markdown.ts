import markdownit from 'markdown-it';
import { createHighlighterCore, type LanguageInput, type ShikiTransformer } from 'shiki/core';
import { createJavaScriptRegexEngine } from 'shiki/engine/javascript';

/**
 * Renders post markdown, with syntax-highlighted code blocks, the same way everywhere:
 * the server (blog posts, RSS) and the admin editor's preview.
 */

/** Changing a theme? Also run `npm run generate:code-theme` to regenerate src/code-theme.css */
export const CODE_THEMES = { light: 'github-light-high-contrast', dark: 'github-dark-high-contrast' } as const;

/** Code fence labels we highlight, mapped to Shiki grammars. Other labels (or none) render as plain text. */
const GRAMMARS: Record<string, string> = {
    typescript: 'angular-ts',
    ts: 'angular-ts',
    javascript: 'javascript',
    js: 'javascript',
    html: 'angular-html',
    css: 'css',
    bash: 'shellscript',
    sh: 'shellscript',
    shell: 'shellscript',
    json: 'json',
    yaml: 'yaml',
    yml: 'yaml',
    apache: 'apache',
    solidity: 'solidity',
};

const GRAMMAR_LOADERS: Record<string, () => LanguageInput> = {
    'angular-ts': () => import('shiki/langs/angular-ts.mjs'),
    'angular-html': () => import('shiki/langs/angular-html.mjs'),
    javascript: () => import('shiki/langs/javascript.mjs'),
    css: () => import('shiki/langs/css.mjs'),
    shellscript: () => import('shiki/langs/shellscript.mjs'),
    json: () => import('shiki/langs/json.mjs'),
    yaml: () => import('shiki/langs/yaml.mjs'),
    apache: () => import('shiki/langs/apache.mjs'),
    solidity: () => import('shiki/langs/solidity.mjs'),
};

/**
 * Shiki colors tokens with inline styles, which Angular's HTML sanitizer strips. This swaps each style
 * for classes named after the light color (`sk-d73a49`), the dark color (`skd-f0f3f6`) and font style
 * (`sk-italic`), defined in src/code-theme.css.
 */
const styleToClasses: ShikiTransformer = {
    name: 'fluin:style-to-classes',
    pre(node) {
        delete node.properties['style'];
    },
    span(node) {
        const style = String(node.properties['style'] ?? '');
        delete node.properties['style'];
        const color = style.match(/(?:^|;)color:#([0-9a-f]+)/i)?.[1];
        const darkColor = style.match(/(?:^|;)--shiki-dark:#([0-9a-f]+)/i)?.[1];
        const classes = color ? [`sk-${color.toLowerCase()}`] : [];
        if (darkColor) {
            classes.push(`skd-${darkColor.toLowerCase()}`);
        }
        for (const [property, value] of [
            ['font-style', 'italic'],
            ['font-weight', 'bold'],
            ['text-decoration', 'underline'],
            ['text-decoration', 'line-through'],
        ]) {
            if (style.includes(`${property}:${value}`)) {
                classes.push(`sk-${value}`);
            }
        }
        if (classes.length) {
            this.addClassToHast(node, classes);
        }
    },
};

export interface MarkdownRenderer {
    /** Render markdown to HTML, loading only the Shiki grammars referenced in its fenced code blocks */
    render(markdown: string): Promise<string>;
    /** Render a single inline markdown fragment (no code blocks) */
    renderInline(markdown: string): string;
}

/** Extract the unique Shiki grammar names referenced by fenced code blocks in a markdown document */
function findGrammars(markdown: string): string[] {
    const grammars = new Set<string>();
    for (const match of markdown.matchAll(/^[ \t]*(?:`{3,}|~{3,})[ \t]*([A-Za-z0-9_-]+)/gm)) {
        const grammar = GRAMMARS[match[1].toLowerCase()];
        if (grammar) {
            grammars.add(grammar);
        }
    }
    return [...grammars];
}

export async function createMarkdownRenderer(): Promise<MarkdownRenderer> {
    const highlighter = await createHighlighterCore({
        themes: [
            import('shiki/themes/github-light-high-contrast.mjs'),
            import('shiki/themes/github-dark-high-contrast.mjs'),
        ],
        langs: [],
        engine: createJavaScriptRegexEngine(),
    });
    const loadedGrammars = new Set<string>();
    const pendingLoads = new Map<string, Promise<void>>();

    async function ensureGrammars(grammars: string[]) {
        await Promise.all(
            grammars.map((grammar) => {
                if (loadedGrammars.has(grammar)) {
                    return Promise.resolve();
                }
                let load = pendingLoads.get(grammar);
                if (!load) {
                    const loader = GRAMMAR_LOADERS[grammar];
                    if (!loader) {
                        return Promise.resolve();
                    }
                    load = highlighter
                        .loadLanguage(loader())
                        .then(() => {
                            loadedGrammars.add(grammar);
                        })
                        .finally(() => pendingLoads.delete(grammar));
                    pendingLoads.set(grammar, load);
                }
                return load;
            })
        );
    }

    const md = new markdownit({
        highlight(code, label) {
            const grammar = GRAMMARS[label.toLowerCase()];
            if (!grammar || !loadedGrammars.has(grammar)) {
                // An empty string tells markdown-it to render the block as escaped plain text
                return '';
            }
            return highlighter.codeToHtml(code, { lang: grammar, themes: CODE_THEMES, transformers: [styleToClasses] });
        },
    });

    // Add deterministic slug IDs and anchor links to h2/h3 headings so sections can be linked directly
    const defaultHeadingOpen =
        md.renderer.rules['heading_open'] ??
        ((tokens, idx, options, _env, self) => self.renderToken(tokens, idx, options));
    const defaultHeadingClose =
        md.renderer.rules['heading_close'] ??
        ((tokens, idx, options, _env, self) => self.renderToken(tokens, idx, options));

    md.renderer.rules['heading_open'] = (tokens, idx, options, env, self) => {
        const token = tokens[idx];
        if (token.tag === 'h2' || token.tag === 'h3') {
            const headingText = tokens[idx + 1]?.content ?? '';
            const slug = slugifyHeading(headingText);
            if (slug) {
                const envMap = env as Record<string, unknown> | undefined;
                let counts = envMap?.['headingCounts'] as Map<string, number> | undefined;
                if (!counts) {
                    counts = new Map();
                    if (envMap) {
                        envMap['headingCounts'] = counts;
                    }
                }
                const seen = counts.get(slug) ?? 0;
                counts.set(slug, seen + 1);
                const id = seen === 0 ? slug : `${slug}-${seen + 1}`;
                token.attrSet('id', id);
                token.meta = { ...(token.meta as Record<string, unknown> | undefined), anchorId: id };
            }
        }
        return defaultHeadingOpen(tokens, idx, options, env, self);
    };

    md.renderer.rules['heading_close'] = (tokens, idx, options, env, self) => {
        const openToken = tokens[idx - 2];
        const meta = openToken?.meta as Record<string, unknown> | undefined;
        const anchorId = typeof meta?.['anchorId'] === 'string' ? meta['anchorId'] : undefined;
        const anchor = anchorId
            ? `<a class="heading-anchor" href="#${anchorId}" aria-label="Link to this section">#</a>`
            : '';
        return anchor + defaultHeadingClose(tokens, idx, options, env, self);
    };

    return {
        async render(markdown: string): Promise<string> {
            await ensureGrammars(findGrammars(markdown));
            return md.render(markdown, {});
        },
        renderInline(markdown: string): string {
            return md.renderInline(markdown);
        },
    };
}

function slugifyHeading(text: string): string {
    return text
        .toLowerCase()
        .replace(/[`*_~[\]()]/g, '')
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '');
}

let sharedRenderer: Promise<MarkdownRenderer> | null = null;

/** Shared singleton renderer so neither SSR nor the admin editor initializes Shiki more than once */
export function getMarkdownRenderer(): Promise<MarkdownRenderer> {
    sharedRenderer ??= createMarkdownRenderer().catch((err) => {
        sharedRenderer = null;
        throw err;
    });
    return sharedRenderer;
}
