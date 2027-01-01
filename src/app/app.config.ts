import { ApplicationConfig, provideBrowserGlobalErrorListeners, provideZonelessChangeDetection } from '@angular/core';
import { provideHttpClient, withFetch } from '@angular/common/http';
import { provideClientHydration, withEventReplay } from '@angular/platform-browser';
import {
    provideRouter,
    TitleStrategy,
    withComponentInputBinding,
    withInMemoryScrolling,
    withNavigationErrorHandler,
    withViewTransitions,
} from '@angular/router';

import { routes } from './app.routes';
import { reloadOnChunkLoadError } from './shared/chunk-reload';
import { SiteTitleStrategy } from './shared/site-title.strategy';
import { routeViewTransitionConfig } from './shared/view-transition.config';

export const appConfig: ApplicationConfig = {
    providers: [
        provideBrowserGlobalErrorListeners(),
        provideZonelessChangeDetection(),
        provideRouter(
            routes,
            withComponentInputBinding(),
            withInMemoryScrolling({ scrollPositionRestoration: 'enabled', anchorScrolling: 'enabled' }),
            withViewTransitions(routeViewTransitionConfig),
            // A page whose code is gone after a deploy is loaded fresh from the server instead
            withNavigationErrorHandler((error) => {
                reloadOnChunkLoadError(error.error, error.url);
            })
        ),
        { provide: TitleStrategy, useClass: SiteTitleStrategy },
        provideClientHydration(withEventReplay()),
        provideHttpClient(withFetch()),
    ],
};
