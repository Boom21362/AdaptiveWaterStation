"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { Activity, ChevronRight, CircleAlert, Droplet, MapPin, RotateCcw } from "lucide-react";
import { AppShell, PageHeading } from "@/components/AppShell";
import { asObject, formatNumber, isStationDisplayedActive, pick, type JsonObject } from "@/lib/data";
import {
  aggregateHourlyFillSessions,
  buildDailyChartRows,
  fetchStationFillSessions,
  getPeriodDateRange,
  type ChartPeriod,
} from "@/lib/charts";
import { DataChart } from "@/components/DataChart";
import { authenticatedFetch } from "@/lib/auth";

type StationResult = { stations?: JsonObject[] };

export default function DashboardPage() {
  const [period, setPeriod] = useState<ChartPeriod>("Today");
  const [stations, setStations] = useState<JsonObject[]>([]);
  const [dashboard, setDashboard] = useState<JsonObject>({});
  const [chartSessions, setChartSessions] = useState<JsonObject[]>([]);
  const [activeAlertCount, setActiveAlertCount] = useState<number | null>(null);
  const [now, setNow] = useState(0);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    try {
      const range = getPeriodDateRange(period);
      const [stationResponse, dashboardResponse] = await Promise.all([
        authenticatedFetch("/api/backend/api/stations?limit=100"),
        authenticatedFetch(`/api/backend/api/dashboard?from=${encodeURIComponent(range.from)}&to=${encodeURIComponent(range.to)}`),
      ]);
      if (!stationResponse.ok) throw new Error(`Stations API returned ${stationResponse.status}`);
      if (!dashboardResponse.ok) throw new Error(`Dashboard API returned ${dashboardResponse.status}`);
      const stationData = (await stationResponse.json()) as StationResult;
      const dashboardData = asObject(await dashboardResponse.json());
      setDashboard(dashboardData);
      const stationRows = Array.isArray(stationData.stations) ? stationData.stations.map(asObject) : [];
      setStations(stationRows);

      const alertSamplesByStation = await Promise.all(stationRows.map(async station => {
        const id = String(pick(station, "id", "station_id", "dispenser_id") ?? "");
        if (!id) return null;
        try {
          const response = await authenticatedFetch(`/api/backend/api/telemetry?station_id=${encodeURIComponent(id)}&limit=100`);
          if (!response.ok) return null;
          const payload = asObject(await response.json());
          return { id, samples: Array.isArray(payload.samples) ? payload.samples.map(asObject) : [] };
        } catch {
          return null;
        }
      }));
      if (alertSamplesByStation.some(result => result === null)) {
        setActiveAlertCount(null);
      } else {
        const latestFaultByKey = new Map<string, string>();
        for (const result of alertSamplesByStation) {
          if (!result) continue;
          for (const sample of result.samples) {
            const event = asObject(asObject(sample.raw_payload).event);
            const type = String(event.type ?? "").toUpperCase();
            if (type !== "FAULT" && type !== "FAULT_CLEARED") continue;
            const key = `${result.id}:${String(sample.device_id ?? "unknown")}:${String(event.fault_code ?? "UNKNOWN_FAULT")}`;
            if (!latestFaultByKey.has(key)) latestFaultByKey.set(key, type);
          }
        }
        setActiveAlertCount([...latestFaultByKey.values()].filter(type => type === "FAULT").length);
      }

      const shouldFetchSessions = period === "Today" || !Array.isArray(dashboardData.daily);
      if (shouldFetchSessions) {
        const sessionPages = await Promise.all(
          stationRows.map(async station => {
            const id = String(pick(station, "id", "station_id", "dispenser_id") ?? "");
            if (!id) return [];
            return fetchStationFillSessions(id, range.from, range.to, { ignoreErrors: true });
          }),
        );
        setChartSessions(sessionPages.flat());
      } else {
        setChartSessions([]);
      }

      setError("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load API data.");
    } finally {
      setLoading(false);
    }
  }, [period]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    let mounted = true;
    let inFlight = false;
    setNow(Date.now());
    const timer = window.setInterval(async () => {
      setNow(Date.now());
      if (inFlight) return;
      inFlight = true;
      try {
        const response = await authenticatedFetch("/api/backend/api/stations?limit=100");
        if (!response.ok) return;
        const payload = asObject(await response.json());
        if (mounted) setStations(Array.isArray(payload.stations) ? payload.stations.map(asObject) : []);
      } catch {
        // Keep the last station list if a background status refresh fails.
      } finally {
        inFlight = false;
      }
    }, 10_000);
    return () => { mounted = false; window.clearInterval(timer); };
  }, []);

  const usage = asObject(dashboard.usage);
  const daily = Array.isArray(dashboard.daily) ? dashboard.daily.map(asObject) : [];
  const range = getPeriodDateRange(period);
  const chartGranularity = period === "Today" ? "hour" : "day";
  const chartRows =
    period === "Today"
      ? aggregateHourlyFillSessions(chartSessions)
      : buildDailyChartRows(daily, range.from, range.to, chartSessions);
  const volumeKey = period === "Today" ? "volume_ml" : "recorded_volume_ml";
  const sessionKey = period === "Today" ? "session_count" : "completed_cycle_count";

  const metrics = [
    { label: "Stations", value: loading ? "…" : String(stations.length), icon: MapPin },
    { label: "Water recorded", value: usage.recorded_volume_ml === undefined ? "—" : `${formatNumber(usage.recorded_volume_ml, 2)} mL`, icon: Droplet },
    { label: "Total bottles saved", value: usage.completed_cycle_count === undefined ? "—" : formatNumber(usage.completed_cycle_count), icon: Activity },
    { label: "Active alerts", value: activeAlertCount === null ? (loading ? "…" : "—") : formatNumber(activeAlertCount), icon: CircleAlert },
  ];

  return (
    <AppShell title="Dashboard">
      <main className="content">
        <PageHeading
          title="System overview"
          actions={
            <button
              className="btn"
              onClick={() => {
                setLoading(true);
                void refresh();
              }}
            >
              <RotateCcw size={12} /> Refresh
            </button>
          }
        />
        {error && (
          <div className="panel" role="status" style={{ marginBottom: 16, color: "#a23b38" }}>
            API request failed: {error}
          </div>
        )}
        <div className="metrics-grid">
          {metrics.map(({ label, value, icon: Icon }) => (
            <div className="metric-card" key={label}>
              <div className="metric-top">
                <span>{label}</span>
                <span className="metric-icon">
                  <Icon size={13} />
                </span>
              </div>
              <div className="metric-value">{value}</div>
            </div>
          ))}
        </div>
        <section className="panel" style={{ marginBottom: 13 }}>
          <div className="panel-title-row">
            <div>
              <div className="panel-title">Water usage &amp; fill sessions</div>
              <div className="panel-caption">
                {period === "Today" ? "Hourly breakdown (Asia/Bangkok)" : `Daily breakdown · ${period}`}
              </div>
            </div>
            <select
              className="select-small"
              aria-label="Dashboard chart period"
              value={period}
              onChange={event => {
                setLoading(true);
                setPeriod(event.target.value as ChartPeriod);
              }}
            >
              <option value="Today">Today</option>
              <option value="Last 7 days">Last 7 days</option>
              <option value="Last 30 days">Last 30 days</option>
            </select>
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
        </section>
        <section className="panel dashboard-stations" style={{ marginTop: 20 }}>
          <div className="panel-title-row">
            <div>
              <div className="panel-title">Stations</div>
            </div>
            <Link className="view-link" href="/station">
              Manage stations <ChevronRight size={12} />
            </Link>
          </div>
          {stations.length ? (
            <div className="table-wrap">
              <div className="dashboard-station-list">
                {stations.map((station, index) => {
                  const id = String(pick(station, "id", "station_id", "dispenser_id") ?? "");
                  const name = String(pick(station, "name", "station_name") ?? (id || "Unnamed station"));
                  const location = String(pick(station, "location", "address") ?? "Location not provided");
                  const active = isStationDisplayedActive(id, station.last_seen_at, now);
                  return (
                    <article className="dashboard-station-card" key={id || index}>
                      <span className="dashboard-station-icon"><Droplet size={19} /></span>
                      <div className="dashboard-station-main">
                        <div className="dashboard-station-title"><strong>{name}</strong><span className={`status-pill ${active ? "status-active" : "status-inactive"}`}>{active ? "Active" : "Inactive"}</span></div>
                        <div className="dashboard-station-location"><MapPin size={13} />{location}</div>
                        <small>Station ID · {id || "Not provided"}</small>
                      </div>
                      {id && <Link className="view-link" href={`/station/${encodeURIComponent(id)}`}>View <ChevronRight size={14} /></Link>}
                    </article>
                  );
                })}
              </div>
            </div>
          ) : (
            <div className="empty-state">
              <Activity size={20} />
              <div>{loading ? "Loading stations…" : "The API returned no stations."}</div>
            </div>
          )}
        </section>
      </main>
    </AppShell>
  );
}
