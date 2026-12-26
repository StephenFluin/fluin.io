import { Routes } from '@angular/router';

export const routes: Routes = [
    {
        path: '',
        loadComponent: () => import('./pages/home.component').then((m) => m.HomeComponent),
        title: 'Stephen Fluin · Helping developers ship faster',
    },
    {
        path: 'blog',
        loadComponent: () => import('./pages/blog.component').then((m) => m.BlogComponent),
        title: 'Blog | fluin.io',
        data: {
            description:
                'Stephen Fluin on building real products with AI coding agents: what worked, what broke, and why.',
        },
        children: [
            { path: '', loadComponent: () => import('./pages/all-posts.component').then((m) => m.AllPostsComponent) },
            // A topic's posts, e.g. /blog/tag/angular. Listed before `:id` so "tag" isn't read as a post.
            { path: 'tag/:tag', loadComponent: () => import('./pages/all-posts.component').then((m) => m.AllPostsComponent) },
            { path: ':id', loadComponent: () => import('./pages/blog-post.component').then((m) => m.BlogPostComponent) },
        ],
    },
    {
        path: 'bio',
        loadComponent: () => import('./pages/bio.component').then((m) => m.BioComponent),
        title: 'About Stephen Fluin | fluin.io',
        data: {
            description:
                'Stephen Fluin is Head of DevRel at Buildkite, a former Angular core team member, and an Angular GDE who has spent his career helping developers ship faster.',
        },
    },
    {
        path: 'projects',
        loadComponent: () => import('./pages/projects.component').then((m) => m.ProjectsComponent),
        title: 'Projects | fluin.io',
        data: {
            description:
                'Apps and experiments built and maintained by Stephen Fluin, mostly with Angular and Firebase, and what each one is built with.',
        },
    },
    {
        path: 'llm-traffic',
        loadComponent: () => import('./pages/llm-traffic.component').then((m) => m.LlmTrafficComponent),
        title: 'Who actually reads llms.txt? | fluin.io',
        data: {
            description:
                "Live counts of which AI crawlers and agents read fluin.io's llms.txt and the Markdown versions of its posts: reads per day, by agent, and by page.",
        },
    },
    { path: 'admin', loadChildren: () => import('./admin/admin.routes').then((m) => m.AdminRoutes) },
    {
        path: '**',
        loadComponent: () => import('./not-found.component').then((m) => m.NotFoundComponent),
        title: 'Page not found | fluin.io',
    },
];
