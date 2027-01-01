import { TOOL_DEFS, type Agent, type Mission, type Scenario, type ToolId } from "@mission/shared";
import { approvalFor, type AgentProvider, type PlannedStep } from "./types.js";
import { estimateTokens, runSimulatedTool, seededRng } from "./tools.js";

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

interface TemplateStep {
  tool: ToolId;
  title: string;
  cost: [number, number];
}

/**
 * Proveedor `mock` determinista: misma entrada (agente+objetivo+escenario)
 * => mismo plan, mismos costes estimados y mismas salidas.
 */
export class MockProvider implements AgentProvider {
  readonly name = "mock";

  constructor(
    private readonly opts: { stepDelayMs: number; approvalCostThresholdUsd: number },
  ) {}

  private makeStep(
    agent: Agent,
    t: TemplateStep,
    topic: string,
    rng: () => number,
    costOverride?: number,
  ): PlannedStep {
    const estimatedCostUsd = costOverride ?? Math.round((t.cost[0] + rng() * (t.cost[1] - t.cost[0])) * 10000) / 10000;
    const toolRisk = TOOL_DEFS[t.tool].risk;
    const policy = approvalFor({
      agentRisk: agent.riskLevel, toolRisk, tool: t.tool,
      estimatedCostUsd, thresholdUsd: this.opts.approvalCostThresholdUsd,
    });
    return {
      title: t.title,
      tool: t.tool,
      toolInput: { query: topic, objective: topic, topic },
      riskLevel: toolRisk,
      estimatedCostUsd,
      requiresApproval: policy.requiresApproval,
      approvalReason: policy.reason,
    };
  }

  async plan(input: { agent: Agent; objective: string; scenario: Scenario }): Promise<PlannedStep[]> {
    const { agent, objective, scenario } = input;
    const rng = seededRng(`${agent.id}:${scenario}:${objective}`);
    const allowed = new Set(agent.tools);

    const templates: TemplateStep[] = [
      { tool: "fetch_docs", title: "Recuperar documentacion relevante", cost: [0.0008, 0.002] },
      { tool: "calc_metric", title: "Calcular metricas base del objetivo", cost: [0.0006, 0.0015] },
      { tool: "draft_email", title: "Redactar borrador de comunicacion", cost: [0.002, 0.006] },
      { tool: "write_ticket", title: "Crear ticket de seguimiento", cost: [0.004, 0.01] },
    ];

    let chosen: TemplateStep[];
    switch (scenario) {
      case "high_approval":
        chosen = templates;
        break;
      case "cost_spike":
        chosen = [templates[0]!, templates[2]!, templates[1]!];
        break;
      case "failure":
        chosen = [templates[0]!, templates[1]!, templates[2]!];
        break;
      case "happy":
      default:
        chosen = [templates[0]!, templates[1]!, templates[2]!];
        break;
    }

    let steps = chosen
      .filter((t) => allowed.has(t.tool))
      .map((t) => {
        const costOverride =
          scenario === "cost_spike" && t.tool === "draft_email"
            ? Math.round((this.opts.approvalCostThresholdUsd + 0.07) * 10000) / 10000
            : undefined;
        return this.makeStep(agent, t, objective, rng, costOverride);
      });

    // Si el agente no permite ninguna herramienta del template, usar la primera permitida.
    if (steps.length === 0) {
      const first = agent.tools[0] ?? "fetch_docs";
      steps = [this.makeStep(agent, { tool: first, title: templates[0]!.title, cost: [0.001, 0.002] }, objective, rng)];
    }
    // El escenario high_approval promete un paso HIGH: si write_ticket no esta
    // permitido, el plan queda sin ese paso y la UI lo refleja (no se inventa permiso).
    return steps;
  }

  async executeStep(input: { agent: Agent; mission: Mission; step: PlannedStepLike }): Promise<{
    output: string; tokensIn: number; tokensOut: number; costUsd: number;
  }> {
    const { mission, step } = input;
    const failInjected =
      mission.scenario === "failure" && step.tool === "calc_metric"
      || mission.objective.includes("__FAIL__") && step.tool === "calc_metric";

    const rng = seededRng(`${mission.id}:${step.id}`);
    const jitter = Math.round(rng() * 200);
    await sleep(this.opts.stepDelayMs + jitter);

    if (failInjected) {
      throw new Error("Fallo inyectado por el proveedor mock (escenario failure / __FAIL__)");
    }

    const output = runSimulatedTool(step.tool, {
      ...step.toolInput,
      objective: mission.objective,
      from: input.agent.name,
    });
    const tokensOut = estimateTokens(output);
    const tokensIn = estimateTokens(`${mission.objective} ${step.title}`);
    const costUsd = Math.round(step.estimatedCostUsd * (0.9 + rng() * 0.2) * 10000) / 10000;
    return { output, tokensIn, tokensOut, costUsd };
  }
}

type PlannedStepLike = { id: string; title: string; tool: ToolId; toolInput: Record<string, unknown>; estimatedCostUsd: number };
