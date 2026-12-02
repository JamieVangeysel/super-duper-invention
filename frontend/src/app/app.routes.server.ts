import { RenderMode, ServerRoute } from '@angular/ssr';

export const serverRoutes: ServerRoute[] = [
  {
    path: '**',
    // Server (dynamic SSR): the explorer is per-user state (API key, filters);
    // build-time prerender would bake nothing useful.
    renderMode: RenderMode.Server,
  }
];
