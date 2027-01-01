import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type {
  Agent, AgentInput, Approval, ApprovalStatus, AuditEvent, Mission, MissionDetail,
  MissionStatus, RiskLevel, Scenario, Stats, Step, StepStatus, ToolId,
} from "@mission/shared";
import { SEED_AGENTS } from "./seed-data.js";

function now(): string {
  return new Date().toISOString();
}

type Row = Record<string, unknown>;
function str(r: Row, k: string): string {
  return String(r[k] ?? "");
}
function num(r: Row, k: string): number {
  return Number(r[k] ?? 0);
}
function nullableStr(r: Row, k: string): string | null {
  const v = r[k];
  return v === null || v === undefined ? null : String(v);
}
function parseJson<T>(raw: unknown, fallback: T): T {
  try {
    return JSON.parse(String(raw ?? "")) as T;
  } catch {
    return fallback;
  }
}

export interface PlannedStepInput {
  title: string;
  tool: ToolId;
  toolInput: Record<string, unknown>;
  riskLevel: RiskLevel;
  estimatedCostUsd: number;
  requiresApproval: boolean;
  approvalReason: string | null;
}

export type AuditListener = (event: AuditEvent) => void;

export class Repository {
  private auditListeners = new Set<AuditListener>();
  /** Auditoria acumulada dentro de la tx en curso; se emite tras COMMIT. */
  private pendingAudits: AuditEvent[] = [];

  constructor(private readonly db: DatabaseSync) {}

  onAudit(listener: AuditListener): void {
    this.auditListeners.add(listener);
  }

  /**
   * Transaccion atomica (BEGIN IMMEDIATE). Todo cambio de estado de
   * mision/paso/aprobacion y su fila de auditoria van en la misma tx.
   * Las operaciones son sincronas (node:sqlite) => no hay interleaving.
   */
  tx<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    this.txDepth += 1;
    const auditsBefore = this.pendingAudits.length;
    let result: T;
    try {
      result = fn();
      this.db.exec("COMMIT");
      this.txDepth -= 1;
    } catch (err) {
      this.pendingAudits.length = auditsBefore;
      this.txDepth -= 1;
      try { this.db.exec("ROLLBACK"); } catch { /* sin tx activa */ }
      throw err;
    }
    const flushed = this.pendingAudits.splice(0, this.pendingAudits.length);
    for (const e of flushed) for (const l of this.auditListeners) l(e);
    return result;
  }

  /* ---------------- Auditoria (solo INSERT) ---------------- */

  appendAudit(input: {
    missionId?: string | null;
    stepId?: string | null;
    agentId?: string | null;
    actor: AuditEvent["actor"];
    type: string;
    message: string;
    payload?: Record<string, unknown>;
  }): AuditEvent {
    const payload = input.payload ?? {};
    const createdAt = now();
    const info = this.db
      .prepare(
        `INSERT INTO audit_events (mission_id, step_id, agent_id, actor, type, message, payload_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.missionId ?? null,
        input.stepId ?? null,
        input.agentId ?? null,
        input.actor,
        input.type,
        input.message,
        JSON.stringify(payload),
        createdAt,
      );
    const event: AuditEvent = {
      seq: Number(info.lastInsertRowid),
      missionId: input.missionId ?? null,
      stepId: input.stepId ?? null,
      agentId: input.agentId ?? null,
      actor: input.actor,
      type: input.type,
      message: input.message,
      payload,
      createdAt,
    };
    if (this.pendingAudits.length >= 0 && this.inTx()) this.pendingAudits.push(event);
    else for (const l of this.auditListeners) l(event);
    return event;
  }

  /** node:sqlite no expone isTransaction en tipos; se detecta por flag propio. */
  private txDepth = 0;
  private inTx(): boolean {
    return this.txDepth > 0;
  }

  listAudit(opts: { missionId?: string; afterSeq?: number; limit?: number } = {}): AuditEvent[] {
    const where: string[] = [];
    const params: unknown[] = [];
    if (opts.missionId) { where.push("mission_id = ?"); params.push(opts.missionId); }
    if (opts.afterSeq !== undefined) { where.push("seq > ?"); params.push(opts.afterSeq); }
    const sql = `SELECT * FROM audit_events ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY seq ASC LIMIT ?`;
    params.push(Math.min(opts.limit ?? 500, 2000));
    const rows = this.db.prepare(sql).all(...(params as never[])) as unknown as Row[];
    return rows.map(rowToAudit);
  }

  /* ---------------- Agentes ---------------- */

  listAgents(): Agent[] {
    const rows = this.db.prepare("SELECT * FROM agents ORDER BY created_at ASC").all() as unknown as Row[];
    return rows.map(rowToAgent);
  }

  getAgent(id: string): Agent | null {
    const row = this.db.prepare("SELECT * FROM agents WHERE id = ?").get(id) as Row | undefined;
    return row ? rowToAgent(row) : null;
  }

  createAgent(input: AgentInput): Agent {
    return this.tx(() => {
      const id = randomUUID();
      const ts = now();
      this.db.prepare(
        `INSERT INTO agents (id, name, role, description, instructions, tools_json, risk_level, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(id, input.name, input.role, input.description, input.instructions,
        JSON.stringify(input.tools), input.riskLevel, ts, ts);
      this.appendAudit({ agentId: id, actor: "user", type: "agent.created", message: `Agente creado: ${input.name}`, payload: { role: input.role, riskLevel: input.riskLevel } });
      return this.getAgent(id)!;
    });
  }

  updateAgent(id: string, input: AgentInput): Agent | null {
    return this.tx(() => {
      if (!this.getAgent(id)) return null;
      this.db.prepare(
        `UPDATE agents SET name=?, role=?, description=?, instructions=?, tools_json=?, risk_level=?, updated_at=? WHERE id=?`,
      ).run(input.name, input.role, input.description, input.instructions,
        JSON.stringify(input.tools), input.riskLevel, now(), id);
      this.appendAudit({ agentId: id, actor: "user", type: "agent.updated", message: `Agente actualizado: ${input.name}` });
      return this.getAgent(id);
    });
  }

  deleteAgent(id: string): boolean {
    return this.tx(() => {
      const existing = this.getAgent(id);
      if (!existing) return false;
      this.db.prepare("DELETE FROM agents WHERE id = ?").run(id);
      this.appendAudit({ agentId: id, actor: "user", type: "agent.deleted", message: `Agente eliminado: ${existing.name}` });
      return true;
    });
  }

  countMissionsForAgent(agentId: string): number {
    const row = this.db.prepare("SELECT COUNT(*) AS c FROM missions WHERE agent_id = ?").get(agentId) as Row;
    return num(row, "c");
  }

  seedIfEmpty(): number {
    if (this.listAgents().length > 0) return 0;
    for (const a of SEED_AGENTS) this.createAgent(a);
    return SEED_AGENTS.length;
  }

  /* ---------------- Misiones y pasos ---------------- */

  createMissionWithSteps(input: {
    agentId: string;
    title: string;
    objective: string;
    scenario: Scenario;
    provider: string;
    steps: PlannedStepInput[];
  }): MissionDetail {
    return this.tx(() => {
      const id = randomUUID();
      const ts = now();
      this.db.prepare(
        `INSERT INTO missions (id, agent_id, title, objective, scenario, status, provider, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'QUEUED', ?, ?, ?)`,
      ).run(id, input.agentId, input.title, input.objective, input.scenario, input.provider, ts, ts);

      input.steps.forEach((s, idx) => {
        this.db.prepare(
          `INSERT INTO steps (id, mission_id, agent_id, idx, title, tool, tool_input_json, status, risk_level,
             estimated_cost_usd, requires_approval, approval_reason, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'QUEUED', ?, ?, ?, ?, ?, ?)`,
        ).run(randomUUID(), id, input.agentId, idx, s.title, s.tool, JSON.stringify(s.toolInput),
          s.riskLevel, s.estimatedCostUsd, s.requiresApproval ? 1 : 0, s.approvalReason, ts, ts);
      });

      this.appendAudit({
        missionId: id, agentId: input.agentId, actor: "user", type: "mission.created",
        message: `Mision creada (${input.steps.length} pasos, escenario ${input.scenario})`,
        payload: { title: input.title, scenario: input.scenario, provider: input.provider },
      });
      return this.getMissionDetail(id)!;
    });
  }

  getMission(id: string): Mission | null {
    const row = this.db.prepare("SELECT * FROM missions WHERE id = ?").get(id) as Row | undefined;
    return row ? rowToMission(row) : null;
  }

  listMissions(opts: { status?: string; agentId?: string; limit?: number } = {}): Mission[] {
    const where: string[] = [];
    const params: unknown[] = [];
    if (opts.status) { where.push("status = ?"); params.push(opts.status); }
    if (opts.agentId) { where.push("agent_id = ?"); params.push(opts.agentId); }
    const sql = `SELECT * FROM missions ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY created_at DESC LIMIT ?`;
    params.push(opts.limit ?? 100);
    const rows = this.db.prepare(sql).all(...(params as never[])) as unknown as Row[];
    return rows.map(rowToMission);
  }

  getMissionDetail(id: string): MissionDetail | null {
    const mission = this.getMission(id);
    if (!mission) return null;
    return { ...mission, steps: this.listSteps(id), approvals: this.listApprovals({ missionId: id }) };
  }

  listSteps(missionId: string): Step[] {
    const rows = this.db.prepare("SELECT * FROM steps WHERE mission_id = ? ORDER BY idx ASC").all(missionId) as unknown as Row[];
    return rows.map(rowToStep);
  }

  getStep(id: string): Step | null {
    const row = this.db.prepare("SELECT * FROM steps WHERE id = ?").get(id) as Row | undefined;
    return row ? rowToStep(row) : null;
  }

  nextQueuedStep(missionId: string): Step | null {
    const row = this.db.prepare(
      "SELECT * FROM steps WHERE mission_id = ? AND status = 'QUEUED' ORDER BY idx ASC LIMIT 1",
    ).get(missionId) as Row | undefined;
    return row ? rowToStep(row) : null;
  }

  /** Cambio de estado de mision + auditoria, atomico. Devuelve la mision actualizada. */
  setMissionStatus(id: string, status: MissionStatus, opts: { error?: string | null; actor?: AuditEvent["actor"]; message?: string } = {}): Mission | null {
    return this.tx(() => {
      const current = this.getMission(id);
      if (!current) return null;
      const ts = now();
      const terminal = status === "COMPLETED" || status === "FAILED" || status === "CANCELLED";
      this.db.prepare(
        `UPDATE missions SET status=?, error=?, started_at=COALESCE(started_at, ?), finished_at=?, updated_at=? WHERE id=?`,
      ).run(
        status,
        opts.error !== undefined ? opts.error : current.error,
        status === "RUNNING" ? ts : null,
        terminal ? ts : null,
        ts, id,
      );
      this.appendAudit({
        missionId: id, agentId: current.agentId, actor: opts.actor ?? "engine",
        type: `mission.${status.toLowerCase()}`,
        message: opts.message ?? `Mision -> ${status}`,
        payload: { from: current.status, to: status },
      });
      return this.getMission(id);
    });
  }

  /** Cambio de estado/to telemetria de paso + auditoria, atomico. */
  updateStep(id: string, patch: Partial<{
    status: StepStatus; output: string | null; error: string | null;
    tokensIn: number; tokensOut: number; costUsd: number; latencyMs: number | null;
  }>, opts: { actor?: AuditEvent["actor"]; message?: string; type?: string } = {}): Step | null {
    return this.tx(() => {
      const step = this.getStep(id);
      if (!step) return null;
      const ts = now();
      const terminal = patch.status === "COMPLETED" || patch.status === "FAILED" || patch.status === "CANCELLED";
      this.db.prepare(
        `UPDATE steps SET status=?, output=?, error=?, tokens_in=?, tokens_out=?, cost_usd=?, latency_ms=?,
           started_at=COALESCE(started_at, ?), finished_at=?, updated_at=? WHERE id=?`,
      ).run(
        patch.status ?? step.status,
        patch.output !== undefined ? patch.output : step.output,
        patch.error !== undefined ? patch.error : step.error,
        patch.tokensIn ?? step.tokensIn,
        patch.tokensOut ?? step.tokensOut,
        patch.costUsd ?? step.costUsd,
        patch.latencyMs !== undefined ? patch.latencyMs : step.latencyMs,
        patch.status === "RUNNING" ? ts : null,
        terminal ? ts : null,
        ts, id,
      );
      if (opts.message) {
        this.appendAudit({
          missionId: step.missionId, stepId: id, agentId: step.agentId,
          actor: opts.actor ?? "engine", type: opts.type ?? "step.updated",
          message: opts.message, payload: { status: patch.status ?? step.status },
        });
      }
      return this.getStep(id);
    });
  }

  /* ---------------- Aprobaciones ---------------- */

  createApproval(input: {
    missionId: string; stepId: string; tool: ToolId; reason: string; estimatedCostUsd: number;
  }): Approval {
    return this.tx(() => {
      // Idempotente por paso: si ya existe una aprobacion para el paso, devolverla.
      const existing = this.db.prepare(
        "SELECT * FROM approvals WHERE step_id = ? ORDER BY created_at DESC LIMIT 1",
      ).get(input.stepId) as Row | undefined;
      if (existing) return rowToApproval(existing);

      const id = randomUUID();
      this.db.prepare(
        `INSERT INTO approvals (id, mission_id, step_id, tool, reason, estimated_cost_usd, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 'PENDING', ?)`,
      ).run(id, input.missionId, input.stepId, input.tool, input.reason, input.estimatedCostUsd, now());
      this.appendAudit({
        missionId: input.missionId, stepId: input.stepId, actor: "engine",
        type: "approval.requested", message: `Aprobacion requerida (${input.tool}): ${input.reason}`,
        payload: { tool: input.tool, estimatedCostUsd: input.estimatedCostUsd },
      });
      return rowToApproval(this.db.prepare("SELECT * FROM approvals WHERE id = ?").get(id) as Row);
    });
  }

  getApproval(id: string): Approval | null {
    const row = this.db.prepare("SELECT * FROM approvals WHERE id = ?").get(id) as Row | undefined;
    return row ? rowToApproval(row) : null;
  }

  getApprovalForStep(stepId: string): Approval | null {
    const row = this.db.prepare(
      "SELECT * FROM approvals WHERE step_id = ? ORDER BY created_at DESC LIMIT 1",
    ).get(stepId) as Row | undefined;
    return row ? rowToApproval(row) : null;
  }

  listApprovals(opts: { missionId?: string; status?: ApprovalStatus } = {}): Approval[] {
    const where: string[] = [];
    const params: unknown[] = [];
    if (opts.missionId) { where.push("mission_id = ?"); params.push(opts.missionId); }
    if (opts.status) { where.push("status = ?"); params.push(opts.status); }
    const rows = this.db.prepare(
      `SELECT * FROM approvals ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY created_at DESC`,
    ).all(...(params as never[])) as unknown as Row[];
    return rows.map(rowToApproval);
  }

  /**
   * Decision HITL atomica: registra la decision y, si es REJECT, falla
   * paso y mision en la misma transaccion. Devuelve null si no estaba PENDING.
   */
  decideApproval(id: string, decision: "APPROVE" | "REJECT", comment: string | null, decidedBy: string): Approval | null {
    return this.tx(() => {
      const approval = this.getApproval(id);
      if (!approval || approval.status !== "PENDING") return null;
      const status: ApprovalStatus = decision === "APPROVE" ? "APPROVED" : "REJECTED";
      const ts = now();
      this.db.prepare(
        "UPDATE approvals SET status=?, comment=?, decided_by=?, decided_at=? WHERE id=?",
      ).run(status, comment, decidedBy, ts, id);

      this.appendAudit({
        missionId: approval.missionId, stepId: approval.stepId, actor: "user",
        type: "approval.decided",
        message: `Aprobacion ${decision === "APPROVE" ? "aprobada" : "rechazada"} por ${decidedBy}${comment ? `: ${comment}` : ""}`,
        payload: { decision, comment },
      });

      if (decision === "REJECT") {
        const step = this.getStep(approval.stepId);
        if (step) {
          this.db.prepare(
            "UPDATE steps SET status='FAILED', error=?, finished_at=?, updated_at=? WHERE id=?",
          ).run(`Rechazado por ${decidedBy}${comment ? `: ${comment}` : ""}`, ts, ts, step.id);
          this.appendAudit({
            missionId: step.missionId, stepId: step.id, actor: "engine", type: "step.failed",
            message: "Paso fallido por rechazo de aprobacion", payload: { tool: step.tool },
          });
        }
        const mission = this.getMission(approval.missionId);
        if (mission) {
          this.db.prepare(
            "UPDATE missions SET status='FAILED', error=?, finished_at=?, updated_at=? WHERE id=?",
          ).run("Aprobacion rechazada por el operador", ts, ts, mission.id);
          this.appendAudit({
            missionId: mission.id, agentId: mission.agentId, actor: "engine", type: "mission.failed",
            message: "Mision fallida: aprobacion rechazada", payload: {},
          });
        }
      }
      return this.getApproval(id);
    });
  }

  /** Cancelacion atomica: mision, pasos activos y aprobaciones pendientes. */
  cancelMission(id: string, actor: string): Mission | null {
    return this.tx(() => {
      const mission = this.getMission(id);
      if (!mission) return null;
      if (["COMPLETED", "FAILED", "CANCELLED"].includes(mission.status)) return mission;
      const ts = now();
      this.db.prepare(
        "UPDATE missions SET status='CANCELLED', error=?, finished_at=?, updated_at=? WHERE id=?",
      ).run("Cancelada por el operador", ts, ts, id);
      this.db.prepare(
        `UPDATE steps SET status='CANCELLED', finished_at=?, updated_at=?
         WHERE mission_id=? AND status IN ('QUEUED','RUNNING','PAUSED','WAITING_APPROVAL')`,
      ).run(ts, ts, id);
      this.db.prepare(
        "UPDATE approvals SET status='REJECTED', comment=?, decided_by=?, decided_at=? WHERE mission_id=? AND status='PENDING'",
      ).run("Mision cancelada antes de la decision", actor, ts, id);
      this.appendAudit({
        missionId: id, agentId: mission.agentId, actor: "user", type: "mission.cancelled",
        message: `Mision cancelada por ${actor}`, payload: { from: mission.status },
      });
      return this.getMission(id);
    });
  }

  /**
   * Recuperacion tras reinicio del proceso (crash/kill -9):
   * - QUEUED/RUNNING: la mision vuelve a QUEUED y los pasos RUNNING/WAITING
   *   interrumpidos regresan a QUEUED (re-ejecucion; las herramientas del MVP
   *   son idempotentes). Si el paso tenia aprobacion, la compuerta la reutiliza.
   * - WAITING_APPROVAL: no se toca nada; el engine se reengancha a esperar
   *   la decision ya persistida.
   * - PAUSED: un paso RUNNING residual (crash justo al pausar) vuelve a PAUSED;
   *   la mision NO se reanuda sola.
   * Devuelve los ids de mision que el engine debe re-lanzar.
   */
  recoverInterruptedMissions(): string[] {
    const resumable: string[] = [];
    const candidates = this.listMissions({ limit: 10000 })
      .filter((m) => ["QUEUED", "RUNNING", "WAITING_APPROVAL", "PAUSED"].includes(m.status));
    for (const mission of candidates) {
      this.tx(() => {
        const current = this.getMission(mission.id);
        if (!current) return;
        const ts = now();
        if (current.status === "QUEUED" || current.status === "RUNNING") {
          this.db.prepare(
            `UPDATE steps SET status='QUEUED', updated_at=?
             WHERE mission_id=? AND status IN ('RUNNING','WAITING_APPROVAL')`,
          ).run(ts, current.id);
          this.db.prepare("UPDATE missions SET status='QUEUED', updated_at=? WHERE id=?").run(ts, current.id);
          this.appendAudit({
            missionId: current.id, agentId: current.agentId, actor: "system", type: "mission.recovered",
            message: `Mision recuperada tras reinicio (estaba ${current.status}): vuelve a cola`,
            payload: { from: current.status },
          });
          resumable.push(current.id);
        } else if (current.status === "WAITING_APPROVAL") {
          this.appendAudit({
            missionId: current.id, agentId: current.agentId, actor: "system", type: "mission.recovered",
            message: "Mision recuperada tras reinicio: sigue en espera de aprobacion",
            payload: { from: current.status },
          });
          resumable.push(current.id);
        } else if (current.status === "PAUSED") {
          this.db.prepare(
            `UPDATE steps SET status='PAUSED', updated_at=? WHERE mission_id=? AND status='RUNNING'`,
          ).run(ts, current.id);
          this.appendAudit({
            missionId: current.id, agentId: current.agentId, actor: "system", type: "mission.recovered",
            message: "Mision recuperada tras reinicio: permanece PAUSED",
            payload: { from: current.status },
          });
        }
      });
    }
    return resumable;
  }

  /** Completar paso + recalcular totales de la mision, en una sola tx. */
  completeStep(stepId: string, result: { output: string; tokensIn: number; tokensOut: number; costUsd: number; latencyMs: number }): Step | null {
    return this.tx(() => {
      const step = this.getStep(stepId);
      if (!step) return null;
      const ts = now();
      this.db.prepare(
        `UPDATE steps SET status='COMPLETED', output=?, tokens_in=?, tokens_out=?, cost_usd=?, latency_ms=?,
           finished_at=?, updated_at=? WHERE id=?`,
      ).run(result.output, result.tokensIn, result.tokensOut, result.costUsd, result.latencyMs, ts, ts, stepId);
      this.appendAudit({
        missionId: step.missionId, stepId, agentId: step.agentId, actor: "agent", type: "step.completed",
        message: `Paso completado: ${step.title} (${step.tool})`,
        payload: { tokensIn: result.tokensIn, tokensOut: result.tokensOut, costUsd: result.costUsd, latencyMs: result.latencyMs },
      });
      this.recomputeTotals(step.missionId);
      return this.getStep(stepId);
    });
  }

  /** Fallar paso + mision, en una sola tx. */
  failStep(stepId: string, error: string, latencyMs: number): Step | null {
    return this.tx(() => {
      const step = this.getStep(stepId);
      if (!step) return null;
      const ts = now();
      this.db.prepare(
        "UPDATE steps SET status='FAILED', error=?, latency_ms=?, finished_at=?, updated_at=? WHERE id=?",
      ).run(error, latencyMs, ts, ts, stepId);
      this.appendAudit({
        missionId: step.missionId, stepId, agentId: step.agentId, actor: "engine", type: "step.failed",
        message: `Paso fallido: ${step.title} — ${error}`, payload: { tool: step.tool },
      });
      this.db.prepare(
        "UPDATE missions SET status='FAILED', error=?, finished_at=?, updated_at=? WHERE id=?",
      ).run(error, ts, ts, step.missionId);
      this.appendAudit({
        missionId: step.missionId, agentId: step.agentId, actor: "engine", type: "mission.failed",
        message: "Mision fallida", payload: { stepId },
      });
      return this.getStep(stepId);
    });
  }

  /** Recalcula totales de la mision desde sus pasos completados. Llamar dentro de una tx. */
  recomputeTotals(missionId: string): void {
    const row = this.db.prepare(
      `SELECT COALESCE(SUM(tokens_in),0) AS ti, COALESCE(SUM(tokens_out),0) AS tout,
              COALESCE(SUM(cost_usd),0) AS cost FROM steps WHERE mission_id=? AND status='COMPLETED'`,
    ).get(missionId) as Row;
    this.db.prepare("UPDATE missions SET total_tokens=?, total_cost_usd=?, updated_at=? WHERE id=?")
      .run(num(row, "ti") + num(row, "tout"), num(row, "cost"), now(), missionId);
  }

  stats(provider: string, opts: { authEnabled: boolean; approvalTtlMinutes: number }): Stats {
    const missions = this.listMissions({ limit: 10000 });
    const byStatus = missions.reduce<Partial<Record<MissionStatus, number>>>((acc, m) => {
      acc[m.status] = (acc[m.status] ?? 0) + 1;
      return acc;
    }, {});
    const row = this.db.prepare(
      "SELECT COALESCE(SUM(cost_usd),0) AS cost, COALESCE(SUM(tokens_in),0)+COALESCE(SUM(tokens_out),0) AS tok FROM steps WHERE status='COMPLETED'",
    ).get() as Row;
    return {
      agents: this.listAgents().length,
      missions: missions.length,
      missionsByStatus: byStatus,
      pendingApprovals: this.listApprovals({ status: "PENDING" }).length,
      totalTokens: num(row, "tok"),
      totalCostUsd: num(row, "cost"),
      provider,
      authEnabled: opts.authEnabled,
      approvalTtlMinutes: opts.approvalTtlMinutes,
    };
  }
}

/* ---------------- Row mappers ---------------- */

function rowToAgent(r: Row): Agent {
  return {
    id: str(r, "id"), name: str(r, "name"), role: str(r, "role"),
    description: str(r, "description"), instructions: str(r, "instructions"),
    tools: parseJson<ToolId[]>(r["tools_json"], []),
    riskLevel: str(r, "risk_level") as RiskLevel,
    createdAt: str(r, "created_at"), updatedAt: str(r, "updated_at"),
  };
}

function rowToMission(r: Row): Mission {
  return {
    id: str(r, "id"), agentId: str(r, "agent_id"), title: str(r, "title"),
    objective: str(r, "objective"), scenario: str(r, "scenario") as Scenario,
    status: str(r, "status") as MissionStatus, provider: str(r, "provider"),
    error: nullableStr(r, "error"),
    totalTokens: num(r, "total_tokens"), totalCostUsd: num(r, "total_cost_usd"),
    createdAt: str(r, "created_at"), startedAt: nullableStr(r, "started_at"),
    finishedAt: nullableStr(r, "finished_at"), updatedAt: str(r, "updated_at"),
  };
}

function rowToStep(r: Row): Step {
  return {
    id: str(r, "id"), missionId: str(r, "mission_id"), agentId: str(r, "agent_id"),
    idx: num(r, "idx"), title: str(r, "title"), tool: str(r, "tool") as ToolId,
    toolInput: parseJson<Record<string, unknown>>(r["tool_input_json"], {}),
    status: str(r, "status") as StepStatus, riskLevel: str(r, "risk_level") as RiskLevel,
    estimatedCostUsd: num(r, "estimated_cost_usd"),
    requiresApproval: num(r, "requires_approval") === 1,
    approvalReason: nullableStr(r, "approval_reason"),
    tokensIn: num(r, "tokens_in"), tokensOut: num(r, "tokens_out"), costUsd: num(r, "cost_usd"),
    latencyMs: r["latency_ms"] === null || r["latency_ms"] === undefined ? null : num(r, "latency_ms"),
    output: nullableStr(r, "output"), error: nullableStr(r, "error"),
    createdAt: str(r, "created_at"), startedAt: nullableStr(r, "started_at"),
    finishedAt: nullableStr(r, "finished_at"), updatedAt: str(r, "updated_at"),
  };
}

function rowToApproval(r: Row): Approval {
  return {
    id: str(r, "id"), missionId: str(r, "mission_id"), stepId: str(r, "step_id"),
    tool: str(r, "tool") as ToolId, reason: str(r, "reason"),
    estimatedCostUsd: num(r, "estimated_cost_usd"), status: str(r, "status") as ApprovalStatus,
    comment: nullableStr(r, "comment"), decidedBy: nullableStr(r, "decided_by"),
    createdAt: str(r, "created_at"), decidedAt: nullableStr(r, "decided_at"),
  };
}

function rowToAudit(r: Row): AuditEvent {
  return {
    seq: num(r, "seq"), missionId: nullableStr(r, "mission_id"), stepId: nullableStr(r, "step_id"),
    agentId: nullableStr(r, "agent_id"), actor: str(r, "actor") as AuditEvent["actor"],
    type: str(r, "type"), message: str(r, "message"),
    payload: parseJson<Record<string, unknown>>(r["payload_json"], {}),
    createdAt: str(r, "created_at"),
  };
}
