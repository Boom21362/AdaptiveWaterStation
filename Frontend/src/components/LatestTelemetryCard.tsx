"use client";

import { useEffect, useState } from "react";
import { Activity, Clock3, Radio } from "lucide-react";
import { authenticatedFetch } from "@/lib/auth";
import { asObject, formatDateWithSeconds, type JsonObject } from "@/lib/data";

type TelemetrySample = JsonObject & {
  sample_id: string | number;
  device_id: string;
  measured_at: string | null;
  received_at: string;
  raw_payload: JsonObject;
};

type LoadState = "loading" | "live" | "empty" | "error";

export function LatestTelemetryCard() {
  const [sample, setSample] = useState<TelemetrySample | null>(null);
  const [state, setState] = useState<LoadState>("loading");
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    let inFlight = false;
    const refresh = async () => {
      if (inFlight) return;
      inFlight = true;
      try {
        const response = await authenticatedFetch("/api/backend/api/telemetry?limit=1", { cache: "no-store" });
        const payload = asObject(await response.json());
        if (!response.ok) throw new Error(String(payload.error ?? `API error: ${response.status}`));
        const samples = Array.isArray(payload.samples) ? payload.samples : [];
        if (!active) return;
        setSample(samples.length ? asObject(samples[0]) as TelemetrySample : null);
        setError("");
        setState(samples.length ? "live" : "empty");
      } catch (cause) {
        if (!active) return;
        setError(cause instanceof Error ? cause.message : "Could not load telemetry.");
        setState("error");
      } finally {
        inFlight = false;
      }
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), 5000);
    return () => { active = false; window.clearInterval(timer); };
  }, []);

  const readings = asObject(asObject(sample?.raw_payload).readings);
  const preferredKeys = ["temp_c", "humidity_pct", "flow_pulse_count", "mass_g", "mass_raw"];
  const readingEntries = preferredKeys.filter(key => readings[key] !== undefined && readings[key] !== null)
    .map(key => [key, readings[key]] as [string, unknown]);
  const moreReadings = Object.entries(readings).filter(([key, value]) => !preferredKeys.includes(key) && value !== null && ["string", "number", "boolean"].includes(typeof value));
  readingEntries.push(...moreReadings.slice(0, Math.max(0, 5 - readingEntries.length)));

  return <section className="panel telemetry-panel" aria-live="polite">
    <div className="telemetry-header">
      <div className="telemetry-title-group"><span className="telemetry-icon"><Radio size={16}/></span><div className="panel-title">Latest telemetry</div></div>
      <span className={`telemetry-state ${state}`}><span className="telemetry-state-dot"/>{state === "loading" ? "Loading" : state === "live" ? "Live" : state === "empty" ? "No data" : "Unavailable"}</span>
    </div>
    {sample ? <>
      <div className="telemetry-content">
        <div className="telemetry-details">
          <div className="telemetry-detail"><span><Activity size={12}/> Sample ID</span><strong>{String(sample.sample_id)}</strong></div>
          <div className="telemetry-detail"><span><Radio size={12}/> Device</span><strong>{sample.device_id || "—"}</strong></div>
          <div className="telemetry-detail"><span><Clock3 size={12}/> Received</span><strong>{sample.received_at ? formatDateWithSeconds(sample.received_at) : "—"}</strong></div>
        </div>
      </div>
      {readingEntries.length > 0 && <div className="device-info-grid telemetry-readings">{readingEntries.map(([key, value]) => <div key={key}><span>{readingLabel(key)}</span><strong>{readingValue(key, value)}</strong></div>)}</div>}
    </> : <div className="empty-state">{state === "error" ? error : state === "loading" ? "Loading telemetry…" : "—"}</div>}
  </section>;
}

function readingLabel(key: string) {
  return ({ temp_c: "Temperature", humidity_pct: "Relative humidity", flow_pulse_count: "Cumulative pulse count", mass_g: "Bottle mass", mass_raw: "Raw mass" } as Record<string, string>)[key] ?? key.replaceAll("_", " ");
}

function readingValue(key: string, value: unknown) {
  if (typeof value === "boolean") return value ? "On" : "Off";
  const suffix = key === "temp_c" ? " °C" : key === "humidity_pct" ? " %" : key === "mass_g" ? " g" : "";
  return `${String(value)}${suffix}`;
}
