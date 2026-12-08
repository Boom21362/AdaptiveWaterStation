"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { ChevronRight, Droplet, MapPin, Search } from "lucide-react";
import { AppShell, PageHeading } from "@/components/AppShell";
import {
  asObject,
  formatDate,
  isStationDisplayedActive,
  type JsonObject,
} from "@/lib/data";
import { authenticatedFetch } from "@/lib/auth";

export default function StationManagementPage() {
  const [stations, setStations] = useState<JsonObject[]>([]);
  const [query, setQuery] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [now, setNow] = useState(0);
  useEffect(() => {
    let mounted = true;
    let inFlight = false;
    const loadStations = async () => {
      if (inFlight) return;
      inFlight = true;
      try {
        const response = await authenticatedFetch("/api/backend/api/stations?limit=100");
        if (!response.ok) throw new Error(`Stations API returned ${response.status}`);
        const data = await response.json();
        if (mounted) {
          setStations(Array.isArray(data.stations) ? data.stations.map(asObject) : []);
          setError("");
        }
      } catch (cause) {
        if (mounted) setError(cause instanceof Error ? cause.message : "Could not load stations.");
      } finally {
        if (mounted) setLoading(false);
        inFlight = false;
      }
    };
    setNow(Date.now());
    void loadStations();
    const timer = window.setInterval(() => {
      setNow(Date.now());
      void loadStations();
    }, 10_000);
    return () => { mounted = false; window.clearInterval(timer); };
  }, []);
  const filtered = useMemo(
    () =>
      stations.filter((station) => {
        const searchable = [station.name, station.station_name, station.location, station.operation_status, station.station_id, station.dispenser_id]
          .filter((value) => value !== null && value !== undefined)
          .join(" ")
          .toLowerCase();
        return searchable.includes(query.toLowerCase());
      }),
    [stations, query],
  );
  return (
    <AppShell title="Station management">
      <main className="content">
        <PageHeading
          title="Station management"
        />
        <div className="station-toolbar">
          <label className="search-wrap">
            <Search size={14} />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search station data..."
              aria-label="Search stations"
            />
          </label>
          <span className="filter-chip">{stations.length} stations</span>
        </div>
        {error && (
          <div className="panel" role="alert">
            Could not load stations: {error}
          </div>
        )}
        <div className="station-list">
          {filtered.map((station, index) => {
            const id = String(
              station.id ?? station.station_id ?? station.dispenser_id ?? "",
            );
            const name = String(
              station.name ?? station.station_name ?? (id || "Unnamed station"),
            );
            const location = String(station.location ?? station.address ?? "Location not provided");
            const seen = station.last_seen_at;
            const active = isStationDisplayedActive(id, seen, now);
            return (
              <article className="panel station-card" key={id || index}>
                <div className="station-card-head">
                  <div>
                    <div className="station-card-icon">
                      <Droplet size={17} />
                    </div>
                    <div className="station-name-line">
                      <h3>{name}</h3>
                      <span className={`status-pill ${active ? "status-active" : "status-inactive"}`}>{active ? "Active" : "Inactive"}</span>
                    </div>
                    <div className="location">
                      <MapPin size={11} />
                      {location}
                    </div>
                  </div>
                </div>
                <div className="station-card-footer">
                  <span className="station-last-seen">
                    {id
                      ? `Station ID · ${id}`
                      : "Station ID not provided by API"}
                    {seen ? ` · Seen ${formatDate(seen)}` : ""}
                  </span>
                  {id && (
                    <Link
                      className="view-link"
                      href={`/station/${encodeURIComponent(id)}`}
                    >
                      View details <ChevronRight size={13} />
                    </Link>
                  )}
                </div>
              </article>
            );
          })}
        </div>
        {!loading && !error && !filtered.length && (
          <div className="panel empty-state">
            No stations were returned by the API.
          </div>
        )}
        {loading && <div className="panel empty-state">Loading stations…</div>}
      </main>
    </AppShell>
  );
}
