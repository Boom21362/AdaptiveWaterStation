"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { Activity, ChevronRight, Gauge, RefreshCw, Save } from "lucide-react";
import { PageHeading } from "@/components/AppShell";
import { AlertManager } from "@/components/AlertManager";
import { DataChart } from "@/components/DataChart";
import { asObject, formatDate, formatDateWithSeconds, formatNumber, isStationDisplayedActive, isTelemetryActive, pick, type JsonObject } from "@/lib/data";
import {
  aggregateHourlyFillSessions,
  buildDailyChartRows,
  fetchStationFillSessions,
  getPeriodDateRange,
  type ChartPeriod,
} from "@/lib/charts";
import { authenticatedFetch } from "@/lib/auth";

const tabs = [
  ["sensors", "Sensor status"],
  ["analysis", "Water analysis"],
  ["settings", "Station settings"],
  ["alerts", "Alerts"],
] as const;
const tabEndpoint: Record<string, string> = { analysis: "analytics" };
const FILL_SESSIONS_PAGE_SIZE = 10;

async function readApiJson(url: string) {
  const response = await authenticatedFetch(url, { cache: "no-store" });
  if (!response.ok) throw new Error(`API returned ${response.status}`);
  return asObject(await response.json());
}

export function StationDetail({ id, initialView }: { id: string; initialView: string }) {
  const [view, setView] = useState(initialView === "dashboard" || initialView === "tank" ? "analysis" : initialView);
  const [period, setPeriod] = useState<ChartPeriod>("Today");
  const [data, setData] = useState<JsonObject>({});
  const [station, setStation] = useState<JsonObject>({});
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [name, setName] = useState("");
  const [location, setLocation] = useState("");
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [sensorUpdatedAt, setSensorUpdatedAt] = useState("");
  const [sensorUpdateError, setSensorUpdateError] = useState("");
  const [now, setNow] = useState(0);
  const [fillSessionsOffset, setFillSessionsOffset] = useState(0);
  const [fillSessionPages, setFillSessionPages] = useState<Record<number, number>>({});
  const [fillSessionsLastPage, setFillSessionsLastPage] = useState<number | null>(null);
  const [chartSessions, setChartSessions] = useState<JsonObject[]>([]);

  const loadSensorData = useCallback(async (): Promise<JsonObject> => {
    const encodedId = encodeURIComponent(id);
    const [sensorData, deviceData] = await Promise.all([
      readApiJson(`/api/backend/api/stations/${encodedId}/sensors`),
      readApiJson(`/api/backend/api/devices?station_id=${encodedId}`).catch(() => ({} as JsonObject)),
    ]);
    const sensors = Array.isArray(sensorData.sensors) ? sensorData.sensors.map(asObject) : [];
    const telemetry = await readApiJson(`/api/backend/api/telemetry?station_id=${encodedId}&limit=100`).catch(() => ({} as JsonObject));
    const samples = Array.isArray(telemetry.samples) ? telemetry.samples.map(asObject) : [];
    return {
      ...sensorData,
      devices: Array.isArray(deviceData.devices) ? deviceData.devices.map(asObject) : [],
      telemetry_samples: samples,
    };
  }, [id]);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const encodedId = encodeURIComponent(id);
      const endpoint = tabEndpoint[view];
      const range = getPeriodDateRange(period);
      const needsCharts = view === "analysis";
      const needsHourlySessions = needsCharts && period === "Today";

      const viewUrl = endpoint
        ? `/api/backend/api/stations/${encodedId}/${endpoint}${view === "analysis" ? `?from=${range.from}&to=${range.to}` : ""}`
        : "";
      const historyUrl =
        view === "analysis"
            ? `/api/backend/api/stations/${encodedId}/fill-sessions?limit=${FILL_SESSIONS_PAGE_SIZE}&offset=${fillSessionsOffset}&from=${range.from}&to=${range.to}`
            : "";

      const [stationData, section, history, hourlySessions] = await Promise.all([
        readApiJson(`/api/backend/api/stations/${encodedId}`),
        view === "sensors" ? loadSensorData() : viewUrl ? readApiJson(viewUrl) : Promise.resolve({} as JsonObject),
        historyUrl ? readApiJson(historyUrl) : Promise.resolve(null),
        needsHourlySessions ? fetchStationFillSessions(id, range.from, range.to) : Promise.resolve([] as JsonObject[]),
      ]);

      const fallbackDailySessions =
        needsCharts && period !== "Today" && !Array.isArray(asObject(section).daily)
          ? await fetchStationFillSessions(id, range.from, range.to)
          : [];

      setStation(asObject(stationData.station ?? stationData));
      setData(history ? { ...section, fill_sessions: history.fill_sessions ?? [] } : section);
      setChartSessions(needsHourlySessions ? hourlySessions : fallbackDailySessions);

      const historySessions = history && Array.isArray(history.fill_sessions) ? history.fill_sessions : null;
      if (view === "analysis" && historySessions) {
        const pageNumber = fillSessionsOffset / FILL_SESSIONS_PAGE_SIZE + 1;
        setFillSessionPages(current => ({ ...current, [pageNumber]: historySessions.length }));
        if (historySessions.length < FILL_SESSIONS_PAGE_SIZE) setFillSessionsLastPage(pageNumber);
      }
      if (view === "sensors") {
        setSensorUpdatedAt(new Date().toISOString());
        setSensorUpdateError("");
      }
      const currentStation = asObject(stationData.station ?? stationData);
      setName(String(pick(currentStation, "name", "station_name") ?? ""));
      setLocation(String(pick(currentStation, "location", "address") ?? ""));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load station data.");
    } finally {
      setLoading(false);
    }
  }, [id, view, period, loadSensorData, fillSessionsOffset]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    let active = true;
    let inFlight = false;
    setNow(Date.now());
    const timer = window.setInterval(async () => {
      setNow(Date.now());
      if (inFlight) return;
      inFlight = true;
      try {
        const latestStation = await readApiJson(`/api/backend/api/stations/${encodeURIComponent(id)}`);
        if (active) setStation(asObject(latestStation.station ?? latestStation));
      } catch {
        // Keep the last timestamp; it will age into Inactive if telemetry stops.
      } finally {
        inFlight = false;
      }
    }, 10_000);
    return () => { active = false; window.clearInterval(timer); };
  }, [id]);

  useEffect(() => {
    if (view !== "sensors") return;
    let active = true;
    let inFlight = false;
    const timer = window.setInterval(async () => {
      if (inFlight) return;
      inFlight = true;
      try {
        const result = await loadSensorData();
        if (active) {
          setData(result);
          setSensorUpdatedAt(new Date().toISOString());
          setSensorUpdateError("");
        }
      } catch (cause) {
        if (active) setSensorUpdateError(cause instanceof Error ? cause.message : "Could not refresh sensor status.");
      } finally {
        inFlight = false;
      }
    }, 5000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [id, view, loadSensorData]);

  function changeView(key: string) {
    if (key === "analysis") {
      setFillSessionsOffset(0);
      setFillSessionPages({});
      setFillSessionsLastPage(null);
    }
    setView(key);
    window.history.pushState(null, "", `/station/${id}?view=${key}`);
  }

  async function saveSettings() {
    setSaving(true);
    setMessage("");
    try {
      const response = await authenticatedFetch(`/api/backend/api/stations/${encodeURIComponent(id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, location: location.trim() || null }),
      });
      if (!response.ok) throw new Error(`Save failed (${response.status})`);
      setMessage("Station settings saved.");
      await refresh();
    } catch (cause) {
      setMessage(cause instanceof Error ? cause.message : "Could not save station settings.");
    } finally {
      setSaving(false);
    }
  }

  const stationName = String(pick(station, "name", "station_name") ?? (name || `Station ${id}`));
  const stationActive = isStationDisplayedActive(id, station.last_seen_at, now);
  const sensorTelemetrySamples = Array.isArray(data.telemetry_samples) ? data.telemetry_samples.map(asObject) : [];
  const latestSensorTelemetryAt = sensorTelemetrySamples.reduce<unknown>((latest, sample) => {
    const candidate = sample.received_at ?? sample.measured_at;
    if (typeof candidate !== "string") return latest;
    if (typeof latest !== "string" || Date.parse(candidate) > Date.parse(latest)) return candidate;
    return latest;
  }, undefined);
  const sensorLive = isTelemetryActive(latestSensorTelemetryAt, now);
  const range = getPeriodDateRange(period);
  const dailyRows = Array.isArray(data.daily) ? data.daily.map(asObject) : [];
  const chartGranularity = period === "Today" ? "hour" : "day";
  const chartRows =
    period === "Today"
      ? aggregateHourlyFillSessions(chartSessions)
      : buildDailyChartRows(dailyRows, range.from, range.to, chartSessions);
  const volumeKey = period === "Today" ? "volume_ml" : "recorded_volume_ml";
  const sessionKey = period === "Today" ? "session_count" : "completed_cycle_count";

  return (
    <main className="content">
      <div className="detail-breadcrumb">
        <Link href="/station">Station management</Link>
        <ChevronRight size={12} />
        <span>{stationName}</span>
      </div>
      <PageHeading
        title={stationName}
        actions={
          <div className="station-heading-actions">
            <span className={`status-pill ${stationActive ? "status-active" : "status-inactive"}`}>{stationActive ? "Active" : "Inactive"}</span>
            <button className="btn" onClick={() => void refresh()}>
              <RefreshCw size={13} /> Refresh
            </button>
          </div>
        }
      />
      <section className="station-identity" aria-label="Station information">
        <strong><span>Station ID</span>{id}</strong>
        <strong><span>Name</span>{stationName}</strong>
        <strong><span>Location</span>{String(pick(station, "location", "address") ?? location ?? "—") || "—"}</strong>
      </section>
      <div className="tabs">
        {tabs.map(([key, label]) => (
          <button key={key} className={`tab ${view === key ? "active" : ""}`} onClick={() => changeView(key)}>
            {label}
          </button>
        ))}
      </div>
      {error && (
        <div className="panel" role="alert" style={{ marginBottom: 16, color: "#a23b38" }}>
          {error}
        </div>
      )}
      {loading && <div className="panel empty-state">Loading station data…</div>}

      {!loading && view === "sensors" && (
        <section className="panel">
          <div className="panel-title-row">
            <div className="panel-title">Sensor status</div>
            <span className={`device-sync-pill ${sensorUpdateError ? "error" : sensorLive ? "" : "inactive"}`}>
              <span />
              {sensorUpdateError ? "Update delayed" : sensorLive ? "Live" : "Inactive"}
            </span>
          </div>
          {sensorUpdateError && (
            <div className="device-sync-error" role="status">
              {sensorUpdateError}
            </div>
          )}
          <SensorStatus data={data} updatedAt={sensorUpdatedAt} />
        </section>
      )}

      {!loading && view === "analysis" && (
        <section className="panel">
          <div className="panel-title-row">
            <div>
              <div className="panel-title">Water analysis</div>
              <div className="panel-caption">
                {period === "Today" ? "Hourly breakdown (Asia/Bangkok)" : `Daily breakdown · ${period}`}
              </div>
            </div>
            <PeriodSelect
              value={period}
              onChange={value => {
                setPeriod(value);
                setFillSessionsOffset(0);
                setFillSessionPages({});
                setFillSessionsLastPage(null);
              }}
            />
          </div>
          <div className="charts-grid">
            <div className="chart-panel">
              <div className="chart-panel-head">
                <div className="chart-panel-title">Water volume</div>
                <span className="chart-panel-meta">{period === "Today" ? "Hourly (mL)" : "Daily (mL)"}</span>
              </div>
              <DataChart
                rows={chartRows}
                valueKey={volumeKey}
                label={period === "Today" ? "Hourly water volume" : "Daily water volume"}
                granularity={chartGranularity}
                variant="volume"
              />
            </div>
            <div className="chart-panel">
              <div className="chart-panel-head">
                <div className="chart-panel-title">Fill sessions</div>
                <span className="chart-panel-meta">{period === "Today" ? "Hourly count" : "Daily count"}</span>
              </div>
              <DataChart
                rows={chartRows}
                valueKey={sessionKey}
                label={period === "Today" ? "Hourly fill sessions" : "Daily fill sessions"}
                granularity={chartGranularity}
                variant="sessions"
              />
            </div>
          </div>
          {Object.keys(asObject(data.usage)).length > 0 && <DataFields value={asObject(data.usage)} />}
          {Array.isArray(data.fill_sessions) && data.fill_sessions.length > 0 ? (
            <DataFields value={{ fill_sessions: data.fill_sessions }} />
          ) : (
            <div className="empty-state">No fill sessions for this period.</div>
          )}
          {Array.isArray(data.fill_sessions) && (
            <FillSessionPagination
              offset={fillSessionsOffset}
              rows={data.fill_sessions.length}
              pageSizes={fillSessionPages}
              lastPage={fillSessionsLastPage}
              onPage={page => setFillSessionsOffset((page - 1) * FILL_SESSIONS_PAGE_SIZE)}
            />
          )}
        </section>
      )}

      {!loading && view === "settings" && (
        <section className="panel">
          <div className="panel-title">Station settings</div>
          <div className="settings-form station-settings-form">
            <div className="field">
              <label htmlFor="station-name">Station name</label>
              <input id="station-name" value={name} onChange={event => setName(event.target.value)} />
            </div>
            <div className="field">
              <label htmlFor="station-location">Location</label>
              <input id="station-location" value={location} onChange={event => setLocation(event.target.value)} />
            </div>
            <button className="btn btn-primary" disabled={saving || !name.trim()} onClick={() => void saveSettings()}>
              <Save size={13} />
              {saving ? "Saving…" : "Save settings"}
            </button>
          </div>
        </section>
      )}

      {!loading && view === "alerts" && <AlertManager stationId={id} />}
      {!loading && message && (
        <div className="table-bottom" role="status">
          {message}
        </div>
      )}
    </main>
  );
}

function PeriodSelect({ value, onChange }: { value: ChartPeriod; onChange: (value: ChartPeriod) => void }) {
  return (
    <select className="select-small" aria-label="Chart period" value={value} onChange={event => onChange(event.target.value as ChartPeriod)}>
      <option value="Today">Today</option>
      <option value="Last 7 days">Last 7 days</option>
      <option value="Last 30 days">Last 30 days</option>
    </select>
  );
}

function FillSessionPagination({
  offset,
  rows,
  pageSizes,
  lastPage,
  onPage,
}: {
  offset: number;
  rows: number;
  pageSizes: Record<number, number>;
  lastPage: number | null;
  onPage: (page: number) => void;
}) {
  const currentPage = Math.floor(offset / FILL_SESSIONS_PAGE_SIZE) + 1;
  const knownPages = Object.keys(pageSizes)
    .map(Number)
    .filter(page => pageSizes[page] > 0);
  const hasNext = rows === FILL_SESSIONS_PAGE_SIZE;
  const finalPage = lastPage ?? (hasNext ? null : currentPage);
  const pages = new Set(knownPages);
  if (hasNext) pages.add(currentPage + 1);
  if (finalPage !== null) {
    for (let page = 1; page <= finalPage; page++) pages.add(page);
  }
  const sortedPages = [...pages].filter(page => page > 0 && (finalPage === null || page <= finalPage)).sort((a, b) => a - b);
  const totalLabel = finalPage === null ? `${offset + rows}+` : String((finalPage - 1) * FILL_SESSIONS_PAGE_SIZE + (pageSizes[finalPage] ?? rows));
  return (
    <nav className="history-pagination" aria-label="Fill sessions pages">
      <span>{rows ? `${offset + 1}–${offset + rows} of ${totalLabel} items` : `${totalLabel} items`}</span>
      <div className="pagination-controls">
        <button className="btn" aria-label="First page" disabled={currentPage === 1} onClick={() => onPage(1)}>
          First
        </button>
        <button className="btn" aria-label="Previous page" disabled={currentPage === 1} onClick={() => onPage(currentPage - 1)}>
          Previous
        </button>
        {sortedPages.map(page => (
          <button
            key={page}
            className={`btn page-number ${page === currentPage ? "active" : ""}`}
            aria-current={page === currentPage ? "page" : undefined}
            onClick={() => onPage(page)}
          >
            {page}
          </button>
        ))}
        <button className="btn" aria-label="Next page" disabled={!hasNext} onClick={() => onPage(currentPage + 1)}>
          Next
        </button>
        <button className="btn" aria-label="Last page" disabled={finalPage === null || currentPage === finalPage} onClick={() => onPage(finalPage ?? currentPage)}>
          Last
        </button>
      </div>
    </nav>
  );
}

function fieldLabel(key: string) {
  return (
    (
      {
        dispenser_id: "Station ID",
        station_id: "Station ID",
        operation_status: "Operation status",
        last_seen_at: "Last seen",
        refilled_at: "Refilled at",
        added_volume_ml: "Added volume (mL)",
        started_at: "Started at",
        ended_at: "Ended at",
        volume_ml: "Volume (mL)",
        volume_source: "Volume source",
        device_id: "Device ID",
        is_simulated: "Device type",
        sample_id: "Sample ID",
        measured_at: "Measured at",
        received_at: "Cloud received",
        completed_cycle_count: "Completed sessions",
        unknown_volume_cycle_count: "Unknown volume cycles",
        recorded_volume_ml: "Water recorded (mL)",
        state: "Station state",
        valve_open: "Valve",
        flow_pulse_count: "Cumulative pulse count",
        humidity_pct: "Relative humidity",
        temp_c: "Temperature",
      } as Record<string, string>
    )[key] ?? key.replaceAll("_", " ")
  );
}

function fieldValue(key: string, value: unknown) {
  if (value === null || value === undefined || value === "") return "—";
  if (key.endsWith("_at") || key.includes("timestamp")) return formatDate(value);
  if (key === "is_simulated" && typeof value === "boolean") return value ? "Simulated" : "Physical";
  if (["volume_ml", "added_volume_ml", "recorded_volume_ml"].includes(key)) return `${formatNumber(value, 2)} mL`;
  if (key === "operation_status" || key === "state") return String(value).replaceAll("_", " ");
  if (key === "valve_open" && typeof value === "boolean") return value ? "Open" : "Closed";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  return typeof value === "number" ? formatNumber(value, 2) : String(value);
}

function DataFields({ value }: { value: JsonObject }) {
  const record = asObject(value.station ?? value);
  const unusedTankFields = new Set(["tank_capacity_ml", "remaining_water_ml", "water_updated_at"]);
  const entries = Object.entries(record).filter(
    ([key, item]) => !unusedTankFields.has(key) && (item === null || ["string", "number", "boolean"].includes(typeof item)),
  );
  const arrays = Object.entries(record).filter(([, item]) => Array.isArray(item) && item.length > 0) as [string, JsonObject[]][];
  if (!entries.length && !arrays.length) {
    return (
      <div className="empty-state">
        <Gauge size={20} />
        <div>—</div>
      </div>
    );
  }
  return (
    <>
      {entries.length > 0 && (
        <div className="device-info-grid" style={{ marginTop: 18 }}>
          {entries.map(([key, item]) => (
            <div key={key}>
              <span>{fieldLabel(key)}</span>
              <strong>{fieldValue(key, item)}</strong>
            </div>
          ))}
        </div>
      )}
      {arrays.map(([key, rows]) => (
        <section className="panel" key={key} style={{ marginTop: 18 }}>
          <div className="panel-title">{fieldLabel(key)}</div>
          {rows.length > 0 ? (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    {Object.keys(asObject(rows[0])).map(column => (
                      <th key={column}>{fieldLabel(column)}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.slice(0, 20).map((row, index) => (
                    <tr key={String(row.fill_id ?? row.refill_id ?? index)}>
                      {Object.keys(asObject(rows[0])).map(column => (
                        <td key={column}>{fieldValue(column, row[column])}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="empty-state">—</div>
          )}
        </section>
      ))}
    </>
  );
}

function SensorStatus({ data, updatedAt }: { data: JsonObject; updatedAt: string }) {
  const [historyPage, setHistoryPage] = useState(1);
  const sensors = Array.isArray(data.sensors) ? data.sensors.map(asObject) : [];
  const sensorKey = (sensor: JsonObject, index: number) => String(sensor.channel_key ?? sensor.name ?? `sensor-${index}`);
  const uniqueSensors = sensors.filter((sensor, index) => {
    const key = sensorKey(sensor, index);
    return sensors.findIndex((candidate, candidateIndex) => sensorKey(candidate, candidateIndex) === key) === index;
  });
  const devices = Array.isArray(data.devices) ? data.devices.map(asObject) : [];
  const stationReadings = asObject(data.station_readings);
  const telemetrySamples = Array.isArray(data.telemetry_samples) ? data.telemetry_samples.map(asObject).slice(0, 100) : [];
  const latestTelemetryAt = telemetrySamples.reduce<unknown>((latest, sample) => {
    const candidate = sample.received_at ?? sample.measured_at;
    if (typeof candidate !== "string") return latest;
    if (typeof latest !== "string" || Date.parse(candidate) > Date.parse(latest)) return candidate;
    return latest;
  }, undefined);
  const connected = isTelemetryActive(latestTelemetryAt);
  let latestSessionEvent: "PRESENCE" | "SUMMARY" | "DISCONNECT_RESET" | null = null;
  let previousPacketAt: number | null = null;
  for (const sample of [...telemetrySamples].reverse()) {
    const packetAtValue = sample.received_at ?? sample.measured_at;
    const packetAt = typeof packetAtValue === "string" ? Date.parse(packetAtValue) : Number.NaN;
    if (Number.isFinite(packetAt) && previousPacketAt !== null && packetAt - previousPacketAt > 30_000) {
      latestSessionEvent = "DISCONNECT_RESET";
    }
    const type = String(asObject(asObject(sample.raw_payload).event).type ?? "").toUpperCase();
    if (type === "PRESENCE" || type === "SUMMARY") latestSessionEvent = type;
    if (Number.isFinite(packetAt)) previousPacketAt = packetAt;
  }
  const historyPageSize = 10;
  const historyPageCount = Math.max(1, Math.ceil(telemetrySamples.length / historyPageSize));
  const visibleTelemetrySamples = telemetrySamples.slice((historyPage - 1) * historyPageSize, historyPage * historyPageSize);
  useEffect(() => {
    setHistoryPage(current => Math.min(current, historyPageCount));
  }, [historyPageCount]);
  const latestTelemetryReading = (key: string) => {
    for (const item of telemetrySamples) {
      const value = asObject(asObject(item.raw_payload).readings)[key];
      if (value !== null && value !== undefined && value !== "") return value;
    }
    return undefined;
  };
  const latestValve = latestTelemetryReading("valve_open");
  const reportedValve = parseValveState(latestValve) ?? parseValveState(stationReadings.valve_open);
  const sessionOverride = latestSessionEvent !== null;
  const valve = connected
    ? sessionOverride ? latestSessionEvent === "PRESENCE" : reportedValve
    : false;
  const rawState = !connected
    ? "DISCONNECTED"
    : sessionOverride
      ? latestSessionEvent === "PRESENCE" ? "DISPENSING" : "STANDBY"
      : latestTelemetryReading("state") ?? stationReadings.state ?? (valve === true ? "DISPENSING" : undefined);
  const dispenseStatus = rawState === null || rawState === undefined || rawState === "" ? "—" : String(rawState).replaceAll("_", " ");
  const valveStatus = !connected ? "Disconnected" : valve === null || valve === undefined ? "—" : valve ? "Open" : "Closed";
  return (
    <>
      <section className="sensor-status-overview">
        <article className={`sensor-overview-card dispense-status-card ${!connected ? "disconnected" : valve === true ? "dispensing" : ""}`}>
          <span>Station state</span>
          <strong>{dispenseStatus}</strong>
          {valve === true && (
            <div className="water-flow-indicator" role="status">
              <span className="water-flow-track">
                <i />
                <i />
                <i />
              </span>
              <span>Water flowing</span>
            </div>
          )}
        </article>
        <article className={`sensor-overview-card valve-status-card ${!connected ? "disconnected" : valve === true ? "valve-open" : valve === false ? "valve-closed" : ""}`}>
          <span>Valve</span>
          <strong>{valveStatus}</strong>
          <span className="valve-indicator" aria-hidden="true" />
        </article>
      </section>
      {uniqueSensors.length > 0 ? (
        <div className="sensor-status-list">
          {uniqueSensors.map((sensor, index) => {
            const channel = String(sensor.channel_key ?? "");
            const device = devices.find(item => String(item.device_id) === String(sensor.device_id));
            const readingKeys = sensorReadingKeys(channel, String(sensor.name ?? ""));
            const deviceReadings = asObject(device?.readings);
            const deviceReadingKey = Object.keys(deviceReadings).find(key => readingKeys.includes(normalizeReadingKey(key)));
            const deviceLatest = asObject(deviceReadingKey ? deviceReadings[deviceReadingKey] : undefined);
            const historySample = telemetrySamples.find(item => {
              if (String(item.device_id ?? "") !== String(sensor.device_id ?? "")) return false;
              const readings = asObject(asObject(item.raw_payload).readings);
              return Object.keys(readings).some(key => readingKeys.includes(normalizeReadingKey(key)));
            });
            const historyReadings = asObject(asObject(historySample?.raw_payload).readings);
            const historyKey = Object.keys(historyReadings).find(key => readingKeys.includes(normalizeReadingKey(key)));
            const reading = deviceLatest.value ?? (historyKey ? historyReadings[historyKey] : undefined);
            const latestSampleId = deviceLatest.sample_id ?? historySample?.sample_id ?? device?.latest_sample_id;
            const latestReceivedAt = deviceLatest.received_at ?? historySample?.received_at ?? device?.latest_received_at;
            const rawStatus = sensor.status;
            const originalStatus = rawStatus === null || rawStatus === undefined || rawStatus === "" ? "—" : String(rawStatus);
            const normalized = originalStatus.toLowerCase();
            const hasRecentTelemetryValue = historyKey !== undefined && historyReadings[historyKey] !== null && historyReadings[historyKey] !== undefined && historyReadings[historyKey] !== "";
            const detected = normalized === "unknown" && hasRecentTelemetryValue;
            const status = detected ? "Detected" : originalStatus;
            const statusClass = detected || normalized === "online" || normalized === "active" ? "status-online" : normalized === "offline" || normalized === "error" ? "status-offline" : "";
            const seen = sensor.last_seen_at ?? latestReceivedAt;
            const suffix = channel === "temp_c" ? " °C" : channel === "humidity_pct" ? " %" : channel === "flow_pulse_count" ? " pulses" : "";
            const sensorType = sensorTypeLabel(channel, String(sensor.name ?? ""));
            return (
              <article className="device-row sensor-status-row" key={`${sensor.device_id}-${channel}-${index}`}>
                <span className="device-row-icon">
                  <Activity size={15} />
                </span>
                <div className="device-row-main">
                  <strong>{String(sensor.name ?? "—")}</strong>
                  {sensorType && <span className={`sensor-type-label ${sensorType.tone}`}>{sensorType.label}</span>}
                </div>
                <div className="device-row-meta">
                  <span>Status</span>
                  <strong>
                    <span className={`status-pill ${statusClass}`}>{status}</span>
                  </strong>
                </div>
                <div className="device-row-meta">
                  <span>Latest reading</span>
                  <strong>{reading === null || reading === undefined ? "—" : `${formatTelemetryValue(reading)}${suffix}`}</strong>
                </div>
                <div className="device-row-meta">
                  <span>Latest sample</span>
                  <strong>{String(latestSampleId ?? "—")}</strong>
                </div>
                <div className="device-row-meta">
                  <span>Last seen</span>
                  <strong>{seen ? formatDateWithSeconds(seen) : "—"}</strong>
                </div>
              </article>
            );
          })}
        </div>
      ) : (
        <div className="empty-state">
          <Activity size={18} />
          <div>—</div>
        </div>
      )}
      <section className="panel telemetry-history-panel">
        <div className="panel-title-row">
          <div>
            <div className="panel-title">Sensor history</div>
            <div className="panel-caption">Latest {telemetrySamples.length} telemetry records · 10 per page</div>
          </div>
        </div>
        {telemetrySamples.length ? (
          <div className="table-wrap">
            <table className="telemetry-history-table">
              <thead>
                <tr><th>Time</th><th>Device</th><th>Event</th><th>Readings</th></tr>
              </thead>
              <tbody>
                {visibleTelemetrySamples.map((item, index) => {
                  const payload = asObject(item.raw_payload);
                  const itemReadings = asObject(payload.readings);
                  const event = asObject(payload.event);
                  const readingEntries = Object.entries(itemReadings).filter(([key]) => !["mass", "massg", "massraw"].includes(normalizeReadingKey(key)));
                  const eventLabel = [event.type, event.stop_reason].filter(value => typeof value === "string").join(" · ");
                  return (
                    <tr key={String(item.sample_id ?? index)}>
                      <td>{formatDateWithSeconds(item.measured_at ?? item.received_at)}</td>
                      <td>{String(item.device_id ?? "—")}</td>
                      <td>{eventLabel || "—"}</td>
                      <td>
                        {readingEntries.length ? (
                          <div className="telemetry-reading-list">
                            {readingEntries.map(([key, value]) => (
                              <span key={key}><strong>{key.replaceAll("_", " ")}</strong>{formatTelemetryValue(value)}</span>
                            ))}
                          </div>
                        ) : "—"}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="empty-state">No telemetry records are available for this station.</div>
        )}
        {telemetrySamples.length > historyPageSize && (
          <nav className="history-pagination" aria-label="Sensor history pages">
            <span>{(historyPage - 1) * historyPageSize + 1}–{Math.min(historyPage * historyPageSize, telemetrySamples.length)} of {telemetrySamples.length} records</span>
            <div className="pagination-controls">
              <button className="btn" disabled={historyPage === 1} onClick={() => setHistoryPage(1)}>First</button>
              <button className="btn" disabled={historyPage === 1} onClick={() => setHistoryPage(current => Math.max(1, current - 1))}>Previous</button>
              <span className="alert-page-label">Page {historyPage} of {historyPageCount}</span>
              <button className="btn" disabled={historyPage === historyPageCount} onClick={() => setHistoryPage(current => Math.min(historyPageCount, current + 1))}>Next</button>
              <button className="btn" disabled={historyPage === historyPageCount} onClick={() => setHistoryPage(historyPageCount)}>Last</button>
            </div>
          </nav>
        )}
      </section>
      <div className="device-list-updated">{updatedAt ? formatDateWithSeconds(updatedAt) : "—"}</div>
    </>
  );
}

function normalizeReadingKey(value: string) {
  return value.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function sensorReadingKeys(channel: string, name: string) {
  const channelKey = normalizeReadingKey(channel);
  const nameKey = normalizeReadingKey(name);
  const aliases: Record<string, string[]> = {
    flowpulsecount: ["flow_pulse_count", "cumulative_pulse_count", "pulse_count"],
    cumulativepulsecount: ["flow_pulse_count", "cumulative_pulse_count", "pulse_count"],
    humiditypct: ["humidity_pct", "relative_humidity", "humidity"],
    relativehumidity: ["humidity_pct", "relative_humidity", "humidity"],
    tempc: ["temp_c", "temperature", "temperature_c"],
    temperature: ["temp_c", "temperature", "temperature_c"],
  };
  const candidates = [channelKey, nameKey, ...(aliases[channelKey] ?? []), ...(aliases[nameKey] ?? [])];
  return [...new Set(candidates.map(normalizeReadingKey).filter(Boolean))];
}

function sensorTypeLabel(channel: string, name: string) {
  const keys = sensorReadingKeys(channel, name);
  if (keys.some(key => ["tempc", "temperature", "temperaturec", "humiditypct", "relativehumidity", "humidity"].includes(key))) {
    return { label: "Health check", tone: "health" };
  }
  if (keys.some(key => ["flowpulsecount", "cumulativepulsecount", "pulsecount"].includes(key))) {
    return { label: "Flow sensor", tone: "flow" };
  }
  return null;
}

function formatTelemetryValue(value: unknown) {
  if (value === null || value === undefined) return "—";
  if (typeof value === "object") return JSON.stringify(value);
  if (typeof value === "number") return formatNumber(value, 2);
  if (typeof value === "boolean") return value ? "Yes" : "No";
  return String(value);
}

function parseValveState(value: unknown): boolean | undefined {
  if (typeof value === "boolean") return value;
  if (value === 1 || value === 0) return value === 1;
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (["true", "1", "open", "opened"].includes(normalized)) return true;
    if (["false", "0", "closed"].includes(normalized)) return false;
  }
  return undefined;
}
