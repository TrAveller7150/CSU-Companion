import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'cn.edu.csu.companion',
  appName: 'CSU Companion',
  webDir: 'dist-mobile',
  android: {
    adjustMarginsForEdgeToEdge: 'force',
  },
};

export default config;
