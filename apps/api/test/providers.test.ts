import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { Agent } from "@mission/shared";
import { MockProvider } from "../src/providers/mock.js";
import { approvalFor } from "../src/providers/types.js";
import { runSimulatedTool } from "../src/providers/tools.js";

const agent: Agent = {
  id: "11111111-1111-4111-8111-111111111111",
  name: "Ops Analyst",
  role: "Analista",
  description: "",
  instructions: "",
  tools: ["fetch_docs", "calc_metric", "draft_email", "write_ticket"],
  riskLevel: "MEDIUM",
  createdAt: "2027-01-01T00:00:00.000Z",
  updatedAt: "2027-01-01T00:00:00.000Z",
};

const mock = new MockProvider({ stepDelayMs: 0, approvalCostThresholdUsd: 0.05 });

describe("proveedor mock determinista", () => {
  test("mismo plan para misma entrada (idempotente)", async () => {
    const input = { agent, objective: "Preparar release v2", scenario: "high_approval" as const };
    const a = await mock.plan(input);
    const b = await mock.plan(input);
    assert.deepEqual(a, b);
    assert.ok(a.some((s) => s.tool === "write_ticket" && s.requiresApproval));
  });

  test("cost_spike supera el umbral en draft_email", async () => {
    const steps = await mock.plan({ agent, objective: "x".repeat(10), scenario: "cost_spike" });
    const draft = steps.find((s) => s.tool === "draft_email");
    assert.ok(draft);
    assert.ok(draft.estimatedCostUsd > 0.05);
    assert.equal(draft.requiresApproval, true);
  });

  test("happy no requiere aprobacion con agente MEDIUM", async () => {
    const steps = await mock.plan({ agent, objective: "Analizar KPIs", scenario: "happy" });
    assert.ok(steps.every((s) => !s.requiresApproval));
  });

  test("politica HITL: HIGH, umbral y agente HIGH+MEDIUM", () => {
    assert.equal(approvalFor({ agentRisk: "LOW", toolRisk: "HIGH", tool: "write_ticket", estimatedCostUsd: 0, thresholdUsd: 0.05 }).requiresApproval, true);
    assert.equal(approvalFor({ agentRisk: "LOW", toolRisk: "LOW", tool: "fetch_docs", estimatedCostUsd: 0.06, thresholdUsd: 0.05 }).requiresApproval, true);
    assert.equal(approvalFor({ agentRisk: "HIGH", toolRisk: "MEDIUM", tool: "draft_email", estimatedCostUsd: 0.001, thresholdUsd: 0.05 }).requiresApproval, true);
    assert.equal(approvalFor({ agentRisk: "LOW", toolRisk: "LOW", tool: "fetch_docs", estimatedCostUsd: 0.001, thresholdUsd: 0.05 }).requiresApproval, false);
  });

  test("herramientas simuladas: draft no envia, ticket es SIM, docs usa KB", () => {
    const draft = runSimulatedTool("draft_email", { objective: "tema", topic: "seguimiento" });
    assert.match(draft, /BORRADOR \(no enviado\)/);
    const ticket = runSimulatedTool("write_ticket", { objective: "release" });
    assert.match(ticket, /SIM-\d+/);
    const docs = runSimulatedTool("fetch_docs", { objective: "Preparar un release" });
    assert.match(docs, /Runbook de releases/);
  });
});
