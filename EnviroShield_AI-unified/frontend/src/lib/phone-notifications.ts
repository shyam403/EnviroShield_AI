import type { AlertTier } from "./critical-percent";

export type PhoneNotificationPermission = "granted" | "denied" | "prompt" | "unsupported";

export interface PhoneNotificationPayload {
  title: string;
  body: string;
  largeBody?: string;
  summaryText?: string;
  tier: AlertTier;
  targetTab?: "alerts" | "map";
  tag?: string;
}

const CHANNEL_IDS: Record<Exclude<AlertTier, "normal">, string> = {
  critical: "enviroshield-critical-v2",
  high: "enviroshield-high-v2",
  warning: "enviroshield-medium-v2",
};

const LEGACY_CHANNEL_IDS = ["enviroshield-critical", "enviroshield-high", "enviroshield-warning"];

const TIER_COLORS: Record<AlertTier, string> = {
  critical: "#EF4444",
  high: "#F97316",
  warning: "#F59E0B",
  normal: "#10B981",
};

let channelsEnsured = false;
let rollingNotificationId = 1000;

function nextNotificationId(): number {
  rollingNotificationId = rollingNotificationId >= 2_000_000_000 ? 1000 : rollingNotificationId + 1;
  return rollingNotificationId;
}

export async function isNativeCapacitorApp(): Promise<boolean> {
  if (typeof window === "undefined") return false;
  try {
    const { Capacitor } = await import("@capacitor/core");
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
}

export async function ensureAndroidNotificationChannels(): Promise<void> {
  if (channelsEnsured) return;
  if (!(await isNativeCapacitorApp())) return;

  try {
    const { Capacitor } = await import("@capacitor/core");
    if (Capacitor.getPlatform() !== "android") {
      channelsEnsured = true;
      return;
    }

    const { LocalNotifications } = await import("@capacitor/local-notifications");
    await Promise.allSettled(
      LEGACY_CHANNEL_IDS.map((id) => LocalNotifications.deleteChannel({ id })),
    );
    await Promise.all([
      LocalNotifications.createChannel({
        id: CHANNEL_IDS.critical,
        name: "Critical Disaster Alerts",
        description: "Urgent evacuation and critical hazard alerts (90%+)",
        importance: 5,
        visibility: 1,
        vibration: true,
        lights: true,
        lightColor: "#EF4444",
      }),
      LocalNotifications.createChannel({
        id: CHANNEL_IDS.high,
        name: "High Alerts",
        description: "High-severity disaster notifications (75–89%)",
        importance: 4,
        visibility: 1,
        vibration: true,
        lights: true,
        lightColor: "#F97316",
      }),
      LocalNotifications.createChannel({
        id: CHANNEL_IDS.warning,
        name: "Medium Alerts",
        description: "Medium-level environmental hazard notifications (50–74%)",
        importance: 3,
        visibility: 1,
        vibration: true,
        lights: true,
        lightColor: "#F59E0B",
      }),
    ]);
    channelsEnsured = true;
  } catch {
    // Channel creation failed or unavailable; fallback to default channel.
  }
}

export async function getPhoneNotificationPermission(): Promise<PhoneNotificationPermission> {
  if (typeof window === "undefined") return "unsupported";

  if (await isNativeCapacitorApp()) {
    try {
      const { LocalNotifications } = await import("@capacitor/local-notifications");
      const status = await LocalNotifications.checkPermissions();
      if (status.display === "granted") return "granted";
      if (status.display === "denied") return "denied";
      return "prompt";
    } catch {
      return "unsupported";
    }
  }

  if (typeof Notification === "undefined") return "unsupported";
  if (Notification.permission === "granted") return "granted";
  if (Notification.permission === "denied") return "denied";
  return "prompt";
}

export async function requestPhoneNotificationPermission(): Promise<PhoneNotificationPermission> {
  if (typeof window === "undefined") return "unsupported";

  if (await isNativeCapacitorApp()) {
    try {
      const { LocalNotifications } = await import("@capacitor/local-notifications");
      const current = await LocalNotifications.checkPermissions();
      const result =
        current.display === "granted" ? current : await LocalNotifications.requestPermissions();

      if (result.display === "granted") {
        await ensureAndroidNotificationChannels();
        return "granted";
      }
      return result.display === "denied" ? "denied" : "prompt";
    } catch {
      return "unsupported";
    }
  }

  if (typeof Notification === "undefined") return "unsupported";
  if (Notification.permission === "granted") return "granted";
  try {
    const perm = await Notification.requestPermission();
    return perm === "granted" ? "granted" : perm === "denied" ? "denied" : "prompt";
  } catch {
    return "unsupported";
  }
}

export async function sendPhoneCentreNotification(
  payload: PhoneNotificationPayload,
  options?: { requestIfPrompt?: boolean },
): Promise<{ delivered: boolean; permission: PhoneNotificationPermission }> {
  if (typeof window === "undefined") {
    return { delivered: false, permission: "unsupported" };
  }

  const effectiveTier: Exclude<AlertTier, "normal"> =
    payload.tier === "normal" ? "warning" : payload.tier;

  if (await isNativeCapacitorApp()) {
    try {
      const { LocalNotifications } = await import("@capacitor/local-notifications");
      let permission = await getPhoneNotificationPermission();
      if (permission === "prompt" && options?.requestIfPrompt !== false) {
        permission = await requestPhoneNotificationPermission();
      }
      if (permission !== "granted") {
        return { delivered: false, permission };
      }

      await ensureAndroidNotificationChannels();

      await LocalNotifications.schedule({
        notifications: [
          {
            id: nextNotificationId(),
            title: payload.title,
            body: payload.body,
            largeBody: payload.largeBody ?? payload.body,
            summaryText: payload.summaryText ?? "EnviroShield AI Disaster Alert",
            channelId: CHANNEL_IDS[effectiveTier],
            smallIcon: "ic_stat_alert",
            iconColor: TIER_COLORS[effectiveTier],
            foreground: effectiveTier === "critical" || effectiveTier === "high",
            autoCancel: true,
            extra: {
              tab: payload.targetTab ?? (effectiveTier === "critical" ? "map" : "alerts"),
            },
          },
        ],
      });

      return { delivered: true, permission: "granted" };
    } catch {
      return { delivered: false, permission: await getPhoneNotificationPermission() };
    }
  }

  if (typeof Notification === "undefined") {
    return { delivered: false, permission: "unsupported" };
  }

  let permission = await getPhoneNotificationPermission();
  if (permission === "prompt" && options?.requestIfPrompt) {
    permission = await requestPhoneNotificationPermission();
  }
  if (permission !== "granted") {
    return { delivered: false, permission };
  }

  try {
    new Notification(payload.title, {
      body: payload.body,
      icon: "/icon-192.png",
      badge: "/icon-192.png",
      tag: payload.tag ?? `enviroshield-${effectiveTier}`,
    });
    return { delivered: true, permission: "granted" };
  } catch {
    return { delivered: false, permission };
  }
}

export async function registerNotificationTapListener(
  onNavigate: (tab: "alerts" | "map") => void,
): Promise<() => void> {
  if (!(await isNativeCapacitorApp())) return () => {};
  try {
    const { LocalNotifications } = await import("@capacitor/local-notifications");
    const handle = await LocalNotifications.addListener(
      "localNotificationActionPerformed",
      (event) => {
        const extra = event.notification?.extra as { tab?: unknown } | undefined;
        if (extra?.tab === "map") {
          onNavigate("map");
        } else {
          onNavigate("alerts");
        }
      },
    );
    return () => {
      void handle.remove();
    };
  } catch {
    return () => {};
  }
}
