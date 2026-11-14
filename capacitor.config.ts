import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'io.github.mortendnk.dawntune',
  appName: 'DawnTune',
  webDir: 'dist',
  plugins: {
    // Dunkle Systemleisten mit hellen Symbolen, Inhalt nicht unter den Leisten
    SystemBars: { style: 'DARK', insetsHandling: 'css', initialViewportFitValueHint: 'cover' },
  },
  backgroundColor: '#0e0f11',
  android: {
    // Profil-DB liegt als Asset im APK (offline)
    allowMixedContent: false,
  },
};

export default config;
