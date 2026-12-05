import { DOCUMENT, Injectable, inject } from '@angular/core';
import { Meta } from '@angular/platform-browser';

export const SITE_URL = 'https://fluin.io';

/** Used by pages that don't set their own description. Keep in sync with src/index.html. */
export const DEFAULT_DESCRIPTION =
    'Stephen Fluin is Head of DevRel at Buildkite and a former Angular core team member who has spent his career helping developers ship faster.';

const DEFAULT_IMAGE: PageHeadImage = {
    url: `${SITE_URL}/assets/images/mainpic.jpg`,
    width: 960,
    height: 960,
    alt: 'Stephen Fluin',
};

export interface PageHeadImage {
    url: string;
    width?: number;
    height?: number;
    alt?: string;
}

/** What search engines and social cards should show for a page */
export interface PageHead {
    /** Path on the site, e.g. "/projects". Becomes the canonical URL. */
    path: string;
    title: string;
    description?: string;
    /** Absolute URL. Defaults to Stephen's photo. */
    image?: PageHeadImage;
    type?: 'website' | 'article';
    /** ISO date string for articles (`article:published_time`) */
    publishedTime?: string;
}

/** Keeps the description, canonical URL, Open Graph, and Twitter tags in the head in sync with the page */
@Injectable({ providedIn: 'root' })
export class PageHeadService {
    private readonly document = inject(DOCUMENT);
    private readonly meta = inject(Meta);

    update({
        path,
        title,
        description = DEFAULT_DESCRIPTION,
        image = DEFAULT_IMAGE,
        type = 'website',
        publishedTime,
    }: PageHead) {
        const url = SITE_URL + (path === '/' ? '' : path);
        // Wide images (and article covers with unknown dimensions) get the large card.
        // The square default photo would be cropped badly in one.
        const isSquareOrTall = image.width !== undefined && image.height !== undefined && image.width <= image.height;
        const card = isSquareOrTall ? 'summary' : 'summary_large_image';

        let canonical = this.document.head.querySelector<HTMLLinkElement>("link[rel='canonical']");
        if (!canonical) {
            canonical = this.document.createElement('link');
            canonical.setAttribute('rel', 'canonical');
            this.document.head.appendChild(canonical);
        }
        canonical.setAttribute('href', url);

        this.meta.updateTag({ name: 'description', content: description });
        for (const [name, content] of Object.entries({
            'twitter:card': card,
            'twitter:image': image.url,
            'twitter:title': title,
            'twitter:description': description,
        })) {
            this.meta.updateTag({ name, content });
        }
        for (const [property, content] of Object.entries({
            'og:type': type,
            'og:url': url,
            'og:title': title,
            'og:description': description,
            'og:image': image.url,
        })) {
            this.meta.updateTag({ property, content }, `property='${property}'`);
        }

        this.setOptionalProperty('og:image:width', image.width !== undefined ? String(image.width) : undefined);
        this.setOptionalProperty('og:image:height', image.height !== undefined ? String(image.height) : undefined);
        this.setOptionalProperty('og:image:alt', image.alt);
        this.setOptionalProperty('article:published_time', type === 'article' ? publishedTime : undefined);
    }

    private setOptionalProperty(property: string, content: string | undefined) {
        if (content) {
            this.meta.updateTag({ property, content }, `property='${property}'`);
        } else {
            this.meta.removeTag(`property='${property}'`);
        }
    }
}
