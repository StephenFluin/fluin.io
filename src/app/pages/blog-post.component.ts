import { Component, DOCUMENT, DestroyRef, ElementRef, RESPONSE_INIT, afterRenderEffect, computed, effect, inject, input, viewChild } from '@angular/core';
import { httpResource } from '@angular/common/http';
import { Title } from '@angular/platform-browser';
import { RouterLink } from '@angular/router';

import { AdminService } from '../shared/admin.service';
import {
    buildOptimizedImageUrl,
    buildResponsiveImageSet,
    coverSize,
    IMAGE_QUALITY,
    UNCROPPED_IMAGE_WIDTHS,
    isOptimizableImage,
    toAbsoluteImageUrl,
} from '../shared/image-url';
import { JsonLdService, PERSON_SCHEMA } from '../shared/jsonld.service';
import { PageHeadService, SITE_URL } from '../shared/page-head.service';
import { estimateReadingTimeMinutes, markdownToPlainText, summarizeMarkdown } from '../shared/plain-text';
import { Post, PostService } from '../shared/post.service';
import { SocialLinksComponent } from '../shared/social-links';
import { parseTags, relatedPosts, tagSlug } from '../shared/post-tags';
import { NotFoundComponent } from '../not-found.component';

const HERO_IMAGE_SIZES = '(max-width: 900px) calc(100vw - 64px), 800px';

@Component({
    templateUrl: './blog-post.component.html',
    imports: [RouterLink, NotFoundComponent, SocialLinksComponent],
})
export class BlogPostComponent {
    protected readonly adminService = inject(AdminService);
    private readonly title = inject(Title);
    private readonly pageHead = inject(PageHeadService);
    private readonly jsonLd = inject(JsonLdService);
    private readonly document = inject(DOCUMENT);
    private readonly postContent = viewChild<ElementRef<HTMLElement>>('postContent');

    /** The post's slug, bound from the `:id` route parameter */
    readonly id = input.required<string>();

    /** The full post, including its rendered body, fetched individually so list views stay lightweight */
    readonly postResource = httpResource<Post>(() => `/api/posts/${encodeURIComponent(this.id())}`);
    readonly post = computed(() => (this.postResource.hasValue() ? this.postResource.value() : undefined));
    /** /api/posts/:id returned a 404: there's no published post with this slug */
    readonly postMissing = computed(() => this.postResource.statusCode() === 404);
    /** The post couldn't be loaded for any other reason, like the database being unreachable */
    readonly postFailed = computed(() => !!this.postResource.error() && !this.postMissing());
    readonly readingTimeMinutes = computed(() => estimateReadingTimeMinutes(this.post()?.body));
    protected readonly heroImageSizes = HERO_IMAGE_SIZES;
    readonly tags = computed(() => parseTags(this.post()?.tags));
    protected readonly slug = tagSlug;

    /** The published posts on either side of this one (the list is newest first) */
    private readonly postList = inject(PostService).postList;
    private readonly position = computed(() => this.postList().findIndex((post) => post.id === this.id()));
    readonly older = computed(() => (this.position() < 0 ? undefined : this.postList()[this.position() + 1]));
    readonly newer = computed(() => (this.position() < 1 ? undefined : this.postList()[this.position() - 1]));
    /** Posts on the same topics, after the neighbours the Older/Newer links already cover */
    readonly related = computed(() =>
        relatedPosts(this.post() ?? { id: this.id() }, this.postList(), 3, [this.older(), this.newer()])
    );

    constructor() {
        effect(() => {
            const post = this.post();
            if (post) {
                this.updateHead(post);
            }
        });

        // Enhance rendered code blocks with a copy-to-clipboard button in the browser
        afterRenderEffect(() => {
            const post = this.post();
            const container = this.postContent()?.nativeElement;
            if (!post || !container) {
                return;
            }
            this.attachCopyButtons(container);
        });

        // A failed load is temporary, so the server says "come back later" where a 404 would tell crawlers the post is gone
        const responseInit = inject(RESPONSE_INIT, { optional: true });
        effect(() => {
            if (responseInit && this.postFailed()) {
                responseInit.status = 503;
            }
        });

        // Don't leave this post's preload or structured data on the next page. The next route sets its own canonical URL.
        inject(DestroyRef).onDestroy(() => {
            this.document.head.querySelector("link[data-lcp-preload='route']")?.remove();
            this.document.head.querySelector("link[data-markdown='post']")?.remove();
            this.jsonLd.removeSchemas();
        });
    }

    /** The cover's own size when it's known. Then the hero keeps that shape; otherwise it's a 16:9 crop. */
    protected readonly heroSize = computed(() => coverSize(this.post()));

    postImageUrl(post: Post) {
        if (coverSize(post)) {
            return buildOptimizedImageUrl(post.image, { width: 1200, fit: 'inside', quality: IMAGE_QUALITY.hero });
        }
        return buildOptimizedImageUrl(post.image, { width: 1200, height: 675, fit: 'cover', quality: IMAGE_QUALITY.hero });
    }

    postImageSet(post: Post) {
        if (coverSize(post)) {
            return buildResponsiveImageSet(post.image, UNCROPPED_IMAGE_WIDTHS, {
                width: 1200,
                fit: 'inside',
                quality: IMAGE_QUALITY.hero,
            });
        }
        return buildResponsiveImageSet(post.image, [800, 1200], {
            width: 1200,
            height: 675,
            fit: 'cover',
            quality: IMAGE_QUALITY.hero,
        });
    }

    private attachCopyButtons(container: HTMLElement) {
        const blocks = container.querySelectorAll<HTMLPreElement>('pre');
        for (const pre of blocks) {
            if (pre.querySelector('.copy-code-button')) {
                continue;
            }
            const button = this.document.createElement('button');
            button.type = 'button';
            button.className = 'copy-code-button';
            button.textContent = 'Copy';
            button.setAttribute('aria-label', 'Copy code to clipboard');
            button.addEventListener('click', async () => {
                const code = pre.querySelector('code')?.textContent ?? pre.textContent ?? '';
                try {
                    await navigator.clipboard.writeText(code);
                    button.textContent = 'Copied!';
                    setTimeout(() => {
                        button.textContent = 'Copy';
                    }, 1800);
                } catch {
                    button.textContent = 'Failed';
                    setTimeout(() => {
                        button.textContent = 'Copy';
                    }, 1800);
                }
            });
            pre.appendChild(button);
        }
    }

    /** Title, social/search metadata, canonical URL, hero image preload, and structured data for the post */
    private updateHead(post: Post) {
        const url = `${SITE_URL}/blog/${post.id}`;
        const description = summarizeMarkdown(post.body ?? '', 160);
        const optimizedSocial = !!post.image && isOptimizableImage(post.image);
        const socialImage = toAbsoluteImageUrl(
            buildOptimizedImageUrl(post.image, { width: 1200, height: 630, fit: 'cover', quality: IMAGE_QUALITY.hero })
        );
        const wordCount = markdownToPlainText(post.body ?? '')
            .split(/\s+/)
            .filter(Boolean).length;

        this.title.setTitle(`${post.title} | fluin.io blog`);
        // The same post as plain markdown, for AI agents and other tools
        this.setLink("link[data-markdown='post']", {
            'data-markdown': 'post',
            rel: 'alternate',
            type: 'text/markdown',
            href: `${url}.md`,
        });
        this.setLink("link[data-lcp-preload='route']", {
            'data-lcp-preload': 'route',
            rel: 'preload',
            as: 'image',
            href: this.postImageUrl(post),
            imagesrcset: this.postImageSet(post),
            imagesizes: HERO_IMAGE_SIZES,
            fetchpriority: 'high',
        });

        this.pageHead.update({
            path: `/blog/${post.id}`,
            title: post.title ?? '',
            description,
            image: {
                url: socialImage,
                ...(optimizedSocial ? { width: 1200, height: 630 } : {}),
                alt: post.title,
            },
            type: 'article',
            publishedTime: post.date,
        });

        this.jsonLd.setSchema({
            '@context': 'https://schema.org',
            '@type': 'BlogPosting',
            headline: post.title,
            url,
            inLanguage: 'en-US',
            datePublished: post.date,
            wordCount,
            keywords: parseTags(post.tags).join(', ') || undefined,
            image: socialImage,
            description,
            author: PERSON_SCHEMA,
            publisher: {
                '@type': 'Person',
                name: 'Stephen Fluin',
                url: SITE_URL,
            },
        });
    }

    /** Create or update a <link> in the head. Null attribute values are removed. */
    private setLink(selector: string, attributes: Record<string, string | null>) {
        let link = this.document.head.querySelector<HTMLLinkElement>(selector);
        if (!link) {
            link = this.document.createElement('link');
            this.document.head.appendChild(link);
        }
        for (const [name, value] of Object.entries(attributes)) {
            if (value === null) {
                link.removeAttribute(name);
            } else {
                link.setAttribute(name, value);
            }
        }
    }
}

