import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

// Student storefront (index.html) and admin console (admin.html) are built as separate entrypoints.
export default defineConfig({
  build: {
    rollupOptions: {
      input: {
        main: fileURLToPath(new URL('./index.html', import.meta.url)),
        admin: fileURLToPath(new URL('./admin.html', import.meta.url)),
        live: fileURLToPath(new URL('./live-test.html', import.meta.url)),
      },
    },
  },
});
