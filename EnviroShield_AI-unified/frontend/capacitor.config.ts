import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "com.enviroshield.floodsafe",
  appName: "EnviroShield AI",
  webDir: ".output/public",

  server: {
    // Pin the origin. A changed scheme between APK updates makes Android treat
    // the app as a new site and silently drops the saved login session.
    androidScheme: "https",
  },

  plugins: {
    // In the Android WebView a fetch() to Supabase can fail with the bare error
    // "Failed to fetch" when the WebView network stack or CORS rejects it. With
    // CapacitorHttp enabled, fetch()/XHR calls go through the native Android
    // HTTP client instead, so sign-in and data sync do not depend on the WebView.
    CapacitorHttp: {
      enabled: true,
    },
    LocalNotifications: {
      smallIcon: "ic_stat_alert",
      iconColor: "#EF4444",
    },
  },
};

export default config;
