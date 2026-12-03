import { defineConfig } from 'vitest/config';

// Used via angular.json → test.options.runnerConfig. Component tests run in
// jsdom (no system browser needed on CI-less hosts); the Angular build
// plugin is injected by @angular/build:unit-test.
export default defineConfig({
  test: {
    environment: 'jsdom',
  },
});
