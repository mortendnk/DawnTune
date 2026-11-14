import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'io.github.mortendnk.dawntune',
  appName: 'DawnTune',
  webDir: 'dist',
  android: {
    // Profil-DB liegt als Asset im APK (offline)
    allowMixedContent: false,
  },
};

export default config;
