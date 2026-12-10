import { Location } from '@angular/common';
import { Component, computed, effect, inject, input, linkedSignal } from '@angular/core';
import { Title } from '@angular/platform-browser';
import { RouterLink } from '@angular/router';

import { NotFoundComponent } from '../not-found.component';
import { PageHeadService } from '../shared/page-head.service';
import { PostService } from '../shared/post.service';
import { parseTags, tagSlug } from '../shared/post-tags';

/** Every published post as a searchable list, at /blog, or one topic's posts at /blog/tag/<slug> */
@Component({
    selector: 'all-posts',
    template: `
        @if (unknownTag()) {
        <not-found />
        } @else {
        <div class="all-posts-page container">
        <section class="all-posts">
            @if (tag()) {
                <h1>Posts about {{ activeTag()?.name ?? tag() }}</h1>
                <p class="tag-filter"><a routerLink="/blog">← All posts</a></p>
            } @else {
                <h1>All posts</h1>
            }
            <!-- A plain GET form, so search works before hydration and without JavaScript -->
            <form role="search" [action]="path()" method="get" (submit)="$event.preventDefault()">
                <label for="post-search" class="visually-hidden">Search posts</label>
                <input
                    id="post-search"
                    type="search"
                    name="q"
                    placeholder="Search posts"
                    autocomplete="off"
                    [value]="query()"
                    (input)="search($any($event.target).value)"
                />
            </form>
            <p class="post-count" aria-live="polite">
                @if (query()) {
                    {{ matches().length }} of {{ tagged().length }} posts match “{{ query() }}”
                } @else {
                    {{ tagged().length }} posts
                }
            </p>
            <ol class="post-index">
                @for (post of matches(); track post.key) {
                    <li>
                        <time [attr.datetime]="post.date">{{ post.date }}</time>
                        <a [routerLink]="['/blog', post.id]">{{ post.title }}</a>
                    </li>
                }
            </ol>
        </section>
        @if (tags().length) {
            <aside class="topics" aria-labelledby="topics-heading">
                <h2 id="topics-heading">Topics</h2>
                <ul class="tag-cloud">
                    @for (topic of tags(); track topic.slug) {
                        <li>
                            <a [routerLink]="['/blog/tag', topic.slug]" [attr.aria-current]="topic.slug === tag() ? 'page' : null"
                                >{{ topic.name }} <span class="tag-count">{{ topic.count }}</span></a
                            >
                        </li>
                    }
                </ul>
            </aside>
        }
        </div>
        }
    `,
    imports: [RouterLink, NotFoundComponent],
})
export class AllPostsComponent {
    private readonly location = inject(Location);
    private readonly postService = inject(PostService);
    protected readonly posts = this.postService.postList;

    protected readonly tags = this.postService.tags;

    /** The search, bound from the `q` query parameter */
    readonly q = input<string>();
    readonly query = linkedSignal(() => this.q() ?? '');
    /** A tag's slug to show only its posts, bound from the route's `:tag` parameter */
    readonly tag = input<string>();
    readonly activeTag = computed(() => this.tags().find((tag) => tag.slug === this.tag()));
    /** No published post has this tag, so there's no page here */
    readonly unknownTag = computed(() => !!this.tag() && this.postService.loaded() && !this.activeTag());
    /** This list's own URL, without the search */
    protected readonly path = computed(() => (this.tag() ? `/blog/tag/${this.tag()}` : '/blog'));

    constructor() {
        const title = inject(Title);
        const pageHead = inject(PageHeadService);
        // A topic gets its own title and description, so search engines can list it apart from /blog
        effect(() => {
            const topic = this.activeTag();
            if (topic) {
                const heading = `Posts about ${topic.name} | fluin.io`;
                title.setTitle(heading);
                pageHead.update({
                    path: this.path(),
                    title: heading,
                    description: `${topic.count} ${topic.count === 1 ? 'post' : 'posts'} about ${topic.name} by Stephen Fluin.`,
                });
            }
        });
    }

    readonly tagged = computed(() => {
        const slug = this.tag();
        return slug ? this.posts().filter((post) => parseTags(post.tags).some((tag) => tagSlug(tag) === slug)) : this.posts();
    });

    /** Posts whose title or tags contain every word of the search */
    readonly matches = computed(() => {
        const words = this.query().toLowerCase().split(/\s+/).filter(Boolean);
        return this.tagged().filter((post) => {
            const text = `${post.title ?? ''} ${post.tags ?? ''}`.toLowerCase();
            return words.every((word) => text.includes(word));
        });
    });

    search(value: string) {
        this.query.set(value);
        // Keep the search in the URL so it can be shared. Replacing the URL directly (not navigating) avoids a
        // history entry, view transition, and scroll reset per keystroke.
        const params = new URLSearchParams();
        if (value.trim()) {
            params.set('q', value.trim());
        }
        this.location.replaceState(this.path(), params.toString());
    }
}
