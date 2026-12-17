import { Route } from '@angular/router';

import { AdminComponent } from './admin.component';
import { AdminShellComponent } from './admin-shell.component';
import { AuthorizeComponent } from './authorize.component';
import { ConnectionsComponent } from './connections.component';
import { EditPostComponent } from './edit-post.component';
import { QuickLinksComponent } from './quick-links.component';
import { TrafficComponent } from './traffic.component';

import { FirebaseApp, getApps, initializeApp } from 'firebase/app';

import { InjectionToken } from '@angular/core';
import { AuthService } from './shared/auth.service';
import { EditablePostService } from './shared/editable-post.service';
import { FirebaseService } from './firebase.service';

export const BUCKET = new InjectionToken<string>('firebase.storageBucket');
export const FIREBASE_APP = new InjectionToken<FirebaseApp>('firebase.app');

export const AdminRoutes: Route[] = [
    {
        path: '',
        pathMatch: 'prefix',
        component: AdminShellComponent,
        providers: [
            { provide: BUCKET, useValue: 'fluindotio-website-93127.appspot.com' },
            {
                provide: FIREBASE_APP,
                useFactory: () => {
                    return (
                        getApps()[0] ??
                        initializeApp({
                            apiKey: 'AIzaSyAJawulOMYRp0eXjMHLqiffzuS9tToCfAI',
                            authDomain: 'fluindotio-website-93127.firebaseapp.com',
                            databaseURL: 'https://fluindotio-website-93127.firebaseio.com',
                            storageBucket: 'fluindotio-website-93127.appspot.com',
                        })
                    );
                },
            },
            FirebaseService,
            AuthService,
            EditablePostService,
        ],
        children: [
            { path: '', component: AdminComponent, title: 'Admin' },
            // Before :id, so it isn't taken for a post
            { path: 'links', component: QuickLinksComponent, title: 'Quick links' },
            { path: 'traffic', component: TrafficComponent, title: 'LLM Traffic' },
            // Where MCP clients send the admin to approve them (the OAuth authorization endpoint)
            { path: 'authorize', component: AuthorizeComponent, title: 'Connect an app' },
            { path: 'connections', component: ConnectionsComponent, title: 'Connected apps' },
            {
                path: ':id',
                component: EditPostComponent,
                canDeactivate: [
                    (editor: EditPostComponent) => !editor.dirty() || confirm('You have unsaved changes. Leave anyway?'),
                ],
            },
        ],
    },
];
