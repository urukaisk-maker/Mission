import { TOOL_DEFS, type Agent, type Mission, type Scenario, type ToolId } from "@mission/shared";
import { z } from "zod";
import { approvalFor, type AgentProvider, type PlannedStep } from "./types.js";
import { MockProvider } from "./mock.js";
import { estimateTokens } from "./tools.js";

const PlanStepSchema = z.object({
  title: z.string().min(1).max(200),
  tool: z.enum(["fetch_docs", "calc_metric", "draft_email", "write_ticket"]),
  input: z.record(z.unknown()).default({}),
});

const ChatResponseSchema = z.object({
  choices: z.array(z.object({ message: z.object({ content: z.string() }) })).min(1),
  usage: z.object({ prompt_tokens: z.number().optional(), completion_tokens: z.number().optional() }).optional(),
});

/** Coste orientativo mezclado: $2 / 1M tokens (documentado, no facturacion real). */
const COST_PER_TOKEN_USD = 0.000002;

interface OpenRouterOptions {
  baseUrl: string;
  apiKey: string;
  model: string;
  approvalCostThresholdUsd: number;
  mockFallback: MockProvider;
  timeoutMs?: number;
}

/**
 * Adaptador OpenRouter (compatible HTTP). Solo genera plan/texto:
 * las herramientas siguen siendo las simulaciones locales seguras.
 * Ante cualquier fallo (sin API key, timeout, JSON invalido) cae al mock.
 */
export class OpenRouterProvider implements AgentProvider {
  readonly name = "openrouter";
  private readonly timeoutMs: number;

  constructor(private readonly opts: OpenRouterOptions) {
    this.timeoutMs = opts.timeoutMs ?? 15_000;
  }

  private async chat(system: string, user: string): Promise<{ content: string; tokensIn: number; tokensOut: number }> {
    if (!this.opts.apiKey) throw new Error("OPENROUTER_API_KEY no configurada");
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), this.timeoutMs);
    try {
      const res = await fetch(`${this.opts.baseUrl.replace(/\/$/, "")}/chat/completions`, {
        method: "POST",
        signal: ctrl.signal,
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${this.opts.apiKey}`,
        },
        body: JSON.stringify({
          model: this.opts.model,
          temperature: 0.2,
          messages: [
            { role: "system", content: system },
            { role: "user", content: user },
          ],
        }),
      });
      if (!res.ok) throw new Error(`OpenRouter HTTP ${res.status}`);
      const parsed = ChatResponseSchema.parse(await res.json());
      const content = parsed.choices[0]!.message.content;
      return {
        content,
        tokensIn: parsed.usage?.prompt_tokens ?? estimateTokens(system + user),
        tokensOut: parsed.usage?.completion_tokens ?? estimateTokens(content),
      };
    } finally {
      clearTimeout(timer);
    }
  }

  async plan(input: { agent: Agent; objective: string; scenario: Scenario }): Promise<PlannedStep[]> {
    const { agent, objective } = input;
    try {
      const system = [
        `Eres el planificador del agente "${agent.name}" (${agent.role}). Instrucciones: ${agent.instructions}`,
        `Herramientas permitidas: ${agent.tools.join(", ")}.`,
        'Responde SOLO con un array JSON de pasos: [{"title":"...","tool":"fetch_docs","input":{...}}]. Sin texto extra.',
      ].join("\n");
      const { content } = await this.chat(system, `Objetivo: ${objective}`);
      const match = content.match(/\[[\s\S]*\]/);
      if (!match) throw new Error("Respuesta sin array JSON");
      const raw = PlanStepSchema.array().min(1).max(8).parse(JSON.parse(match[0]));
      const allowed = new Set<ToolId>(agent.tools);
      const steps = raw.filter((s) => allowed.has(s.tool)).map((s): PlannedStep => {
        const toolRisk = TOOL_DEFS[s.tool].risk;
        const estimatedCostUsd = 0.0025;
        const policy = approvalFor({
          agentRisk: agent.riskLevel, toolRisk, tool: s.tool,
          estimatedCostUsd, thresholdUsd: this.opts.approvalCostThresholdUsd,
        });
        return {
          title: s.title, tool: s.tool,
          toolInput: { ...s.input, objective },
          riskLevel: toolRisk, estimatedCostUsd,
          requiresApproval: policy.requiresApproval, approvalReason: policy.reason,
        };
      });
      if (steps.length === 0) throw new Error("El LLM no propuso pasos con herramientas permitidas");
      return steps;
    } catch (err) {
      console.warn(`[openrouter] plan fallback a mock: ${err instanceof Error ? err.message : String(err)}`);
      return this.opts.mockFallback.plan(input);
    }
  }

  async executeStep(input: { agent: Agent; mission: Mission; step: import("@mission/shared").Step }) {
    const { agent, mission, step } = input;
    try {
      const system = `Eres "${agent.name}" (${agent.role}). ${agent.instructions} Responde de forma breve y estructura el resultado.`;
      const user = `Objetivo: ${mission.objective}\nPaso: ${step.title}\nHerramienta: ${step.tool}\nEntrada: ${JSON.stringify(step.toolInput)}`;
      const { content, tokensIn, tokensOut } = await this.chat(system, user);
      return {
        output: content,
        tokensIn, tokensOut,
        costUsd: Math.round((tokensIn + tokensOut) * COST_PER_TOKEN_USD * 10000) / 10000,
      };
    } catch (err) {
      console.warn(`[openrouter] execute fallback a mock: ${err instanceof Error ? err.message : String(err)}`);
      return this.opts.mockFallback.executeStep(input);
    }
  }
}

export function createProvider(config: {
  providerName: "mock" | "openrouter";
  mockStepDelayMs: number;
  approvalCostThresholdUsd: number;
  openrouterBaseUrl: string;
  openrouterApiKey: string;
  openrouterModel: string;
}): AgentProvider {
  const mock = new MockProvider({
    stepDelayMs: config.mockStepDelayMs,
    approvalCostThresholdUsd: config.approvalCostThresholdUsd,
  });
  if (config.providerName === "openrouter") {
    return new OpenRouterProvider({
      baseUrl: config.openrouterBaseUrl,
      apiKey: config.openrouterApiKey,
      model: config.openrouterModel,
      approvalCostThresholdUsd: config.approvalCostThresholdUsd,
      mockFallback: mock,
    });
  }
  return mock;
}
