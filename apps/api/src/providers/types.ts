import type { Agent, Mission, RiskLevel, Step, ToolId } from "@mission/shared";

export interface PlannedStep {
  title: string;
  tool: ToolId;
  toolInput: Record<string, unknown>;
  riskLevel: RiskLevel;
  estimatedCostUsd: number;
  requiresApproval: boolean;
  approvalReason: string | null;
}

export interface StepExecution {
  output: string;
  tokensIn: number;
  tokensOut: number;
  costUsd: number;
}

export interface AgentProvider {
  readonly name: string;
  plan(input: { agent: Agent; objective: string; scenario: Mission["scenario"] }): Promise<PlannedStep[]>;
  executeStep(input: { agent: Agent; mission: Mission; step: Step }): Promise<StepExecution>;
}

/** Politica HITL unica para todos los proveedores (ver README). */
export function approvalFor(input: {
  agentRisk: RiskLevel;
  toolRisk: RiskLevel;
  tool: ToolId;
  estimatedCostUsd: number;
  thresholdUsd: number;
}): { requiresApproval: boolean; reason: string | null } {
  if (input.toolRisk === "HIGH") {
    return { requiresApproval: true, reason: `La herramienta ${input.tool} es de riesgo HIGH` };
  }
  if (input.estimatedCostUsd > input.thresholdUsd) {
    return {
      requiresApproval: true,
      reason: `Coste estimado $${input.estimatedCostUsd.toFixed(4)} supera el umbral $${input.thresholdUsd.toFixed(4)}`,
    };
  }
  if (input.agentRisk === "HIGH" && input.toolRisk === "MEDIUM") {
    return { requiresApproval: true, reason: `Agente HIGH + herramienta MEDIUM (${input.tool})` };
  }
  return { requiresApproval: false, reason: null };
}
