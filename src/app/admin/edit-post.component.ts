import {
    Component,
    ElementRef,
    computed,
    effect,
    inject,
    resource,
    signal,
    viewChild,
} from '@angular/core';
import { Title } from '@angular/platform-browser';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';

import { isPublished } from '../shared/post-dates';
import { postSlug } from '../shared/post-slug';
import { coverSize } from '../shared/image-url';
import { Post } from '../shared/post.service';
import { EditablePostService } from './shared/editable-post.service';
import { FirebaseService } from './firebase.service';

import { Subject } from 'rxjs';
import { debounceTime, map, switchMap } from 'rxjs/operators';

import { toSignal } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { getMarkdownRenderer } from '../shared/markdown';

import { UploadComponent } from './upload.component';

@Component({
    templateUrl: './edit-post.component.html',
    styleUrl: './edit-post.component.css',
    imports: [FormsModule, RouterLink, UploadComponent],
    host: {
        '(window:beforeunload)': 'onBeforeUnload($event)',
    },
})
export class EditPostComponent {
    private ep = inject(EditablePostService);
    private firebaseService = inject(FirebaseService);
    private router = inject(Router);

    bodyInput = viewChild<ElementRef<HTMLTextAreaElement>>('bodyInput');
    previewPane = viewChild<ElementRef<HTMLElement>>('previewPane');
    imageUploader = viewChild(UploadComponent);

    /**
     * The slug the post is stored under (from the route), or 'new'
     */
    savedId = toSignal(inject(ActivatedRoute).paramMap.pipe(map((params) => params.get('id') ?? '')), {
        initialValue: '',
    });

    /**
     * Data coming from the server. Read straight from the realtime db (not the cached public API)
     * so the editor always has the full, current post.
     */
    postResource = resource({
        params: () => this.savedId(),
        loader: ({ params: id }) =>
            id === 'new' ? Promise.resolve<Post>({}) : this.firebaseService.getOnce<Post>(`/posts/${id}`),
    });
    postData = computed(() => this.postResource.value());

    /**
     * Data coming from the user. The preview is rendered exactly like the live blog post:
     * the shared markdown renderer (with Shiki code highlighting), then Angular's HTML sanitizer.
     */
    postChanges = new Subject<Post>();
    postPreview = toSignal(
        this.postChanges.pipe(
            debounceTime(150),
            switchMap(async (post) => (await getMarkdownRenderer()).render(post.body || ''))
        )
    );

    /** Unsaved edits since the post was loaded or last saved */
    dirty = signal(false);
    saving = signal(false);
    saveError = signal('');
    lastSaved = signal('');
    /**
     * Fill the slug in from the title while the user hasn't typed one. Off for posts that already
     * have a slug, so retitling a published post doesn't silently change its URL.
     */
    private autoSlug = true;
    /** Settles once the current cover image has been measured, so a save doesn't race it */
    private coverMeasured: Promise<void> = Promise.resolve();
    protected readonly coverSize = coverSize;
    /** Which pane is shown on narrow screens */
    mobilePane = signal<'write' | 'preview'>('write');
    /** The public site only serves published posts, so "View post" would be a 404 for anything else */
    protected readonly isPublished = isPublished;

    constructor() {
        const title = inject(Title);
        effect(() => {
            const post = this.postData();
            if (post) {
                title.setTitle(this.savedId() === 'new' ? 'New post | fluin.io blog' : `Edit ${post.title} | fluin.io blog`);
                this.dirty.set(false);
                this.autoSlug = !post.id;
                // Posts from before cover sizes were stored pick theirs up the next time they're saved
                if (post.image && !coverSize(post)) {
                    this.measureCover(post);
                }
                this.contentChange(post);
            }
        });
    }

    contentChange(post: Post) {
        this.postChanges.next(post);
    }

    /** Called for every edit the user makes */
    edited(post: Post) {
        this.dirty.set(true);
        this.contentChange(post);
    }

    titleEdited(post: Post) {
        if (this.autoSlug) {
            post.id = postSlug(post.title);
        }
        this.edited(post);
    }

    /** Typing a slug stops it following the title; clearing it hands it back to the title */
    slugEdited(post: Post) {
        this.autoSlug = !post.id;
        this.edited(post);
    }

    /**
     * @param leave Go back to the admin list after a successful save
     */
    async save(post: Post, leave: boolean) {
        if (!post.id) {
            post.id = postSlug(post.title);
        }
        this.saving.set(true);
        this.saveError.set('');
        try {
            await this.coverMeasured;
            await this.ep.save(post, this.savedId());
        } catch (error) {
            this.saveError.set(`Not saved: ${error instanceof Error ? error.message : error}`);
            return;
        } finally {
            this.saving.set(false);
        }
        this.dirty.set(false);
        this.lastSaved.set(new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }));

        if (leave) {
            this.router.navigateByUrl('/admin');
        } else if (post.id !== this.savedId()) {
            // Keep editing at the post's new URL so the next save updates it instead of creating another
            this.router.navigate(['/admin', post.id], { replaceUrl: true });
        }
    }

    onKey(event: KeyboardEvent, post: Post) {
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
            event.preventDefault();
            if (!this.saving()) {
                this.save(post, false);
            }
        }
    }

    /** Insert text at the cursor in the body, as if the user typed it */
    insertIntoBody(text: string) {
        const textarea = this.bodyInput()?.nativeElement;
        if (!textarea) {
            return;
        }
        textarea.focus();
        textarea.setRangeText(`\n${text}\n`, textarea.selectionStart, textarea.selectionEnd, 'end');
        textarea.dispatchEvent(new Event('input'));
    }

    setCover(post: Post, url: string) {
        post.image = url;
        this.coverEdited(post);
    }

    coverEdited(post: Post) {
        this.measureCover(post);
        this.edited(post);
    }

    /** Record the cover's pixel size on the post, so the live post can show it uncropped without layout shift */
    private measureCover(post: Post) {
        const url = post.image;
        post.imageWidth = null;
        post.imageHeight = null;
        if (!url) {
            return;
        }
        this.coverMeasured = (async () => {
            const image = new Image();
            image.src = url;
            try {
                await image.decode();
            } catch {
                // Not an image (or a half-typed URL): the post falls back to a 16:9 crop
                return;
            }
            // Ignore the result if the cover changed while this one was loading
            if (post.image === url && image.naturalWidth && image.naturalHeight) {
                post.imageWidth = image.naturalWidth;
                post.imageHeight = image.naturalHeight;
                this.contentChange(post);
            }
        })();
    }

    /** Upload images pasted into the markdown textarea and insert them at the cursor */
    async onBodyPaste(event: ClipboardEvent) {
        const files = [...(event.clipboardData?.files ?? [])].filter((file) => file.type.startsWith('image/'));
        if (!files.length) {
            return;
        }
        event.preventDefault();
        await this.uploadAndInsertImages(files);
    }

    onBodyDragOver(event: DragEvent) {
        if (event.dataTransfer?.types.includes('Files')) {
            event.preventDefault();
        }
    }

    /** Upload images dragged and dropped onto the markdown textarea and insert them at the cursor */
    async onBodyDrop(event: DragEvent) {
        const files = [...(event.dataTransfer?.files ?? [])].filter((file) => file.type.startsWith('image/'));
        if (!files.length) {
            return;
        }
        event.preventDefault();
        await this.uploadAndInsertImages(files);
    }

    private async uploadAndInsertImages(files: File[]) {
        if (this.savedId() === 'new') {
            this.saveError.set('Save the post first to upload pasted or dropped images.');
            return;
        }
        const uploader = this.imageUploader();
        if (!uploader) {
            return;
        }
        this.saveError.set('');
        try {
            const snippets = await uploader.uploadFiles(files);
            if (snippets.length) {
                this.insertIntoBody(snippets.join('\n\n'));
            }
        } catch (error) {
            this.saveError.set(`Image upload failed: ${error instanceof Error ? error.message : error}`);
        }
    }

    /** Keep the preview at the same relative position as the markdown being edited */
    syncPreviewScroll() {
        const textarea = this.bodyInput()?.nativeElement;
        const preview = this.previewPane()?.nativeElement;
        if (!textarea || !preview) {
            return;
        }
        const scrollable = textarea.scrollHeight - textarea.clientHeight;
        const ratio = scrollable > 0 ? textarea.scrollTop / scrollable : 0;
        preview.scrollTop = ratio * (preview.scrollHeight - preview.clientHeight);
    }

    async delete() {
        try {
            if (await this.ep.delete(this.savedId())) {
                this.dirty.set(false);
                this.router.navigateByUrl('/admin');
            }
        } catch (error) {
            this.saveError.set(`Not deleted: ${error instanceof Error ? error.message : error}`);
        }
    }

    /** Ask before closing or reloading the tab with unsaved edits */
    onBeforeUnload(event: BeforeUnloadEvent) {
        if (this.dirty()) {
            event.preventDefault();
        }
    }
}
