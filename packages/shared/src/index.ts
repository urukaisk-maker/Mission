import { z } from "zod";

/* ------------------------------------------------------------------ */
/* Enums y constantes de dominio                                       */
/* ------------------------------------------------------------------ */

export const RiskLevel = z.enum(["LOW", "MEDIUM", "HIGH"]);
export type RiskLevel = z.infer<typeof RiskLevel>;

export const ToolId = z.enum(["fetch_docs", "calc_metric", "draft_email", "write_ticket"]);
export type ToolId = z.infer<typeof ToolId>;

/**
 * Herramientas seguras del MVP. Ninguna ejecuta comandos del sistema
 * ni codigo arbitrario: son simulaciones locales deterministas.
 * `risk` = riesgo intrinseco de la herramienta (dispara HITL si HIGH).
 */
export const TOOL_DEFS: Record<ToolId, { label: string; description: string; risk: RiskLevel }> = {
  fetch_docs: { label: "fetch_docs", description: "Recupera documentacion interna (simulado)", risk: "LOW" },
  calc_metric: { label: "calc_metric", description: "Calcula una metrica simple y determinista", risk: "LOW" },
  draft_email: { label: "draft_email", description: "Redacta un borrador de correo (no lo envia)", risk: "MEDIUM" },
  write_ticket: { label: "write_ticket", description: "Crea un ticket en el tracker (simulado)", risk: "HIGH" },
};

export const MissionStatus = z.enum([
  "QUEUED", "RUNNING", "WAITING_APPROVAL", "PAUSED", "COMPLETED", "FAILED", "CANCELLED",
]);
export type MissionStatus = z.infer<typeof MissionStatus>;

export const StepStatus = z.enum([
  "QUEUED", "RUNNING", "WAITING_APPROVAL", "PAUSED", "COMPLETED", "FAILED", "CANCELLED", "SKIPPED",
]);
export type StepStatus = z.infer<typeof StepStatus>;

export const ApprovalStatus = z.enum(["PENDING", "APPROVED", "REJECTED"]);
export type ApprovalStatus = z.infer<typeof ApprovalStatus>;

export const Scenario = z.enum(["happy", "high_approval", "cost_spike", "failure"]);
export type Scenario = z.infer<typeof Scenario>;

/* ------------------------------------------------------------------ */
/* Entidades (lo que devuelve la API)                                  */
/* ------------------------------------------------------------------ */

export interface Agent {
  id: string;
  name: string;
  role: string;
  description: string;
  instructions: string;
  tools: ToolId[];
  riskLevel: RiskLevel;
  createdAt: string;
  updatedAt: string;
}

export interface Mission {
  id: string;
  agentId: string;
  title: string;
  objective: string;
  scenario: Scenario;
  status: MissionStatus;
  provider: string;
  error: string | null;
  totalTokens: number;
  totalCostUsd: number;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  updatedAt: string;
}

export interface Step {
  id: string;
  missionId: string;
  agentId: string;
  idx: number;
  title: string;
  tool: ToolId;
  toolInput: Record<string, unknown>;
  status: StepStatus;
  riskLevel: RiskLevel;
  estimatedCostUsd: number;
  requiresApproval: boolean;
  approvalReason: string | null;
  tokensIn: number;
  tokensOut: number;
  costUsd: number;
  latencyMs: number | null;
  output: string | null;
  error: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  updatedAt: string;
}

export interface Approval {
  id: string;
  missionId: string;
  stepId: string;
  tool: ToolId;
  reason: string;
  estimatedCostUsd: number;
  status: ApprovalStatus;
  comment: string | null;
  decidedBy: string | null;
  createdAt: string;
  decidedAt: string | null;
}

export interface AuditEvent {
  /** Secuencia global monotona (PK autoincremental). Base del replay WS. */
  seq: number;
  missionId: string | null;
  stepId: string | null;
  agentId: string | null;
  actor: "system" | "engine" | "agent" | "user";
  type: string;
  message: string;
  payload: Record<string, unknown>;
  createdAt: string;
}

export interface MissionDetail extends Mission {
  steps: Step[];
  approvals: Approval[];
}

export interface Stats {
  agents: number;
  missions: number;
  missionsByStatus: Partial<Record<MissionStatus, number>>;
  pendingApprovals: number;
  totalTokens: number;
  totalCostUsd: number;
  provider: string;
  authEnabled: boolean;
  approvalTtlMinutes: number;
}

export interface AuthMe {
  enabled: boolean;
  role: "operator" | "auditor" | "anonymous";
}

/* ------------------------------------------------------------------ */
/* Schemas de entrada (validacion Zod en la API)                       */
/* ------------------------------------------------------------------ */

export const AgentInput = z.object({
  name: z.string().trim().min(1).max(120),
  role: z.string().trim().min(1).max(120),
  description: z.string().trim().max(500).default(""),
  instructions: z.string().trim().max(4000).default(""),
  tools: z.array(ToolId).min(1).max(4).default(["fetch_docs", "calc_metric"]),
  riskLevel: RiskLevel.default("LOW"),
});
export type AgentInput = z.infer<typeof AgentInput>;

export const MissionInput = z.object({
  agentId: z.string().uuid(),
  title: z.string().trim().min(1).max(160).optional(),
  objective: z.string().trim().min(3).max(2000),
  scenario: Scenario.default("happy"),
});
export type MissionInput = z.infer<typeof MissionInput>;

export const ApprovalDecisionInput = z.object({
  decision: z.enum(["APPROVE", "REJECT"]),
  comment: z.string().trim().max(1000).optional(),
  decidedBy: z.string().trim().max(80).optional(),
});
export type ApprovalDecisionInput = z.infer<typeof ApprovalDecisionInput>;

/* ------------------------------------------------------------------ */
/* Protocolo WebSocket (/ws)                                           */
/* ------------------------------------------------------------------ */

/**
 * Servidor -> Cliente. Toda transicion de dominio genera al menos un
 * evento `audit` (persistido, replayable) y un evento tipado.
 */
export type ServerEvent =
  | { type: "snapshot"; seq: number; missions: Mission[]; pendingApprovals: Approval[] }
  | { type: "mission.updated"; seq: number; mission: Mission }
  | { type: "step.updated"; seq: number; step: Step }
  | { type: "approval.requested"; seq: number; approval: Approval }
  | { type: "approval.decided"; seq: number; approval: Approval }
  | { type: "log"; seq: number; event: AuditEvent }
  | { type: "replay"; events: AuditEvent[] }
  | { type: "pong"; seq: number }
  | { type: "error"; seq: number; message: string };

/** Cliente -> Servidor */
export type ClientMessage =
  | { type: "ping" }
  | { type: "subscribe"; missionId?: string }
  | { type: "replay.request"; missionId?: string; afterSeq?: number };
