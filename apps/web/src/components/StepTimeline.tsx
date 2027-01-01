import { useState } from "react";
import { AlertTriangle, CheckCircle2, Clock3, ListTree, XCircle } from "lucide-react";
import type { MissionDetail } from "@mission/shared";
import { StepBadge, fmtUsd } from "./ui.js";
import { StepGraph } from "./StepGraph.js";

function stepIcon(status: MissionDetail["steps"][number]["status"]) {
  switch (status) {
    case "COMPLETED": return <CheckCircle2 size={16} className="ic-ok" />;
    case "FAILED": return <XCircle size={16} className="ic-bad" />;
    case "WAITING_APPROVAL": return <AlertTriangle size={16} className="ic-wait" />;
    case "RUNNING": return <Clock3 size={16} className="ic-run spin" />;
    default: return <Clock3 size={16} className="muted" />;
  }
}

export function StepTimeline({ mission }: { mission: MissionDetail }) {
  const [view, setView] = useState<"timeline" | "graph">("timeline");

  return (
    <>
      <div className="view-toggle" role="group" aria-label="Vista de ejecucion">
        <button
          className={`btn btn-sm ${view === "timeline" ? "btn-primary" : "btn-ghost"}`}
          onClick={() => setView("timeline")}
        >
          <ListTree size={14} /> Linea de tiempo
        </button>
        <button
          className={`btn btn-sm ${view === "graph" ? "btn-primary" : "btn-ghost"}`}
          onClick={() => setView("graph")}
        >
          Grafo
        </button>
      </div>
      {view === "graph" ? <StepGraph mission={mission} /> : (
    <ol className="timeline">
      {mission.steps.map((s) => (
        <li key={s.id} className={`step-card step-${s.status.toLowerCase()}`}>
          <span className="step-icon">{stepIcon(s.status)}</span>
          <div className="step-body">
            <div className="step-top">
              <strong>#{s.idx + 1} {s.title}</strong>
              <StepBadge status={s.status} />
            </div>
            <div className="step-meta">
              <code>{s.tool}</code>
              <span className={`badge risk-${s.riskLevel.toLowerCase()}`}>{s.riskLevel}</span>
              <span>tokens in/out: {s.tokensIn}/{s.tokensOut}</span>
              <span>coste: {fmtUsd(s.costUsd)} <span className="muted">(est. {fmtUsd(s.estimatedCostUsd)})</span></span>
              {s.latencyMs !== null && <span>latencia: {s.latencyMs} ms</span>}
              {s.requiresApproval && (
                <span className="approval-tag" title={s.approvalReason ?? ""}>
                  requiere aprobacion{s.approvalReason ? `: ${s.approvalReason}` : ""}
                </span>
              )}
            </div>
            {s.error && <p className="step-error">{s.error}</p>}
            {s.output && (
              <details className="step-output">
                <summary>Salida de la herramienta</summary>
                <pre>{s.output}</pre>
              </details>
            )}
          </div>
        </li>
      ))}
      {mission.steps.length === 0 && <p className="muted">Esta mision no tiene pasos.</p>}
    </ol>
      )}
    </>
  );
}
