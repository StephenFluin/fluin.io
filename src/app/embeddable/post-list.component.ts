import { Component, computed, inject, input } from '@angular/core';
import { RouterLink } from '@angular/router';

import { Post, PostService } from '../shared/post.service';
import { buildOptimizedImageUrl, buildResponsiveImageSet, IMAGE_QUALITY } from '../shared/image-url';

/**
 * The home page's recent posts: the newest one as a lead with its opening paragraph, then a compact dated
 * list of the rest.
 */
@Component({
    selector: 'post-list',
    template: `
        @if (lead(); as lead) {
            <a class="lead-post" [routerLink]="['/blog', lead.id]">
                <!-- Same image and sizes as the post's hero, so it's already cached when the post opens -->
                <img
                    class="lead-post-image"
                    [src]="leadImage(lead)"
                    [attr.srcset]="leadImageSet(lead)"
                    [sizes]="leadImageSizes"
                    alt=""
                    width="1200"
                    height="675"
                    decoding="async"
                />
                <div class="lead-post-text">
                    <time class="post-date" [attr.datetime]="lead.date">{{ lead.date }}</time>
                    <h2 class="lead-post-title">{{ lead.title }}</h2>
                    @if (lead.excerpt) {
                        <p class="lead-post-excerpt">{{ lead.excerpt }}</p>
                    }
                    <span class="lead-post-more">Read the post →</span>
                </div>
            </a>
        }
        @if (rest().length) {
            <h2 class="recent-posts-heading">More posts</h2>
            <ol class="recent-posts">
                @for (post of rest(); track post.key) {
                    <li>
                        <a [routerLink]="['/blog', post.id]">
                            <img
                                [src]="thumbnail(post)"
                                [attr.srcset]="thumbnailSet(post)"
                                sizes="120px"
                                alt=""
                                width="300"
                                height="180"
                                loading="lazy"
                                decoding="async"
                            />
                            <span class="recent-post-title">{{ post.title }}</span>
                            <time class="post-date" [attr.datetime]="post.date">{{ post.date }}</time>
                        </a>
                    </li>
                }
            </ol>
        }
    `,
    host: { class: 'home-posts' },
    imports: [RouterLink],
})
export class PostListComponent {
    /** How many of the most recent posts to show, including the lead */
    readonly limit = input(12);
    readonly leadImageSizes = '(max-width: 900px) calc(100vw - 32px), 600px';
    private readonly postService = inject(PostService);
    private readonly posts = computed(() => this.postService.postList().slice(0, this.limit()));
    readonly lead = computed(() => this.posts()[0]);
    readonly rest = computed(() => this.posts().slice(1));

    leadImage(post: Post) {
        return buildOptimizedImageUrl(post.image, { width: 1200, height: 675, fit: 'cover', quality: IMAGE_QUALITY.hero });
    }

    leadImageSet(post: Post) {
        return buildResponsiveImageSet(post.image, [800, 1200], {
            width: 1200,
            height: 675,
            fit: 'cover',
            quality: IMAGE_QUALITY.hero,
        });
    }

    thumbnail(post: Post) {
        return buildOptimizedImageUrl(post.image, { width: 300, height: 180, fit: 'cover', quality: IMAGE_QUALITY.card });
    }

    thumbnailSet(post: Post) {
        return buildResponsiveImageSet(post.image, [300], {
            width: 300,
            height: 180,
            fit: 'cover',
            quality: IMAGE_QUALITY.card,
        });
    }
}
