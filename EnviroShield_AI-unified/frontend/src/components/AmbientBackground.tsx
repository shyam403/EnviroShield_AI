import type { AlertTier } from "@/lib/critical-percent";

interface AmbientBackgroundProps {
  tier?: AlertTier;
}

export default function AmbientBackground({ tier = "normal" }: AmbientBackgroundProps) {
  const primaryOrb =
    tier === "critical" || tier === "high"
      ? "bg-danger/22"
      : tier === "warning"
        ? "bg-warn/20"
        : "bg-primary/22";

  const secondaryOrb =
    tier === "critical" ? "bg-warn/16" : tier === "high" ? "bg-danger/14" : "bg-info/18";

  return (
    <div
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-0 overflow-hidden select-none"
    >
      <div
        className={`ambient-orb-1 absolute -top-24 -left-20 h-72 w-72 rounded-full blur-3xl transition-colors duration-700 ${primaryOrb}`}
      />
      <div
        className={`ambient-orb-2 absolute top-1/3 -right-24 h-80 w-80 rounded-full blur-3xl transition-colors duration-700 ${secondaryOrb}`}
      />
      <div className="ambient-orb-3 absolute -bottom-24 left-1/4 h-72 w-72 rounded-full bg-safe/15 blur-3xl" />
    </div>
  );
}
