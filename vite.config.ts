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
      includeAssets: ['icon.svg', 'favicon.ico', 'apple-touch-icon-180x180.png'],
      manifest: {
        name: 'DawnTune',
        short_name: 'DawnTune',
        description: 'EQ-Controller für den Moondrop Dawn Pro 2',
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
        // Profil-DB wird zur Laufzeit gecacht, nicht precached (tausende Dateien).
        // Index, Meta und Targets der Profil-DB (~0,7 MB) vorab, damit die PWA auch beim ersten Offline-Start sucht
        // und fittet; die ~8850 Einzelprofile werden beim ersten Abruf zur Laufzeit gecacht.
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
