import { useState } from "react";
import { Check, ShieldAlert, X } from "lucide-react";
import type { Approval, Mission } from "@mission/shared";
import { fmtTime, fmtUsd } from "./ui.js";

export function ApprovalsPanel(props: {
  approvals: Approval[];
  missions: Mission[];
  onDecide: (id: string, decision: "APPROVE" | "REJECT", comment: string) => Promise<void>;
  onSelectMission: (id: string) => void;
  readOnly?: boolean;
  approvalTtlMinutes?: number;
}) {
  const [comments, setComments] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);

  const missionTitle = (id: string): string =>
    props.missions.find((m) => m.id === id)?.title ?? id.slice(0, 8);

  const decide = async (a: Approval, decision: "APPROVE" | "REJECT"): Promise<void> => {
    setBusyId(a.id);
    try {
      await props.onDecide(a.id, decision, comments[a.id] ?? "");
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section className="card approvals-card">
      <header className="card-head">
        <h2><ShieldAlert size={16} /> Aprobaciones pendientes</h2>
        <span className={`badge ${props.approvals.length > 0 ? "st-waiting" : "st-completed"}`}>
          {props.approvals.length}
        </span>
      </header>

      {props.approvals.length === 0 && (
        <p className="muted">Sin aprobaciones pendientes. Las pausas HITL apareceran aqui en vivo.</p>
      )}

      <div className="approval-list">
        {props.approvals.map((a) => (
          <article key={a.id} className="approval-item">
            <button className="approval-mission" onClick={() => props.onSelectMission(a.missionId)}>
              {missionTitle(a.missionId)}
            </button>
            <div className="approval-meta">
              <code>{a.tool}</code>
              <span>Coste est.: <strong>{fmtUsd(a.estimatedCostUsd)}</strong></span>
            </div>
            <p className="approval-reason">{a.reason}</p>
            {(props.approvalTtlMinutes ?? 0) > 0 && (
              <p className="muted small approval-expiry">
                Expira a las {fmtTime(new Date(Date.parse(a.createdAt) + (props.approvalTtlMinutes ?? 0) * 60_000).toISOString())} sin decisión.
              </p>
            )}
            <input
              className="approval-comment"
              placeholder="Comentario (obligatorio recomendado al rechazar)..."
              value={comments[a.id] ?? ""}
              onChange={(e) => setComments({ ...comments, [a.id]: e.target.value })}
            />
            <div className="approval-actions">
              <button
                className="btn btn-approve"
                disabled={busyId === a.id || props.readOnly}
                onClick={() => void decide(a, "APPROVE")}
              >
                <Check size={15} /> APROBAR
              </button>
              <button
                className="btn btn-reject"
                disabled={busyId === a.id || props.readOnly}
                onClick={() => void decide(a, "REJECT")}
              >
                <X size={15} /> RECHAZAR
              </button>
            </div>
          </article>
        ))}
      </div>
    </section>
  );
}
