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
      // Registrierung manuell in main.ts – nicht in der Android-App (Capacitor)
      injectRegister: false,
      includeAssets: ['icon.svg'],
      manifest: {
        name: 'DawnTune',
        short_name: 'DawnTune',
        description: 'EQ-Controller für den Moondrop Dawn Pro 2',
        theme_color: '#0e0f11',
        background_color: '#0e0f11',
        display: 'standalone',
        start_url: './',
        icons: [
          { src: 'icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' },
        ],
      },
      workbox: {
        // Profil-DB wird zur Laufzeit gecacht, nicht precached (tausende Dateien).
        globPatterns: ['**/*.{js,css,html,svg,png,woff2}'],
        globIgnores: ['db/**'],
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
