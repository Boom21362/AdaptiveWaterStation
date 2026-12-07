"use client";

import { useState, type CSSProperties } from "react";
import { formatNumber, type JsonObject } from "@/lib/data";

const NUMBER_KEYS = ["recorded_volume_ml", "volume_ml", "usage_ml", "water_usage_ml", "volume", "usage", "value", "count"];
const DATE_KEYS = ["date", "day", "measured_at", "ended_at", "timestamp", "period"];

export function DataChart({ rows = [], label = "Water usage", granularity = "day" }: { rows?: JsonObject[]; label?: string; granularity?: "hour" | "day" }) {
  const [activePoint, setActivePoint] = useState<number | null>(null);
  const points = rows.flatMap((row, index) => {
    const key = NUMBER_KEYS.find(candidate => row[candidate] !== null && row[candidate] !== undefined && row[candidate] !== "" && Number.isFinite(Number(row[candidate])));
    if (!key) return [];
    const value = Number(row[key]);
    const dateKey = DATE_KEYS.find(candidate => row[candidate] !== null && row[candidate] !== undefined);
    const dateValue = dateKey ? String(row[dateKey]) : null;
    return [{ value, key, dateValue, sourceIndex: index, label: dateValue ?? String(index + 1) }];
  }).sort((a, b) => {
    if (a.dateValue === null && b.dateValue === null) return a.sourceIndex - b.sourceIndex;
    if (a.dateValue === null) return -1;
    if (b.dateValue === null) return 1;
    const aTime = Date.parse(a.dateValue);
    const bTime = Date.parse(b.dateValue);
    if (Number.isFinite(aTime) && Number.isFinite(bTime) && aTime !== bTime) return aTime - bTime;
    return a.dateValue.localeCompare(b.dateValue) || a.sourceIndex - b.sourceIndex;
  });

  const width = 600, height = 210, left = 42, right = 12, top = 12, bottom = 30;
  const values = points.map(point => point.value);
  const min = values.length ? Math.min(...values) : 0;
  const max = values.length ? Math.max(...values) : 1;
  const range = max - min || 1;
  const coordinates = points.map((point, index) => ({
    x: points.length === 1 ? width / 2 : left + index * (width - left - right) / (points.length - 1),
    y: height - bottom - (max === min ? 0.5 : (point.value - min) / range) * (height - top - bottom),
    label: point.label,
    value: point.value,
    key: point.key,
  }));
  const line = coordinates.map((point, index) => `${index === 0 ? "M" : "L"} ${point.x} ${point.y}`).join(" ");

  const selected = activePoint === null ? null : coordinates[activePoint] ?? null;
  const selectedPosition = selected ? selected.x / width : 0;
  const tooltipStyle: CSSProperties | undefined = selected ? {
    left: `${Math.max(4, Math.min(96, selectedPosition * 100))}%`,
    top: `${Math.max(52, selected.y / height * 160)}px`,
    transform: selectedPosition > 0.78 ? "translate(-100%,-100%) translateY(-8px)" : selectedPosition < 0.22 ? "translate(0,-100%) translateY(-8px)" : undefined,
  } : undefined;

  const barWidth = Math.max(5, Math.min(24, (width - left - right) / Math.max(1, coordinates.length) * 0.56));
  return <div className={`data-chart ${granularity === "hour" ? "hour-chart" : "day-chart"}`} role="group" aria-label={`${label}${coordinates.length ? " chart" : " chart with no data"}`} onMouseLeave={() => setActivePoint(null)}>
    <svg className="chart data-chart-svg" viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="xMidYMid meet">
      {[20, 60, 100, 140].map(y => <line key={y} className="chart-gridline" x1={left} x2={width - right} y1={y} y2={y}/>)}
      <line className="chart-gridline" x1={left} x2={left} y1={top} y2={height - bottom}/>
      {coordinates.length > 0 && <>{granularity === "hour" ? coordinates.map((point,index)=><rect key={`${point.label}-${index}`} className={`chart-bar ${activePoint === index ? "active" : ""}`} x={point.x - barWidth/2} y={point.y} width={barWidth} height={height - bottom - point.y} rx="3" onMouseEnter={() => setActivePoint(index)} onFocus={() => setActivePoint(index)} onClick={() => setActivePoint(index)} tabIndex={0} role="button" aria-label={`${formatLabel(point.label)} · ${formatMetric(point.key)} ${formatValue(point.key,point.value)}`}/>) : <path className="chart-line" d={line}/>}
        {selected && <line className="chart-focus-line" x1={selected.x} x2={selected.x} y1={top} y2={height - bottom}/>}
        {coordinates.map((point,index)=><g key={`${point.label}-${index}`} className="chart-point-group" onMouseEnter={() => setActivePoint(index)} onFocus={() => setActivePoint(index)} onBlur={() => setActivePoint(null)} onClick={() => setActivePoint(index)}>
          <circle className="chart-point-hit" cx={point.x} cy={point.y} r="12" tabIndex={0} role="button" aria-label={`${formatLabel(point.label)} · ${formatMetric(point.key)} ${formatValue(point.key, point.value)}`} aria-describedby={activePoint === index ? "chart-active-tooltip" : undefined}/>
          <circle className={`chart-point ${activePoint === index ? "active" : ""}`} cx={point.x} cy={point.y} r={activePoint === index ? "5" : "3.5"}/>
        </g>)}
        {coordinates.filter((_,index)=>granularity === "hour" ? index % Math.max(1,Math.ceil(coordinates.length/8)) === 0 : index===0||index===coordinates.length-1||index===Math.floor(coordinates.length/2)).map((point,index)=><text key={`${point.label}-${index}`} className="chart-label" x={point.x} y={height-5} textAnchor="middle">{point.label}</text>)}
      </>}
    </svg>
    {selected && <div id="chart-active-tooltip" className="chart-tooltip" style={tooltipStyle} role="tooltip"><span>{formatLabel(selected.label)}</span><strong>{formatMetric(selected.key)} · {formatValue(selected.key, selected.value)}</strong></div>}
    {!coordinates.length && <div className="data-chart-empty">No chart data available for this period</div>}
    {!!coordinates.length && <div className="chart-legend"><span className="mini-line"/>{label}</div>}
  </div>;
}

function formatLabel(value: string) {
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
  return ({ recorded_volume_ml: "Water recorded", volume_ml: "Water volume", usage_ml: "Water usage", water_usage_ml: "Water usage", count: "Count" } as Record<string, string>)[key] ?? key.replaceAll("_", " ");
}

function formatValue(key: string, value: number) {
  const formatted = formatNumber(value, 2);
  return key.includes("volume") || key.includes("water") ? `${formatted} mL` : formatted;
}
