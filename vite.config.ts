/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  base: './',
  plugins: [
    svelte(),
    VitePWA({
      registerType: 'autoUpdate',
      // Registered manually in main.ts, not in the Android app (Capacitor)
      injectRegister: false,
      includeAssets: ['icon.svg', 'favicon.ico', 'apple-touch-icon-180x180.png'],
      manifest: {
        name: 'DawnTune',
        short_name: 'DawnTune',
        description: 'EQ controller for the Moondrop Dawn Pro 2',
        theme_color: '#0e0f11',
        background_color: '#0e0f11',
        display: 'standalone',
        start_url: './',
        icons: [
          { src: 'pwa-64x64.png', sizes: '64x64', type: 'image/png' },
          { src: 'pwa-192x192.png', sizes: '192x192', type: 'image/png' },
          { src: 'pwa-512x512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
          { src: 'maskable-icon-512x512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
          { src: 'icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' },
        ],
      },
      workbox: {
        // The profile DB is cached at runtime, not precached (thousands of files).
        // Index, meta and targets of the profile DB (~0.7 MB) are precached so the PWA can search
        // and fit even on the first offline start; the ~8850 individual profiles are cached at runtime on first request.
        globPatterns: ['**/*.{js,css,html,svg,png,ico,woff2}', 'db/index.json', 'db/meta.json', 'db/targets/*.json'],
        globIgnores: ['db/p/**'],
        runtimeCaching: [
          {
            urlPattern: ({ url }) => url.pathname.includes('/db/'),
            handler: 'StaleWhileRevalidate',
            options: { cacheName: 'dawntune-db', expiration: { maxEntries: 20000 } },
          },
        ],
      },
    }),
  ],
  worker: { format: 'es' },
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
  },
});
