import { defineConfig, minimal2023Preset } from '@vite-pwa/assets-generator/config';

export default defineConfig({
  preset: { ...minimal2023Preset, maskable: { ...minimal2023Preset.maskable, padding: 0.1, resizeOptions: { background: '#0e0f11' } }, apple: { ...minimal2023Preset.apple, resizeOptions: { background: '#0e0f11' } } },
  images: ['public/icon.svg'],
});
