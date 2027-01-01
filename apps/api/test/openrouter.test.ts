import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import type { Agent, Mission, Step } from "@mission/shared";
import { OpenRouterProvider } from "../src/providers/openrouter.js";
import { MockProvider } from "../src/providers/mock.js";

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

function makeProvider(apiKey = "test-key"): OpenRouterProvider {
  return new OpenRouterProvider({
    baseUrl: "https://openrouter.example/v1",
    apiKey,
    model: "test/model",
    approvalCostThresholdUsd: 0.05,
    mockFallback: new MockProvider({ stepDelayMs: 0, approvalCostThresholdUsd: 0.05 }),
    timeoutMs: 1000,
  });
}

const agent: Agent = {
  id: "22222222-2222-4222-8222-222222222222",
  name: "Ops Analyst",
  role: "Analista",
  description: "",
  instructions: "Se breve",
  tools: ["fetch_docs", "draft_email"],
  riskLevel: "MEDIUM",
  createdAt: "2027-01-01T00:00:00.000Z",
  updatedAt: "2027-01-01T00:00:00.000Z",
};

function chatResponse(content: string, usage?: { prompt_tokens: number; completion_tokens: number }): Response {
  return new Response(JSON.stringify({
    choices: [{ message: { content } }],
    ...(usage ? { usage } : {}),
  }), { status: 200, headers: { "content-type": "application/json" } });
}

describe("adaptador OpenRouter", () => {
  test("plan(): parsea el JSON, filtra herramientas no permitidas y aplica riesgos", async () => {
    globalThis.fetch = async () => chatResponse(
      'Claro, aqui va:\n[{"title":"Buscar docs","tool":"fetch_docs","input":{}},' +
      '{"title":"Crear ticket","tool":"write_ticket","input":{}},' +
      '{"title":"Redactar","tool":"draft_email","input":{"topic":"x"}}]',
    );
    const steps = await makeProvider().plan({ agent, objective: "objetivo", scenario: "happy" });
    assert.deepEqual(steps.map((s) => s.tool), ["fetch_docs", "draft_email"]);
    assert.ok(steps.every((s) => !s.requiresApproval));
  });

  test("plan(): sin API key ni con HTTP 500 cae al mock sin lanzar", async () => {
    let calls = 0;
    globalThis.fetch = async () => { calls += 1; return new Response("boom", { status: 500 }); };

    const noKey = await makeProvider("").plan({ agent, objective: "objetivo", scenario: "happy" });
    assert.equal(calls, 0, "sin key no se llama a la red");
    assert.equal(noKey[0]!.tool, "fetch_docs");

    const withKey = await makeProvider().plan({ agent, objective: "objetivo", scenario: "happy" });
    assert.equal(calls, 1);
    assert.equal(withKey[0]!.tool, "fetch_docs", "fallback al plan mock");
  });

  test("executeStep(): usa usage del LLM para tokens/coste", async () => {
    globalThis.fetch = async () => chatResponse("Salida del modelo", { prompt_tokens: 100, completion_tokens: 50 });
    const mission = { objective: "objetivo" } as Mission;
    const step = { title: "Redactar", tool: "draft_email", toolInput: {} } as Step;
    const result = await makeProvider().executeStep({ agent, mission, step });
    assert.equal(result.output, "Salida del modelo");
    assert.equal(result.tokensIn, 100);
    assert.equal(result.tokensOut, 50);
    assert.ok(Math.abs(result.costUsd - 0.0003) < 1e-9);
  });

  test("executeStep(): ante error de red devuelve la salida simulada local", async () => {
    globalThis.fetch = async () => { throw new Error("network down"); };
    const mission = { objective: "tema", scenario: "happy" } as Mission;
    const step = {
      id: "33333333-3333-4333-8333-333333333333",
      title: "Redactar", tool: "draft_email", toolInput: { topic: "tema" }, estimatedCostUsd: 0.001,
    } as unknown as Step;
    const result = await makeProvider().executeStep({ agent, mission, step });
    assert.match(result.output, /BORRADOR \(no enviado\)/);
  });
});
