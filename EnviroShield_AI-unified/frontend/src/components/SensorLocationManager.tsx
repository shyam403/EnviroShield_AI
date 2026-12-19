/**
 * Owner-only sensor location management (Settings → Developer Options).
 *
 * The component is never rendered for a viewer, and every write also passes
 * through the database's owner-only RLS policies, so hiding it is a convenience
 * rather than the security boundary. No coordinate is ever guessed: a device
 * without an entered position stays unmapped.
 */

import { useEffect, useMemo, useState } from "react";
import { MapPin, Plus, RefreshCw } from "lucide-react";

import LocationPickerModal from "@/components/LocationPickerModal";
import { DeviceTypeBadge } from "@/components/SensorReadings";
import { supabase } from "@/integrations/supabase/client";
import { useI18n } from "@/lib/i18n";
import { formatLocalizedAge } from "@/lib/i18n-core";
import {
  SENSOR_REGISTRY_MIGRATION,
  deviceTypeOf,
  parseCoordinate,
  saveSensorDevice,
  validateDescription,
  validateDeviceId,
  validateDisplayName,
  type SensorDeviceType,
  type SensorRegistry,
} from "@/lib/sensor-devices";

interface Props {
  role: "owner" | "viewer" | null;
  registry: SensorRegistry;
}

interface FormState {
  device_id: string;
  display_name: string;
  device_type: SensorDeviceType;
  latitude: string;
  longitude: string;
  location_description: string;
  is_active: boolean;
}

const EMPTY_FORM: FormState = {
  device_id: "",
  display_name: "",
  // EnviroShield has no installed hardware: simulated is the safe default.
  device_type: "simulated",
  latitude: "",
  longitude: "",
  location_description: "",
  is_active: true,
};

type Mode = { kind: "new" } | { kind: "edit"; deviceId: string } | null;

export default function SensorLocationManager({ role, registry }: Props) {
  const { t } = useI18n();
  const isOwner = role === "owner";

  const [mode, setMode] = useState<Mode>(null);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [savedMessage, setSavedMessage] = useState<string | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [observedIds, setObservedIds] = useState<string[]>([]);

  // Device IDs that are actually reporting telemetry: offered as quick fills so
  // an owner does not have to remember an identifier. Nothing is registered
  // automatically.
  useEffect(() => {
    if (!isOwner) return;
    let cancelled = false;
    void supabase
      .from("flood_telemetry")
      .select("station_id")
      .order("created_at", { ascending: false })
      .limit(200)
      .then(({ data }) => {
        if (cancelled || !data) return;
        const unique = [
          ...new Set((data as { station_id: string }[]).map((row) => row.station_id)),
        ];
        setObservedIds(unique.sort());
      });
    return () => {
      cancelled = true;
    };
  }, [isOwner]);

  const registeredIds = useMemo(
    () => new Set(registry.devices.map((device) => device.device_id)),
    [registry.devices],
  );

  const suggestions = observedIds.filter((id) => !registeredIds.has(id));

  if (!isOwner) return null;

  const openNew = () => {
    setMode({ kind: "new" });
    setForm(EMPTY_FORM);
    setFormError(null);
    setSavedMessage(null);
  };

  const openEdit = (deviceId: string) => {
    const device = registry.devices.find((item) => item.device_id === deviceId);
    if (!device) return;
    setMode({ kind: "edit", deviceId });
    setForm({
      device_id: device.device_id,
      display_name: device.display_name,
      device_type: deviceTypeOf(device),
      latitude: device.latitude != null ? String(device.latitude) : "",
      longitude: device.longitude != null ? String(device.longitude) : "",
      location_description: device.location_description ?? "",
      is_active: device.is_active,
    });
    setFormError(null);
    setSavedMessage(null);
  };

  const closeForm = () => {
    setMode(null);
    setFormError(null);
  };

  const applyPick = (lat: number, lng: number) => {
    setForm((current) => ({
      ...current,
      latitude: lat.toFixed(6),
      longitude: lng.toFixed(6),
    }));
    setPickerOpen(false);
    setFormError(null);
  };

  const submit = async () => {
    if (!mode) return;

    const nameError = validateDisplayName(form.display_name);
    const idError = mode.kind === "new" ? validateDeviceId(form.device_id) : null;
    const descriptionError = validateDescription(form.location_description);
    const latitude = parseCoordinate(form.latitude, "latitude");
    const longitude = parseCoordinate(form.longitude, "longitude");

    if (nameError ?? idError ?? descriptionError ?? latitude.error ?? longitude.error) {
      setFormError(nameError ?? idError ?? descriptionError ?? latitude.error ?? longitude.error);
      return;
    }

    if ((latitude.value === null) !== (longitude.value === null)) {
      setFormError(t("sensorManager.bothCoordsError"));
      return;
    }

    setSaving(true);
    setFormError(null);

    const result = await saveSensorDevice(
      {
        device_id: mode.kind === "new" ? form.device_id.trim() : mode.deviceId,
        display_name: form.display_name,
        device_type: form.device_type,
        // The database keeps the pair consistent: simulated devices are always
        // demo locations, physical devices never are.
        is_demo_location: form.device_type === "simulated",
        latitude: latitude.value,
        longitude: longitude.value,
        location_description: form.location_description,
        is_active: form.is_active,
      },
      { isNew: mode.kind === "new" },
    );

    setSaving(false);

    if (result.error) {
      setFormError(result.error);
      return;
    }

    await registry.refresh();
    setSavedMessage(
      mode.kind === "new"
        ? t("sensorManager.deviceRegistered", { name: result.device?.display_name ?? "Device" })
        : t("sensorManager.deviceUpdated", { name: result.device?.display_name ?? "Device" }),
    );
    setMode(null);
  };

  return (
    <section aria-labelledby="sensor-locations-heading" className="space-y-3">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 id="sensor-locations-heading" className="text-sm font-bold text-foreground">
            {t("sensorManager.title")}
          </h3>
          <p className="mt-0.5 text-[11px] leading-relaxed text-muted-foreground">
            {t("sensorManager.description")}
          </p>
        </div>
        <button
          type="button"
          onClick={() => void registry.refresh()}
          aria-label={t("sensorManager.refresh")}
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-border text-muted-foreground hover:text-foreground"
        >
          <RefreshCw
            className={`h-3.5 w-3.5 ${registry.loading ? "animate-spin" : ""}`}
            aria-hidden="true"
          />
        </button>
      </div>

      {registry.missingRegistry && (
        <div className="rounded-xl border border-warn/40 bg-warn/10 p-2.5 text-[11px] leading-relaxed text-warn">
          <p className="font-bold">{t("sensorManager.registryTableMissingTitle")}</p>
          <p className="mt-1">
            {t("sensorManager.registryTableMissingBody", { migration: SENSOR_REGISTRY_MIGRATION })}
          </p>
        </div>
      )}

      {!registry.missingRegistry && registry.error && (
        <p className="rounded-xl border border-danger/30 bg-danger/10 p-2.5 text-[11px] text-danger">
          {t("map.registryLoadError", { error: registry.error })}
        </p>
      )}

      {savedMessage && (
        <p className="rounded-xl border border-safe/40 bg-safe/10 p-2.5 text-[11px] font-semibold text-safe">
          {savedMessage}
        </p>
      )}

      <div className="space-y-1.5">
        {registry.devices.length === 0 && !registry.loading && (
          <p className="rounded-xl border border-border bg-secondary/40 p-2.5 text-[11px] text-muted-foreground">
            {t("sensorManager.noneYet")}
          </p>
        )}

        {registry.devices.map((device) => (
          <div
            key={device.device_id}
            className="rounded-xl border border-border bg-secondary/40 p-2.5"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="truncate text-[11px] font-bold text-foreground">
                  {device.display_name}
                </p>
                <p className="truncate font-mono text-[10px] text-muted-foreground">
                  {device.device_id}
                </p>
                <div className="mt-1 flex flex-wrap items-center gap-1">
                  <DeviceTypeBadge deviceType={deviceTypeOf(device)} />
                  {device.is_demo_location && (
                    <span className="rounded border border-warn/40 bg-warn/10 px-1.5 py-0.5 text-[9px] font-black uppercase tracking-wide text-warn">
                      {t("sensorManager.demoLocationTag")}
                    </span>
                  )}
                </div>
              </div>
              <button
                type="button"
                onClick={() => openEdit(device.device_id)}
                className="shrink-0 rounded-lg border border-border px-2 py-1 text-[10px] font-bold text-foreground hover:bg-secondary"
              >
                {t("common.edit")}
              </button>
            </div>
            <p className="mt-1 text-[10px] text-muted-foreground">
              {device.latitude != null && device.longitude != null
                ? `${device.latitude.toFixed(5)}, ${device.longitude.toFixed(5)}`
                : t("sensorManager.noCoords")}
              {device.location_description ? ` · ${device.location_description}` : ""}
            </p>
            {device.is_demo_location && (
              <p className="text-[10px] font-semibold text-warn">{t("sensor.demoLocationTitle")}</p>
            )}
            <p className="text-[10px] text-muted-foreground">
              {device.is_active ? t("common.active") : t("common.inactive")} ·{" "}
              {t("sensorManager.locationUpdated", {
                age: formatLocalizedAge(device.last_location_at, t),
              })}
            </p>
          </div>
        ))}
      </div>

      {!mode && (
        <button
          type="button"
          onClick={openNew}
          className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-info/40 bg-info/10 py-2 text-[11px] font-bold text-info"
        >
          <Plus className="h-3.5 w-3.5" aria-hidden="true" /> {t("sensorManager.add")}
        </button>
      )}

      {mode && (
        <div className="space-y-2 rounded-xl border border-info/30 bg-info/5 p-3">
          <p className="text-[11px] font-bold text-foreground">
            {mode.kind === "new"
              ? t("sensorManager.newTitle")
              : t("sensorManager.editTitle", { id: mode.deviceId })}
          </p>

          <div className="space-y-1.5">
            <label className="block text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
              {t("sensorManager.deviceId")}
            </label>
            <input
              type="text"
              value={form.device_id}
              onChange={(event) =>
                setForm((current) => ({ ...current, device_id: event.target.value }))
              }
              readOnly={mode.kind === "edit"}
              placeholder="ENVIRO-001"
              className="w-full rounded-lg border border-border bg-background px-2.5 py-2 font-mono text-sm text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring read-only:opacity-60"
            />
            {mode.kind === "new" && suggestions.length > 0 && (
              <div className="flex flex-wrap gap-1">
                <span className="text-[10px] text-muted-foreground">
                  {t("sensorManager.reportingNow")}
                </span>
                {suggestions.slice(0, 6).map((id) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() =>
                      setForm((current) => ({
                        ...current,
                        device_id: id,
                        display_name: current.display_name || id,
                      }))
                    }
                    className="rounded border border-border px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground hover:text-foreground"
                  >
                    {id}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="space-y-1.5">
            <label className="block text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
              {t("sensorManager.displayName")}
            </label>
            <input
              type="text"
              value={form.display_name}
              onChange={(event) =>
                setForm((current) => ({ ...current, display_name: event.target.value }))
              }
              placeholder="Nadi Ghat river gauge (simulated)"
              className="w-full rounded-lg border border-border bg-background px-2.5 py-2 text-sm text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
          </div>

          <div className="space-y-1.5">
            <label className="block text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
              {t("sensorManager.deviceType")}
            </label>
            <div className="grid grid-cols-2 gap-1.5">
              {(["simulated", "physical"] as const).map((type) => (
                <button
                  key={type}
                  type="button"
                  aria-pressed={form.device_type === type}
                  onClick={() => setForm((current) => ({ ...current, device_type: type }))}
                  className={`rounded-lg border py-2 text-[11px] font-bold capitalize ${
                    form.device_type === type
                      ? "border-info bg-info/15 text-info"
                      : "border-border text-muted-foreground hover:text-foreground"
                  }`}
                >
                  {type === "simulated"
                    ? t("sensorManager.simulated")
                    : t("sensorManager.physical")}
                </button>
              ))}
            </div>
            <p className="text-[10px] leading-relaxed text-muted-foreground">
              {form.device_type === "simulated"
                ? t("sensorManager.simTypeNote")
                : t("sensorManager.physTypeNote")}
            </p>
          </div>

          <div className="grid grid-cols-1 min-[360px]:grid-cols-2 gap-1.5">
            <div className="space-y-1">
              <label className="block text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                {t("sensorManager.latitude")}
              </label>
              <input
                type="text"
                inputMode="decimal"
                value={form.latitude}
                onChange={(event) =>
                  setForm((current) => ({ ...current, latitude: event.target.value }))
                }
                placeholder="20.31000"
                className="w-full rounded-lg border border-border bg-background px-2.5 py-2 font-mono text-sm text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
              />
            </div>
            <div className="space-y-1">
              <label className="block text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                {t("sensorManager.longitude")}
              </label>
              <input
                type="text"
                inputMode="decimal"
                value={form.longitude}
                onChange={(event) =>
                  setForm((current) => ({ ...current, longitude: event.target.value }))
                }
                placeholder="85.80000"
                className="w-full rounded-lg border border-border bg-background px-2.5 py-2 font-mono text-sm text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
              />
            </div>
          </div>

          <button
            type="button"
            onClick={() => setPickerOpen(true)}
            className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-border py-2 text-[11px] font-bold text-foreground hover:bg-secondary"
          >
            <MapPin className="h-3.5 w-3.5" aria-hidden="true" /> {t("sensorManager.pickOnMap")}
          </button>

          <div className="space-y-1.5">
            <label className="block text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
              {t("sensorManager.locationDescription")}
            </label>
            <input
              type="text"
              value={form.location_description}
              onChange={(event) =>
                setForm((current) => ({
                  ...current,
                  location_description: event.target.value,
                }))
              }
              placeholder="DEMO / SIMULATION LOCATION — synthetic riverbank position"
              className="w-full rounded-lg border border-border bg-background px-2.5 py-2 text-sm text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
          </div>

          <div className="flex items-center justify-between gap-3 rounded-lg border border-border px-2.5 py-2">
            <div className="min-w-0">
              <p className="text-[11px] font-semibold text-foreground">
                {t("sensorManager.activeLabel")}
              </p>
              <p className="text-[10px] text-muted-foreground">{t("sensorManager.activeHint")}</p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={form.is_active}
              aria-label={t("sensorManager.activeLabel")}
              onClick={() => setForm((current) => ({ ...current, is_active: !current.is_active }))}
              className={`flex h-8 w-12 shrink-0 items-center rounded-full border px-1 transition-colors ${
                form.is_active ? "border-safe/50 bg-safe/30" : "border-border bg-background/60"
              }`}
            >
              <span
                className={`flex h-6 w-6 items-center justify-center rounded-full bg-background text-[9px] font-black text-foreground shadow-sm transition-transform ${
                  form.is_active ? "translate-x-4" : "translate-x-0"
                }`}
              >
                {form.is_active ? t("common.on") : t("common.off")}
              </span>
            </button>
          </div>

          {formError && (
            <p className="rounded-lg border border-danger/30 bg-danger/10 p-2 text-[10px] leading-relaxed text-danger">
              {formError}
            </p>
          )}

          <div className="flex gap-1.5">
            <button
              type="button"
              onClick={() => void submit()}
              disabled={saving}
              className="flex-1 rounded-xl bg-primary py-2.5 text-xs font-black uppercase tracking-wider text-primary-foreground disabled:opacity-60"
            >
              {saving ? t("common.saving") : t("sensorManager.saveLocation")}
            </button>
            <button
              type="button"
              onClick={closeForm}
              className="rounded-xl border border-border px-3 py-2.5 text-xs font-bold text-muted-foreground"
            >
              {t("common.cancel")}
            </button>
          </div>
        </div>
      )}

      <p className="text-[10px] leading-relaxed text-muted-foreground/80">
        {t("sensorManager.footerPolicy")}
      </p>

      <LocationPickerModal
        open={pickerOpen}
        initial={
          parseCoordinate(form.latitude, "latitude").value != null &&
          parseCoordinate(form.longitude, "longitude").value != null
            ? {
                lat: parseCoordinate(form.latitude, "latitude").value as number,
                lng: parseCoordinate(form.longitude, "longitude").value as number,
              }
            : null
        }
        onClose={() => setPickerOpen(false)}
        onPick={applyPick}
      />
    </section>
  );
}
