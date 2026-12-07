import { Bell } from "lucide-react";

export function AlertManager({ stationId, compact = false }: { stationId?: string; compact?: boolean }) {
  return <section className="panel">{(stationId || compact) && <div className="panel-title-row"><div><div className="panel-title">{stationId ? "Station alerts" : "Recent alerts"}</div></div></div>}<div className="empty-state"><Bell size={20}/><div>Alerts are not available from the API.</div></div></section>;
}
