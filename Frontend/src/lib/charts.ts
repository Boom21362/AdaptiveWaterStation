import { authenticatedFetch } from "@/lib/auth";
import { asNumber, asObject, type JsonObject } from "@/lib/data";

export const CHART_TIMEZONE = "Asia/Bangkok";
export type ChartPeriod = "Today" | "Last 7 days" | "Last 30 days";

const dateFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: CHART_TIMEZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

const hourFormatter = new Intl.DateTimeFormat("en-GB", {
  timeZone: CHART_TIMEZONE,
  hour: "2-digit",
  hourCycle: "h23",
});

export function getBangkokDateString(date: Date = new Date()): string {
  return dateFormatter.format(date);
}

export function getBangkokHour(date: Date = new Date()): number {
  const hour = Number(hourFormatter.format(date));
  return Number.isFinite(hour) ? hour % 24 : 0;
}

export function getPeriodDateRange(period: ChartPeriod, now: Date = new Date()): { from: string; to: string } {
  const today = getBangkokDateString(now);
  const todayStartMs = Date.parse(`${today}T00:00:00+07:00`);
  const daysBack = period === "Last 30 days" ? 29 : period === "Last 7 days" ? 6 : 0;
  const from = getBangkokDateString(new Date(todayStartMs - daysBack * 86_400_000));
  return { from, to: today };
}

export function aggregateHourlyFillSessions(sessions: JsonObject[], now: Date = new Date()): JsonObject[] {
  const today = getBangkokDateString(now);
  const currentHour = getBangkokHour(now);
  const buckets = Array.from({ length: currentHour + 1 }, (_, hour) => ({
    hour,
    volume_ml: 0,
    session_count: 0,
  }));

  for (const session of sessions) {
    const timestamp = session.ended_at ?? session.started_at;
    if (typeof timestamp !== "string" || !timestamp) continue;
    const date = new Date(timestamp);
    if (!Number.isFinite(date.getTime())) continue;
    if (getBangkokDateString(date) !== today) continue;
    const hour = getBangkokHour(date);
    if (hour < 0 || hour > currentHour) continue;

    buckets[hour].session_count += 1;
    const volume = asNumber(session.volume_ml);
    if (volume !== null) {
      buckets[hour].volume_ml += volume;
    }
  }

  return buckets.map(({ hour, volume_ml, session_count }) => ({
    hour: `${String(hour).padStart(2, "0")}:00`,
    volume_ml,
    session_count,
  }));
}

export function summarizeFillSessions(sessions: JsonObject[]) {
  const completedSessions = sessions.filter(session => typeof session.ended_at === "string" && session.ended_at.length > 0);
  let recordedVolumeMl = 0;
  let unknownVolumeSessionCount = 0;
  for (const session of completedSessions) {
    const volume = asNumber(session.volume_ml);
    if (volume === null) unknownVolumeSessionCount += 1;
    else recordedVolumeMl += volume;
  }
  return {
    completedSessions,
    completedSessionCount: completedSessions.length,
    unknownVolumeSessionCount,
    recordedVolumeMl,
  };
}

export function buildDailyChartRows(
  dailyRows: JsonObject[],
  from: string,
  to: string,
  fallbackSessions: JsonObject[] = [],
): JsonObject[] {
  const startMs = Date.parse(`${from}T00:00:00+07:00`);
  const endMs = Date.parse(`${to}T00:00:00+07:00`);
  const byDay = new Map<string, { day: string; recorded_volume_ml: number; completed_cycle_count: number }>();

  if (Number.isFinite(startMs) && Number.isFinite(endMs) && startMs <= endMs) {
    for (let ms = startMs; ms <= endMs; ms += 86_400_000) {
      const day = getBangkokDateString(new Date(ms));
      byDay.set(day, { day, recorded_volume_ml: 0, completed_cycle_count: 0 });
    }
  }

  if (dailyRows.length > 0) {
    for (const row of dailyRows) {
      const day = String(row.day ?? row.date ?? "");
      if (!day) continue;
      const existing = byDay.get(day) ?? { day, recorded_volume_ml: 0, completed_cycle_count: 0 };
      const volume = asNumber(row.recorded_volume_ml ?? row.volume_ml ?? row.usage_ml ?? row.water_usage_ml);
      const count = asNumber(row.completed_cycle_count ?? row.session_count ?? row.count);
      if (volume !== null) existing.recorded_volume_ml = volume;
      if (count !== null) existing.completed_cycle_count = count;
      byDay.set(day, existing);
    }
  } else if (fallbackSessions.length > 0) {
    for (const session of fallbackSessions) {
      const timestamp = session.ended_at ?? session.started_at;
      if (typeof timestamp !== "string" || !timestamp) continue;
      const date = new Date(timestamp);
      if (!Number.isFinite(date.getTime())) continue;
      const day = getBangkokDateString(date);
      const entry = byDay.get(day);
      if (!entry) continue;
      entry.completed_cycle_count += 1;
      const volume = asNumber(session.volume_ml);
      if (volume !== null) entry.recorded_volume_ml += volume;
    }
  }

  return [...byDay.values()].sort((a, b) => a.day.localeCompare(b.day));
}

export async function fetchStationFillSessions(
  stationId: string,
  from: string,
  to: string,
  options?: { ignoreErrors?: boolean },
): Promise<JsonObject[]> {
  const encodedId = encodeURIComponent(stationId);
  const pageSize = 100;
  const maxOffset = 10_000;
  const allSessions: JsonObject[] = [];

  for (let offset = 0; offset <= maxOffset; offset += pageSize) {
    const response = await authenticatedFetch(
      `/api/backend/api/stations/${encodedId}/fill-sessions?limit=${pageSize}&offset=${offset}&from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`,
      { cache: "no-store" },
    );
    if (!response.ok) {
      if (options?.ignoreErrors) return allSessions;
      throw new Error(`Fill sessions API returned ${response.status}`);
    }
    const payload = asObject(await response.json());
    const pageRows = Array.isArray(payload.fill_sessions) ? payload.fill_sessions.map(asObject) : [];
    allSessions.push(...pageRows);
    if (pageRows.length < pageSize) break;
  }

  return allSessions;
}
