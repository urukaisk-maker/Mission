import { useEffect, useRef } from "react";
import { Activity, Download, History } from "lucide-react";
import type { AuditEvent } from "@mission/shared";
import { fmtTime } from "./ui.js";

const actorColors: Record<AuditEvent["actor"], string> = {
  system: "actor-sys",
  engine: "actor-eng",
  agent: "actor-agent",
  user: "actor-user",
};

export function TelemetryFeed(props: {
  events: AuditEvent[];
  selectedMissionId: string | null;
  onReplay: () => void;
  onExport: () => void;
}) {
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [props.events.length]);

  return (
    <section className="card telemetry-card">
      <header className="card-head">
        <h2><Activity size={16} /> Telemetria en vivo</h2>
        <div className="head-actions">
          <button className="btn btn-ghost btn-sm" onClick={props.onReplay} title="Re-solicitar historial completo al servidor">
            <History size={14} /> Reproducir
          </button>
          <button
            className="btn btn-ghost btn-sm"
            disabled={!props.selectedMissionId}
            onClick={props.onExport}
            title="Descargar auditoria completa de la mision (JSON)"
          >
            <Download size={14} /> Exportar
          </button>
        </div>
      </header>
      <p className="muted small">
        {props.selectedMissionId
          ? "Filtrado por la mision seleccionada (incluye auditoria)."
          : "Todas las misiones. Selecciona una para filtrar."}
      </p>
      <div className="log-list" ref={listRef}>
        {props.events.map((e) => (
          <div key={e.seq} className="log-row">
            <span className="log-seq">#{e.seq}</span>
            <span className="log-time">{fmtTime(e.createdAt)}</span>
            <span className={`badge actor-badge ${actorColors[e.actor]}`}>{e.actor}</span>
            <span className="log-msg">{e.message}</span>
          </div>
        ))}
        {props.events.length === 0 && <p className="muted">Aun no hay eventos.</p>}
      </div>
    </section>
  );
}
