import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'io.github.mortendnk.dawntune',
  appName: 'DawnTune',
  webDir: 'dist',
  plugins: {
    // Dark system bars with light icons, content not under the bars
    SystemBars: { style: 'DARK', insetsHandling: 'css', initialViewportFitValueHint: 'cover' },
  },
  backgroundColor: '#0e0f11',
  android: {
    // The profile DB ships as an asset in the APK (offline)
    allowMixedContent: false,
  },
};

export default config;
