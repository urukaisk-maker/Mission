import { ArrowRight } from "lucide-react";
import type { MissionDetail } from "@mission/shared";
import { fmtUsd, STEP_STATUS_LABELS } from "./ui.js";

/** Grafo horizontal de la ejecucion: nodos = pasos, flechas = orden. */
export function StepGraph({ mission }: { mission: MissionDetail }) {
  return (
    <div className="graph-wrap">
      {mission.steps.map((s, i) => (
        <div key={s.id} className="graph-segment">
          <article className={`graph-node step-${s.status.toLowerCase()}`} title={s.title}>
            <div className="graph-node-top">
              <span className="muted small">#{s.idx + 1}</span>
              <code>{s.tool}</code>
              <span className={`graph-dot dot-${s.status.toLowerCase()}`} title={STEP_STATUS_LABELS[s.status]} />
            </div>
            <strong className="graph-title">{s.title}</strong>
            <div className="muted small">
              {s.tokensIn + s.tokensOut > 0
                ? `${s.tokensIn + s.tokensOut} tok · ${fmtUsd(s.costUsd)}`
                : `est. ${fmtUsd(s.estimatedCostUsd)}`}
              {s.requiresApproval ? " · requiere aprobación" : ""}
            </div>
            <div className="small">{STEP_STATUS_LABELS[s.status]}</div>
          </article>
          {i < mission.steps.length - 1 && (
            <span className="graph-arrow" aria-hidden="true"><ArrowRight size={16} /></span>
          )}
        </div>
      ))}
      {mission.steps.length === 0 && <p className="muted">Esta mision no tiene pasos.</p>}
    </div>
  );
}
