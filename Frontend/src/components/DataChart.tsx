"use client";

import { useState, type CSSProperties } from "react";
import { formatNumber, type JsonObject } from "@/lib/data";

const NUMBER_KEYS = [
  "recorded_volume_ml",
  "volume_ml",
  "usage_ml",
  "water_usage_ml",
  "volume",
  "usage",
  "session_count",
  "completed_cycle_count",
  "sessions",
  "value",
  "count",
];
const DATE_KEYS = ["hour", "date", "day", "measured_at", "ended_at", "timestamp", "period", "label"];

export function DataChart({
  rows = [],
  label = "Water usage",
  granularity = "day",
  valueKey,
  variant = "volume",
}: {
  rows?: JsonObject[];
  label?: string;
  granularity?: "hour" | "day";
  valueKey?: string;
  variant?: "volume" | "sessions";
}) {
  const [activePoint, setActivePoint] = useState<number | null>(null);
  const candidateKeys = valueKey ? [valueKey, ...NUMBER_KEYS.filter(key => key !== valueKey)] : NUMBER_KEYS;

  const points = rows
    .flatMap((row, index) => {
      const key = candidateKeys.find(
        candidate =>
          row[candidate] !== null &&
          row[candidate] !== undefined &&
          row[candidate] !== "" &&
          Number.isFinite(Number(row[candidate])),
      );
      if (!key) return [];
      const value = Number(row[key]);
      const dateKey = DATE_KEYS.find(candidate => row[candidate] !== null && row[candidate] !== undefined);
      const dateValue = dateKey ? String(row[dateKey]) : null;
      return [{ value, key, dateValue, sourceIndex: index, label: dateValue ?? String(index + 1) }];
    })
    .sort((a, b) => {
      if (a.dateValue === null && b.dateValue === null) return a.sourceIndex - b.sourceIndex;
      if (a.dateValue === null) return -1;
      if (b.dateValue === null) return 1;
      const aTime = Date.parse(a.dateValue);
      const bTime = Date.parse(b.dateValue);
      if (Number.isFinite(aTime) && Number.isFinite(bTime) && aTime !== bTime) return aTime - bTime;
      return a.dateValue.localeCompare(b.dateValue) || a.sourceIndex - b.sourceIndex;
    });

  const width = 600, height = 210, left = 48, right = 14, top = 14, bottom = 30;
  const plotWidth = width - left - right;
  const plotHeight = height - top - bottom;
  const values = points.map(point => point.value);
  const min = values.length ? Math.min(0, ...values) : 0;
  const max = values.length ? Math.max(0, ...values) : 0;
  const range = max - min;
  const slotWidth = plotWidth / Math.max(1, points.length);

  const coordinates = points.map((point, index) => ({
    x:
      granularity === "hour"
        ? left + slotWidth * (index + 0.5)
        : points.length === 1
          ? left + plotWidth / 2
          : left + (index * plotWidth) / (points.length - 1),
    y:
      range === 0
        ? height - bottom
        : height - bottom - ((point.value - min) / range) * plotHeight,
    label: point.label,
    value: point.value,
    key: point.key,
  }));

  const line = coordinates.map((point, index) => `${index === 0 ? "M" : "L"} ${point.x} ${point.y}`).join(" ");
  const selected = activePoint === null ? null : coordinates[activePoint] ?? null;
  const selectedPosition = selected ? selected.x / width : 0;
  const tooltipStyle: CSSProperties | undefined = selected
    ? {
        left: `${Math.max(4, Math.min(96, selectedPosition * 100))}%`,
        top: `${Math.max(52, (selected.y / height) * 160)}px`,
        transform:
          selectedPosition > 0.78
            ? "translate(-100%,-100%) translateY(-8px)"
            : selectedPosition < 0.22
              ? "translate(0,-100%) translateY(-8px)"
              : undefined,
      }
    : undefined;

  const barWidth = Math.max(6, Math.min(26, slotWidth * 0.6));
  const yTicks = [0, 0.5, 1].map(fraction => ({
    y: height - bottom - fraction * plotHeight,
    value: min + fraction * (range || 0),
  }));

  const labelStep = Math.max(1, Math.ceil(coordinates.length / 8));
  const visibleLabels = coordinates.filter((_, index) => {
    if (coordinates.length <= 1) return index === 0;
    if (granularity === "hour") {
      return index % labelStep === 0;
    }
    const dayStep = Math.max(1, Math.ceil((coordinates.length - 1) / 5));
    return index === 0 || index === coordinates.length - 1 || (index % dayStep === 0 && coordinates.length - 1 - index >= Math.ceil(dayStep / 2));
  });

  return (
    <div
      className={`data-chart ${granularity === "hour" ? "hour-chart" : "day-chart"} ${variant === "sessions" ? "sessions-chart" : "volume-chart"}`}
      role="group"
      aria-label={`${label}${coordinates.length ? " chart" : " chart with no data"}`}
      onMouseLeave={() => setActivePoint(null)}
    >
      <svg className="chart data-chart-svg" viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="xMidYMid meet">
        {yTicks.map((tick, index) => (
          <g key={index}>
            <line className="chart-gridline" x1={left} x2={width - right} y1={tick.y} y2={tick.y} />
            {coordinates.length > 0 && (range > 0 || index === 0) && (
              <text className="chart-label" x={left - 6} y={tick.y + 3} textAnchor="end">
                {formatAxisNumber(tick.value)}
              </text>
            )}
          </g>
        ))}
        <line className="chart-gridline" x1={left} x2={left} y1={top} y2={height - bottom} />

        {coordinates.length > 0 && (
          <>
            {granularity === "hour" ? (
              coordinates.map((point, index) => {
                const barHeight = Math.max(0, height - bottom - point.y);
                return (
                  <g key={`${point.label}-${index}`}>
                    <rect
                      className={`chart-bar ${activePoint === index ? "active" : ""}`}
                      x={point.x - barWidth / 2}
                      y={point.y}
                      width={barWidth}
                      height={barHeight}
                      rx="3"
                    />
                    <rect
                      className="chart-bar-hit"
                      x={point.x - slotWidth / 2}
                      y={top}
                      width={slotWidth}
                      height={plotHeight}
                      tabIndex={0}
                      role="button"
                      aria-label={`${formatLabel(point.label)} · ${formatMetric(point.key)} ${formatValue(point.key, point.value)}`}
                      aria-describedby={activePoint === index ? "chart-active-tooltip" : undefined}
                      onMouseEnter={() => setActivePoint(index)}
                      onFocus={() => setActivePoint(index)}
                      onBlur={() => setActivePoint(null)}
                      onClick={() => setActivePoint(index)}
                    />
                  </g>
                );
              })
            ) : (
              <>
                {coordinates.length > 1 && <path className="chart-line" d={line} />}
                {selected && <line className="chart-focus-line" x1={selected.x} x2={selected.x} y1={top} y2={height - bottom} />}
                {coordinates.map((point, index) => (
                  <g
                    key={`${point.label}-${index}`}
                    className="chart-point-group"
                    onMouseEnter={() => setActivePoint(index)}
                    onFocus={() => setActivePoint(index)}
                    onBlur={() => setActivePoint(null)}
                    onClick={() => setActivePoint(index)}
                  >
                    <circle
                      className="chart-point-hit"
                      cx={point.x}
                      cy={point.y}
                      r="12"
                      tabIndex={0}
                      role="button"
                      aria-label={`${formatLabel(point.label)} · ${formatMetric(point.key)} ${formatValue(point.key, point.value)}`}
                      aria-describedby={activePoint === index ? "chart-active-tooltip" : undefined}
                    />
                    <circle
                      className={`chart-point ${activePoint === index ? "active" : ""}`}
                      cx={point.x}
                      cy={point.y}
                      r={activePoint === index ? "5" : "3.5"}
                    />
                  </g>
                ))}
              </>
            )}

            {granularity === "hour" && selected && (
              <line className="chart-focus-line" x1={selected.x} x2={selected.x} y1={top} y2={height - bottom} />
            )}

            {visibleLabels.map((point, index) => (
              <text key={`${point.label}-${index}`} className="chart-label" x={point.x} y={height - 6} textAnchor="middle">
                {formatAxisLabel(point.label, granularity)}
              </text>
            ))}
          </>
        )}
      </svg>

      {selected && (
        <div id="chart-active-tooltip" className="chart-tooltip" style={tooltipStyle} role="tooltip">
          <span>{formatLabel(selected.label)}</span>
          <strong>
            {formatMetric(selected.key)} · {formatValue(selected.key, selected.value)}
          </strong>
        </div>
      )}

      {!coordinates.length && <div className="data-chart-empty">No chart data available for this period</div>}
      {!!coordinates.length && (
        <div className="chart-legend">
          <span className="mini-line" />
          {label}
        </div>
      )}
    </div>
  );
}

function formatAxisLabel(value: string, granularity: "hour" | "day") {
  if (granularity === "hour" || /^\d{2}:\d{2}$/.test(value)) return value;
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const date = new Date(`${value}T00:00:00+07:00`);
    if (Number.isFinite(date.getTime())) {
      return new Intl.DateTimeFormat("en-GB", {
        timeZone: "Asia/Bangkok",
        day: "numeric",
        month: "short",
      }).format(date);
    }
  }
  return value;
}

function formatAxisNumber(value: number) {
  if (value >= 1000) return formatNumber(Math.round(value));
  if (Number.isInteger(value)) return formatNumber(value);
  return formatNumber(value, 1);
}

function formatLabel(value: string) {
  if (/^\d{2}:\d{2}$/.test(value)) return value;
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const date = new Date(`${value}T00:00:00+07:00`);
    if (Number.isFinite(date.getTime())) {
      return new Intl.DateTimeFormat("en-GB", {
        timeZone: "Asia/Bangkok",
        day: "numeric",
        month: "short",
        year: "numeric",
      }).format(date);
    }
  }
  const date = new Date(value);
  if (!/^\d{4}-\d{2}-\d{2}(?:T.*)?$/.test(value) || Number.isNaN(date.getTime())) return value;
  const hasTime = value.includes("T");
  const options: Intl.DateTimeFormatOptions = {
    timeZone: "Asia/Bangkok",
    day: "numeric",
    month: "short",
    year: "numeric",
  };
  if (hasTime) {
    options.hour = "2-digit";
    options.minute = "2-digit";
  }
  return new Intl.DateTimeFormat("en-GB", options).format(date);
}

function formatMetric(key: string) {
  return (
    (
      {
        recorded_volume_ml: "Water volume",
        volume_ml: "Water volume",
        usage_ml: "Water usage",
        water_usage_ml: "Water usage",
        session_count: "Fill sessions",
        completed_cycle_count: "Fill sessions",
        sessions: "Fill sessions",
        count: "Fill sessions",
      } as Record<string, string>
    )[key] ?? key.replaceAll("_", " ")
  );
}

function formatValue(key: string, value: number) {
  if (key.includes("volume") || key.includes("water")) {
    return `${formatNumber(value, 2)} mL`;
  }
  if (key.includes("session") || key.includes("cycle") || key === "count") {
    const count = formatNumber(value, 0);
    return `${count} ${value === 1 ? "session" : "sessions"}`;
  }
  return formatNumber(value, 2);
}
