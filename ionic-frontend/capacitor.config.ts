import type { CapacitorConfig } from '@capacitor/cli';

const isDev = process.env["APP_ENV"] === 'dev';

const config: CapacitorConfig = {
  appId: isDev ? 'de.svenfran.divvyapp.dev' : 'de.svenfran.divvyapp',
  appName: isDev ? 'Divvy-Dev' : 'Divvy',
  webDir: 'www',
  // WebView background until the first web frame (DIV-76): dark like index.html's initial theme, independent of the system mode
  backgroundColor: '#000000',
  server: {
    cleartext: isDev ? true : false,
    androidScheme: isDev ? 'http' : 'https'
  },
  plugins: {
    StatusBar: {
      overlaysWebView: false
    }
  }
};

export default config;
