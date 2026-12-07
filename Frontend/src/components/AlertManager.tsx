"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Bell, CircleAlert, CircleCheck, RefreshCw } from "lucide-react";
import { authenticatedFetch } from "@/lib/auth";
import { asObject, formatDateWithSeconds, pick, type JsonObject } from "@/lib/data";

type AlertRecord = {
  key: string;
  stationId: string;
  stationName: string;
  deviceId: string;
  faultCode: string;
  alertType: string;
  active: boolean;
  eventType: "FAULT" | "FAULT_CLEARED" | "SUMMARY";
  tone: "critical" | "warning" | "resolved";
  occurredAt: string | null;
  sampleId: string;
};

type StationRow = { id: string; name: string };

export function AlertManager({ stationId, compact = false }: { stationId?: string; compact?: boolean }) {
  const [alerts, setAlerts] = useState<AlertRecord[]>([]);
  const [stations, setStations] = useState<StationRow[]>([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [filter, setFilter] = useState<"all" | "active" | "cleared" | "summaries">("all");
  const [page, setPage] = useState(1);
  const pageSize = 10;

  const refresh = useCallback(async () => {
    setRefreshing(true);
    setError("");
    try {
      let stationRows: StationRow[];
      if (stationId) {
        const response = await authenticatedFetch(`/api/backend/api/stations/${encodeURIComponent(stationId)}`);
        if (!response.ok) throw new Error(`Station API returned ${response.status}`);
        const payload = asObject(await response.json());
        const station = asObject(payload.station ?? payload);
        stationRows = [{ id: stationId, name: String(pick(station, "name", "station_name") ?? `Station ${stationId}`) }];
      } else {
        const response = await authenticatedFetch("/api/backend/api/stations?limit=100");
        if (!response.ok) throw new Error(`Stations API returned ${response.status}`);
        const payload = asObject(await response.json());
        stationRows = (Array.isArray(payload.stations) ? payload.stations : []).map(value => {
          const station = asObject(value);
          const id = String(pick(station, "id", "station_id", "dispenser_id") ?? "");
          return { id, name: String(pick(station, "name", "station_name") ?? `Station ${id}`) };
        }).filter(station => station.id);
      }
      setStations(stationRows);

      const responses = await Promise.all(stationRows.map(async station => {
        const response = await authenticatedFetch(`/api/backend/api/telemetry?station_id=${encodeURIComponent(station.id)}&limit=100`);
        if (!response.ok) throw new Error(`${station.name}: telemetry API returned ${response.status}`);
        const payload = asObject(await response.json());
        return { station, samples: Array.isArray(payload.samples) ? payload.samples.map(asObject) : [] };
      }));

      const latestByFault = new Map<string, AlertRecord>();
      for (const { station, samples } of responses) {
        const orderedSamples = [...samples].reverse(); // API returns newest first; fold oldest to newest.
        for (const sample of orderedSamples) {
          const payload = asObject(sample.raw_payload);
          const event = asObject(payload.event);
          const type = String(event.type ?? "").toUpperCase();
          if (type !== "FAULT" && type !== "FAULT_CLEARED" && type !== "SUMMARY") continue;

          const deviceId = String(sample.device_id ?? "Unknown device");
          const occurredAtValue = sample.measured_at ?? sample.received_at;
          if (type === "SUMMARY") {
            const stopReason = String(event.stop_reason ?? "FILL_SESSION");
            const sessionNo = String(event.session_no ?? sample.sample_id ?? "unknown");
            const key = `${station.id}:${deviceId}:SUMMARY:${sessionNo}`;
            latestByFault.set(key, {
              key,
              stationId: station.id,
              stationName: station.name,
              deviceId,
              faultCode: stopReason,
              alertType: "SUMMARY",
              active: false,
              eventType: "SUMMARY",
              tone: summaryTone(stopReason),
              occurredAt: typeof occurredAtValue === "string" ? occurredAtValue : null,
              sampleId: String(sample.sample_id ?? ""),
            });
            continue;
          }
          const faultCode = String(event.fault_code ?? "UNKNOWN_FAULT");
          const key = `${station.id}:${deviceId}:${faultCode}`;
          const alertType = normalizeAlertType(event.alert_type, faultCode);
          const active = type === "FAULT";
          latestByFault.set(key, {
            key,
            stationId: station.id,
            stationName: station.name,
            deviceId,
            faultCode,
            alertType,
            active,
            eventType: type,
            tone: active ? severityTone(alertType) : "resolved",
            occurredAt: typeof occurredAtValue === "string" ? occurredAtValue : null,
            sampleId: String(sample.sample_id ?? ""),
          });
        }
      }

      setAlerts([...latestByFault.values()].sort((a, b) => (b.occurredAt ?? "").localeCompare(a.occurredAt ?? "")));
      setPage(1);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load alerts.");
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [stationId]);

  useEffect(() => { void refresh(); }, [refresh]);

  const counts = useMemo(() => ({
    active: alerts.filter(alert => alert.eventType === "FAULT" && alert.active).length,
    cleared: alerts.filter(alert => alert.eventType === "FAULT_CLEARED").length,
    summaries: alerts.filter(alert => alert.eventType === "SUMMARY").length,
  }), [alerts]);
  const filteredAlerts = useMemo(() => alerts.filter(alert => {
    if (filter === "active") return alert.eventType === "FAULT" && alert.active;
    if (filter === "cleared") return alert.eventType === "FAULT_CLEARED";
    if (filter === "summaries") return alert.eventType === "SUMMARY";
    return true;
  }), [alerts, filter]);
  const pageCount = Math.max(1, Math.ceil(filteredAlerts.length / pageSize));
  const visibleAlerts = filteredAlerts.slice((page - 1) * pageSize, page * pageSize);
  const heading = stationId ? "Station alerts" : compact ? "Recent alerts" : "Alerts";

  return (
    <section className="panel alert-manager">
      {(stationId || compact) && (
        <div className="panel-title-row">
          <div><div className="panel-title">{heading}</div></div>
          <button className="btn" type="button" onClick={() => void refresh()} disabled={refreshing}>
            <RefreshCw size={13} className={refreshing ? "loading-spinner" : ""} /> Refresh
          </button>
        </div>
      )}
      {!stationId && !compact && (
        <div className="panel-title-row">
          <div><div className="panel-title">{heading}</div><div className="panel-caption">{stations.length} stations monitored</div></div>
          <button className="btn" type="button" onClick={() => void refresh()} disabled={refreshing}>
            <RefreshCw size={13} className={refreshing ? "loading-spinner" : ""} /> Refresh
          </button>
        </div>
      )}

      <div className="alert-counts">
        <button type="button" className={`alert-count all ${filter === "all" ? "selected" : ""}`} aria-pressed={filter === "all"} onClick={() => { setFilter("all"); setPage(1); }}>All · {alerts.length}</button>
        <button type="button" className={`alert-count active ${filter === "active" ? "selected" : ""}`} aria-pressed={filter === "active"} onClick={() => { setFilter("active"); setPage(1); }}><CircleAlert size={14} /> {counts.active} active</button>
        <button type="button" className={`alert-count cleared ${filter === "cleared" ? "selected" : ""}`} aria-pressed={filter === "cleared"} onClick={() => { setFilter("cleared"); setPage(1); }}><CircleCheck size={14} /> {counts.cleared} cleared</button>
        <button type="button" className={`alert-count summary ${filter === "summaries" ? "selected" : ""}`} aria-pressed={filter === "summaries"} onClick={() => { setFilter("summaries"); setPage(1); }}><CircleCheck size={14} /> {counts.summaries} summaries</button>
      </div>
      {error && <div className="alert-load-error" role="alert">Could not load alert data: {error}</div>}
      {loading ? <div className="empty-state">Loading alerts…</div> : filteredAlerts.length ? (
        <div className="alert-event-list">
          {visibleAlerts.map(alert => {
            const tone = alert.tone;
            return (
              <article className={`alert-event ${tone}`} key={alert.key}>
                <span className="alert-event-icon">{alert.active ? <Bell size={17} /> : <CircleCheck size={17} />}</span>
                <div className="alert-event-body">
                  <div className="alert-event-title-row">
                    <strong>{alert.eventType === "SUMMARY" ? "Fill session summary" : alertTypeLabel(alert.alertType)}</strong>
                    <span className={`alert-event-state ${tone}`}>{alert.eventType === "SUMMARY" ? "Summary" : alert.active ? "Active" : "Cleared"}</span>
                  </div>
                  <div className="alert-event-detail">{alert.faultCode} · Device {alert.deviceId}</div>
                  <div className="alert-event-meta">
                    {!stationId && <Link href={`/station/${encodeURIComponent(alert.stationId)}?view=alerts`}>{alert.stationName}</Link>}
                    {stationId && <span>{alert.stationName}</span>}
                    <span>{alert.occurredAt ? formatDateWithSeconds(alert.occurredAt) : "Time unavailable"}</span>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      ) : (
        <div className="empty-state"><Bell size={19} /><div>{filter === "all" ? "No alert events found in the available telemetry." : `No ${filter} events found in the available telemetry.`}</div></div>
      )}
      {!loading && filteredAlerts.length > pageSize && (
        <nav className="history-pagination alert-pagination" aria-label="Alert pages">
          <span>{(page - 1) * pageSize + 1}–{Math.min(page * pageSize, filteredAlerts.length)} of {filteredAlerts.length} events</span>
          <div className="pagination-controls">
            <button className="btn" disabled={page === 1} onClick={() => setPage(1)}>First</button>
            <button className="btn" disabled={page === 1} onClick={() => setPage(value => Math.max(1, value - 1))}>Previous</button>
            <span className="alert-page-label">Page {page} of {pageCount}</span>
            <button className="btn" disabled={page === pageCount} onClick={() => setPage(value => Math.min(pageCount, value + 1))}>Next</button>
            <button className="btn" disabled={page === pageCount} onClick={() => setPage(pageCount)}>Last</button>
          </div>
        </nav>
      )}
      <p className="alert-data-note">Showing events found in the latest 100 telemetry samples per station. Older events may not appear. Device inactivity is not inferred from telemetry silence.</p>
    </section>
  );
}

function normalizeAlertType(rawType: unknown, faultCode: string) {
  const value = String(rawType ?? "").toUpperCase();
  if (["LOW_WATER", "LEAK", "DEVICE_OFFLINE", "SENSOR_FAULT", "FILL_ABORTED"].includes(value)) return value;
  if (["NO_FLOW"].includes(faultCode)) return "LOW_WATER";
  if (["CAM_FAULT", "SHT_FAULT", "TOF_FAULT", "MASS_FAULT"].includes(faultCode)) return "SENSOR_FAULT";
  if (["TIMEOUT", "LEVEL_LOST"].includes(faultCode)) return "FILL_ABORTED";
  if (["LINK_LOST", "NODE_SILENT"].includes(faultCode)) return "DEVICE_OFFLINE";
  return "FAULT";
}

function alertTypeLabel(alertType: string) {
  return ({
    LOW_WATER: "Low water",
    LEAK: "Water leak",
    DEVICE_OFFLINE: "Device offline",
    SENSOR_FAULT: "Sensor fault",
    FILL_ABORTED: "Fill aborted",
    FAULT: "Device fault",
  } as Record<string, string>)[alertType] ?? alertType.replaceAll("_", " ");
}

function severityTone(alertType: string) {
  if (["SENSOR_FAULT", "DEVICE_OFFLINE", "LEAK", "FAULT"].includes(alertType)) return "critical";
  return "warning";
}

function summaryTone(stopReason: string): AlertRecord["tone"] {
  if (["NO_FLOW", "TIMEOUT", "FAULT"].includes(stopReason)) return "critical";
  if (["BOTTLE_REMOVED", "NOT_A_BOTTLE", "AI_UNAVAILABLE", "UNCERTAIN"].includes(stopReason)) return "warning";
  return "resolved";
}
