import type { Approval, Mission, Step } from "@mission/shared";
import type { Repository } from "../persistence/repository.js";
import type { AgentProvider } from "../providers/types.js";
import type { EventBus } from "../ws/server.js";

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export class EngineError extends Error {
  readonly code: "NOT_FOUND" | "CONFLICT";
  constructor(code: "NOT_FOUND" | "CONFLICT", message: string) {
    super(message);
    this.code = code;
  }
}

/**
 * Motor de ejecucion: cola por mision (pasos secuenciales, misiones en
 * paralelo), pausa/reanudacion cooperativa, kill y compuerta HITL.
 * Toda transicion pasa por Repository (tx + auditoria) y luego se emite por WS.
 */
export class Engine {
  private readonly running = new Set<string>();
  private stopped = false;

  /** Parada limpia (tests / shutdown): los loops salen sin tocar la BD. */
  stop(): void {
    this.stopped = true;
  }

  constructor(
    private readonly repo: Repository,
    private readonly bus: EventBus,
    private readonly provider: AgentProvider,
    private readonly opts: { approvalTtlMinutes: number } = { approvalTtlMinutes: 0 },
  ) {}

  /* ---------------- emisiones ---------------- */

  private lastSeq(missionId?: string): number {
    return this.repo.listAudit({ missionId, limit: 1 }).at(-1)?.seq
      ?? this.repo.listAudit({ limit: 1 }).at(-1)?.seq ?? 0;
  }

  emitMission(missionId: string): void {
    const mission = this.repo.getMission(missionId);
    if (mission) this.bus.broadcast({ type: "mission.updated", seq: this.lastSeq(missionId), mission }, missionId);
  }

  emitStep(step: Step): void {
    this.bus.broadcast({ type: "step.updated", seq: this.lastSeq(step.missionId), step }, step.missionId);
  }

  emitApproval(approval: Approval, kind: "requested" | "decided"): void {
    this.bus.broadcast(
      kind === "requested"
        ? { type: "approval.requested", seq: this.lastSeq(approval.missionId), approval }
        : { type: "approval.decided", seq: this.lastSeq(approval.missionId), approval },
      approval.missionId,
    );
  }

  /* ---------------- lanzamiento ---------------- */

  launch(missionId: string): void {
    void this.runMission(missionId).catch((err: unknown) => {
      if (this.stopped) return;
      console.error(`[engine] error inesperado en mision ${missionId}:`, err);
      let mission: Mission | null = null;
      try { mission = this.repo.getMission(missionId); } catch { return; }
      if (mission && !["COMPLETED", "FAILED", "CANCELLED"].includes(mission.status)) {
        this.repo.setMissionStatus(missionId, "FAILED", {
          error: err instanceof Error ? err.message : String(err),
          message: "Mision fallida por error interno del engine",
        });
        this.emitMission(missionId);
      }
    });
  }

  /**
   * Arranque: recupera misiones interrumpidas por un reinicio del proceso y
   * re-lanza las que estaban en curso o esperando aprobacion.
   */
  recoverOnStart(): string[] {
    const ids = this.repo.recoverInterruptedMissions();
    for (const id of ids) {
      this.emitMission(id);
      this.launch(id);
    }
    return ids;
  }

  private async runMission(missionId: string): Promise<void> {
    if (this.running.has(missionId)) return;
    this.running.add(missionId);
    try {
      const initial = this.repo.getMission(missionId);
      if (!initial || ["COMPLETED", "FAILED", "CANCELLED", "PAUSED"].includes(initial.status)) return;

      if (initial.status === "QUEUED") {
        const m = this.repo.setMissionStatus(missionId, "RUNNING", { message: "Engine: mision en ejecucion" });
        if (m) this.emitMission(missionId);
      }

      for (;;) {
        const mission = this.repo.getMission(missionId);
        if (!mission || ["COMPLETED", "FAILED", "CANCELLED", "PAUSED"].includes(mission.status)) return;

        // Tras un reinicio, una mision WAITING_APPROVAL se reengancha a su
        // paso en espera en vez de buscar el siguiente en cola.
        const step = this.repo.nextQueuedStep(missionId)
          ?? (mission.status === "WAITING_APPROVAL"
            ? this.repo.listSteps(missionId).find((s) => s.status === "WAITING_APPROVAL") ?? null
            : null);
        if (!step) {
          const steps = this.repo.listSteps(missionId);
          if (steps.length > 0 && steps.every((s) => s.status === "COMPLETED")) {
            this.repo.setMissionStatus(missionId, "COMPLETED", { message: "Mision completada: todos los pasos OK" });
            this.emitMission(missionId);
          }
          return;
        }

        const agent = this.repo.getAgent(mission.agentId);
        if (!agent) return;

        /* --- compuerta HITL (antes de ejecutar la herramienta) --- */
        if (step.requiresApproval) {
          let approval = this.repo.getApprovalForStep(step.id);
          if (!approval) {
            approval = this.repo.createApproval({
              missionId, stepId: step.id, tool: step.tool,
              reason: step.approvalReason ?? stepApprovalReason(step), estimatedCostUsd: step.estimatedCostUsd,
            });
            const waiting = this.repo.updateStep(step.id, { status: "WAITING_APPROVAL" },
              { message: `Paso en espera de aprobacion (${approval.reason})`, type: "step.waiting_approval" });
            if (waiting) this.emitStep(waiting);
            const wm = this.repo.setMissionStatus(missionId, "WAITING_APPROVAL",
              { message: "Mision pausada en compuerta HITL" });
            if (wm) this.emitMission(missionId);
            this.emitApproval(approval, "requested");
          }
          if (approval.status === "PENDING") {
            const outcome = await this.waitForApproval(missionId, step.id);
            if (outcome === "cancelled") return;
            if (outcome === "rejected") {
              const failedStep = this.repo.getStep(step.id);
              if (failedStep) this.emitStep(failedStep);
              this.emitMission(missionId);
              return;
            }
          }
          if (approval.status === "REJECTED") return;
          // APROBADA (o aprobada mientras esperabamos): reanudar el paso.
          const current = this.repo.getMission(missionId);
          if (current?.status === "WAITING_APPROVAL") {
            const m = this.repo.setMissionStatus(missionId, "RUNNING", { message: "Aprobacion recibida: se reanuda la mision" });
            if (m) this.emitMission(missionId);
          }
          const resumed = this.repo.updateStep(step.id, { status: "RUNNING" },
            { message: "Paso reanudado tras aprobacion", type: "step.running" });
          if (resumed) this.emitStep(resumed);
        } else {
          const runningStep = this.repo.updateStep(step.id, { status: "RUNNING" },
            { message: `Ejecutando ${step.tool}: ${step.title}`, type: "step.running" });
          if (runningStep) this.emitStep(runningStep);
        }

        /* --- ejecucion de la herramienta --- */
        const startedAt = Date.now();
        try {
          const result = await this.provider.executeStep({ agent, mission, step });
          const latencyMs = Date.now() - startedAt;

          const after = this.repo.getMission(missionId);
          if (!after || after.status === "CANCELLED" || ["COMPLETED", "FAILED"].includes(after.status)) return;
          if (after.status === "PAUSED") {
            const paused = this.repo.updateStep(step.id, { status: "PAUSED" },
              { message: "Pausa solicitada: el paso vuelve a cola al reanudar", type: "step.paused" });
            if (paused) this.emitStep(paused);
            return;
          }

          const completed = this.repo.completeStep(step.id, { ...result, latencyMs });
          if (completed) this.emitStep(completed);
          this.emitMission(missionId);
        } catch (err) {
          const latencyMs = Date.now() - startedAt;
          const after = this.repo.getMission(missionId);
          if (!after || ["COMPLETED", "FAILED", "CANCELLED"].includes(after.status)) return;
          const error = err instanceof Error ? err.message : String(err);
          const failed = this.repo.failStep(step.id, error, latencyMs);
          if (failed) this.emitStep(failed);
          this.emitMission(missionId);
          return;
        }
      }
    } finally {
      this.running.delete(missionId);
    }
  }

  /**
   * Espera por polling a la decision persistida (robusto ante reinicios
   * del loop). La pausa no esta permitida en WAITING_APPROVAL (409 en API);
   * la cancelacion si: Repository.cancelMission la refleja al instante.
   */
  private async waitForApproval(missionId: string, stepId: string): Promise<"approved" | "rejected" | "cancelled"> {
    for (;;) {
      await sleep(30);
      if (this.stopped) return "cancelled";
      const mission = this.repo.getMission(missionId);
      if (!mission || mission.status === "CANCELLED") return "cancelled";
      const approval = this.repo.getApprovalForStep(stepId);
      // Expiracion: sin decision en el TTL, rechazo automatico del sistema
      // (misma via atomica que un REJECT manual: paso y mision FAILED).
      if (
        approval?.status === "PENDING"
        && this.opts.approvalTtlMinutes > 0
        && Date.now() - Date.parse(approval.createdAt) > this.opts.approvalTtlMinutes * 60_000
      ) {
        try {
          this.decideApproval(
            approval.id, "REJECT",
            `Aprobación expirada tras ${this.opts.approvalTtlMinutes} min sin decisión`,
            "sistema",
          );
        } catch { /* ya decidida por otra via: manda el estado persistido */ }
        continue;
      }
      if (approval?.status === "APPROVED") return "approved";
      if (approval?.status === "REJECTED") return "rejected";
    }
  }

  /* ---------------- controles de operador ---------------- */

  pauseMission(missionId: string): Mission {
    const mission = this.repo.getMission(missionId);
    if (!mission) throw new EngineError("NOT_FOUND", "Mision no encontrada");
    if (!["RUNNING", "QUEUED"].includes(mission.status)) {
      throw new EngineError("CONFLICT", `No se puede pausar una mision en estado ${mission.status}`);
    }
    const updated = this.repo.setMissionStatus(missionId, "PAUSED", {
      actor: "user", message: "Mision pausada por el operador",
    })!;
    // Si no hay loop activo (QUEUED), devolver el paso en curso a PAUSED ya.
    if (!this.running.has(missionId)) {
      const runningStep = this.repo.listSteps(missionId).find((s) => s.status === "RUNNING");
      if (runningStep) {
        const p = this.repo.updateStep(runningStep.id, { status: "PAUSED" },
          { actor: "user", message: "Paso pausado por el operador", type: "step.paused" });
        if (p) this.emitStep(p);
      }
    }
    this.emitMission(missionId);
    return updated;
  }

  resumeMission(missionId: string): Mission {
    const mission = this.repo.getMission(missionId);
    if (!mission) throw new EngineError("NOT_FOUND", "Mision no encontrada");
    if (mission.status !== "PAUSED") {
      throw new EngineError("CONFLICT", `Solo se puede reanudar una mision PAUSED (actual: ${mission.status})`);
    }
    const updated = this.repo.setMissionStatus(missionId, "QUEUED", {
      actor: "user", message: "Mision reanudada por el operador",
    })!;
    for (const s of this.repo.listSteps(missionId)) {
      if (s.status === "PAUSED") {
        const q = this.repo.updateStep(s.id, { status: "QUEUED" },
          { actor: "user", message: "Paso devuelto a cola al reanudar", type: "step.queued" });
        if (q) this.emitStep(q);
      }
    }
    this.emitMission(missionId);
    this.launch(missionId);
    return updated;
  }

  cancelMission(missionId: string, actor = "operador"): Mission {
    const mission = this.repo.getMission(missionId);
    if (!mission) throw new EngineError("NOT_FOUND", "Mision no encontrada");
    const updated = this.repo.cancelMission(missionId, actor)!;
    this.emitMission(missionId);
    for (const s of this.repo.listSteps(missionId)) this.emitStep(s);
    for (const a of this.repo.listApprovals({ missionId })) {
      if (a.status === "REJECTED") this.emitApproval(a, "decided");
    }
    return updated;
  }

  decideApproval(approvalId: string, decision: "APPROVE" | "REJECT", comment: string | null, decidedBy: string): Approval {
    const before = this.repo.getApproval(approvalId);
    if (!before) throw new EngineError("NOT_FOUND", "Aprobacion no encontrada");
    if (before.status !== "PENDING") {
      throw new EngineError("CONFLICT", `La aprobacion ya fue decidida (${before.status})`);
    }
    const approval = this.repo.decideApproval(approvalId, decision, comment, decidedBy);
    if (!approval) throw new EngineError("CONFLICT", "La aprobacion ya no esta pendiente");
    this.emitApproval(approval, "decided");
    const step = this.repo.getStep(approval.stepId);
    if (step) this.emitStep(step);
    this.emitMission(approval.missionId);
    return approval;
  }
}

function stepApprovalReason(step: Step): string {
  const parts: string[] = [];
  if (step.riskLevel === "HIGH") parts.push(`herramienta ${step.tool} de riesgo HIGH`);
  if (step.estimatedCostUsd > 0) parts.push(`coste estimado $${step.estimatedCostUsd.toFixed(4)}`);
  return parts.join(" · ") || "requiere aprobacion humana";
}
