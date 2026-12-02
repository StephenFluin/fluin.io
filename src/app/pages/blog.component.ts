import { Component } from '@angular/core';
import { RouterOutlet } from '@angular/router';

/** /blog and /blog/:id. Posts read as a single column; the post list shows topics beside it. */
@Component({
    template: `<router-outlet />`,
    imports: [RouterOutlet],
})
export class BlogComponent {}
