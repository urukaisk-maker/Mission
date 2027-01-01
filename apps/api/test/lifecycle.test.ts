import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import type { AddressInfo } from "node:net";
import WebSocket from "ws";
import type { Agent, Approval, AuditEvent, Mission, MissionDetail, Scenario } from "@mission/shared";
import { createApp, type CreatedApp } from "../src/app.js";
import { testConfig, type AppConfig } from "../src/config.js";

let app: CreatedApp;
let base: string;

async function start(overrides: Partial<AppConfig> = {}): Promise<CreatedApp> {
  const created = createApp(testConfig(overrides));
  await new Promise<void>((resolve) => created.server.listen(0, "127.0.0.1", resolve));
  const port = (created.server.address() as AddressInfo).port;
  return Object.assign(created, { baseForTest: `http://127.0.0.1:${port}` });
}

function baseOf(a: CreatedApp): string {
  return (a as CreatedApp & { baseForTest: string }).baseForTest;
}

async function req<T>(a: CreatedApp, path: string, init?: RequestInit): Promise<{ status: number; body: T }> {
  const res = await fetch(`${baseOf(a)}${path}`, {
    headers: { "content-type": "application/json" },
    ...init,
  });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : null) as T };
}

async function waitFor<T>(fn: () => Promise<T | null | undefined>, timeoutMs = 10_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let last: T | null | undefined;
  while (Date.now() < deadline) {
    last = await fn();
    if (last) return last;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`timeout esperando condicion (ultimo=${JSON.stringify(last)})`);
}

async function opsAgent(a: CreatedApp): Promise<Agent> {
  const { body } = await req<Agent[]>(a, "/api/agents");
  const agent = body.find((x) => x.name === "Ops Analyst");
  assert.ok(agent, "seed Ops Analyst");
  return agent;
}

async function launch(a: CreatedApp, agentId: string, scenario: Scenario, objective = "Objetivo de prueba determinista"): Promise<MissionDetail> {
  const { status, body } = await req<MissionDetail>(a, "/api/missions", {
    method: "POST",
    body: JSON.stringify({ agentId, objective, scenario }),
  });
  assert.equal(status, 201);
  return body;
}

async function missionStatus(a: CreatedApp, id: string): Promise<Mission> {
  const { body } = await req<Mission>(a, `/api/missions/${id}`);
  return body;
}

async function waitStatus(a: CreatedApp, id: string, status: Mission["status"]): Promise<Mission> {
  return waitFor(async () => {
    const m = await missionStatus(a, id);
    return m.status === status ? m : null;
  });
}

describe("ciclo de vida (proveedor mock, BD en memoria)", () => {
  before(async () => {
    app = await start({ mockStepDelayMs: 5 });
    base = baseOf(app);
  });

  after(async () => {
    await app.close();
  });

  test("health + seed de 3 agentes", async () => {
    const { body } = await req<{ status: string; provider: string }>(app, "/health");
    assert.equal(body.status, "ok");
    assert.equal(body.provider, "mock");
    const agents = await opsAgent(app);
    assert.ok(agents.tools.includes("write_ticket"));
    assert.equal(base.startsWith("http://"), true);
  });

  test("mision happy completa sin aprobaciones y con telemetria", async () => {
    const agent = await opsAgent(app);
    const mission = await launch(app, agent.id, "happy");
    const done = await waitStatus(app, mission.id, "COMPLETED");

    assert.ok(done.totalTokens > 0, "tokens totales > 0");
    assert.ok(done.totalCostUsd > 0, "coste total > 0");
    const detail = (await req<MissionDetail>(app, `/api/missions/${mission.id}`)).body;
    assert.ok(detail.steps.length >= 2);
    assert.ok(detail.steps.every((s) => s.status === "COMPLETED"));
    assert.ok(detail.steps.every((s) => (s.latencyMs ?? -1) >= 0));
    assert.equal(detail.approvals.length, 0);
    assert.ok(detail.steps.some((s) => s.output && s.output.length > 0));
  });

  test("HIGH pausa en WAITING_APPROVAL, no admite pausa y APPROVE completa", async () => {
    const agent = await opsAgent(app);
    const mission = await launch(app, agent.id, "high_approval");
    await waitStatus(app, mission.id, "WAITING_APPROVAL");

    // Pausar mientras espera aprobacion -> 409 documentado.
    const pause = await req(app, `/api/missions/${mission.id}/pause`, { method: "POST", body: "{}" });
    assert.equal(pause.status, 409);

    const pending = (await req<Approval[]>(app, "/api/approvals?status=PENDING")).body
      .filter((x) => x.missionId === mission.id);
    assert.equal(pending.length, 1);
    assert.equal((pending[0] as Approval).tool, "write_ticket");

    const decided = await req<Approval>(app, `/api/approvals/${(pending[0] as Approval).id}/decide`, {
      method: "POST",
      body: JSON.stringify({ decision: "APPROVE", comment: "OK, adelante", decidedBy: "tester" }),
    });
    assert.equal(decided.status, 200);
    assert.equal(decided.body.status, "APPROVED");

    // Doble decision -> 409.
    const again = await req(app, `/api/approvals/${(pending[0] as Approval).id}/decide`, {
      method: "POST",
      body: JSON.stringify({ decision: "APPROVE" }),
    });
    assert.equal(again.status, 409);

    await waitStatus(app, mission.id, "COMPLETED");
  });

  test("REJECT con comentario falla paso y mision", async () => {
    const agent = await opsAgent(app);
    const mission = await launch(app, agent.id, "high_approval", "Objetivo para rechazo");
    await waitStatus(app, mission.id, "WAITING_APPROVAL");
    const pending = (await req<Approval[]>(app, "/api/approvals?status=PENDING")).body
      .find((x) => x.missionId === mission.id);
    assert.ok(pending);

    const decided = await req<Approval>(app, `/api/approvals/${pending.id}/decide`, {
      method: "POST",
      body: JSON.stringify({ decision: "REJECT", comment: "No procede", decidedBy: "tester" }),
    });
    assert.equal(decided.body.comment, "No procede");

    const failed = await waitStatus(app, mission.id, "FAILED");
    assert.match(failed.error ?? "", /rechazada/i);
    const detail = (await req<MissionDetail>(app, `/api/missions/${mission.id}`)).body;
    assert.ok(detail.steps.some((s) => s.status === "FAILED"));
  });

  test("escenario failure termina FAILED con error del mock", async () => {
    const agent = await opsAgent(app);
    const mission = await launch(app, agent.id, "failure", "Objetivo que debe fallar");
    const failed = await waitStatus(app, mission.id, "FAILED");
    assert.match(failed.error ?? "", /Fallo inyectado/);
  });

  test("cost_spike exige aprobacion por umbral de coste", async () => {
    const agent = await opsAgent(app);
    const mission = await launch(app, agent.id, "cost_spike", "Objetivo con spike de coste");
    await waitStatus(app, mission.id, "WAITING_APPROVAL");
    const pending = (await req<Approval[]>(app, "/api/approvals?status=PENDING")).body
      .find((x) => x.missionId === mission.id);
    assert.ok(pending);
    assert.match(pending.reason, /supera el umbral/);
    await req(app, `/api/approvals/${pending.id}/decide`, {
      method: "POST", body: JSON.stringify({ decision: "APPROVE" }),
    });
    await waitStatus(app, mission.id, "COMPLETED");
  });

  test("auditoria: seq monotonica y filtro afterSeq para replay", async () => {
    const agent = await opsAgent(app);
    const mission = await launch(app, agent.id, "happy", "Objetivo auditable");
    await waitStatus(app, mission.id, "COMPLETED");

    const all = (await req<AuditEvent[]>(app, `/api/missions/${mission.id}/audit?limit=1000`)).body;
    assert.ok(all.length >= 4);
    for (let i = 1; i < all.length; i++) {
      assert.ok((all[i] as AuditEvent).seq > (all[i - 1] as AuditEvent).seq, "seq creciente");
    }
    const mid = (all[Math.floor(all.length / 2)] as AuditEvent).seq;
    const rest = (await req<AuditEvent[]>(app, `/api/missions/${mission.id}/audit?afterSeq=${mid}`)).body;
    assert.ok(rest.every((e) => e.seq > mid));
    assert.ok(all.some((e) => e.type === "mission.created"));
    assert.ok(all.some((e) => e.type === "mission.completed"));
  });

  test("WS: snapshot + replay.request devuelve el historial de la mision", async () => {
    const agent = await opsAgent(app);
    const mission = await launch(app, agent.id, "happy", "Objetivo por websocket");
    await waitStatus(app, mission.id, "COMPLETED");

    const wsUrl = `${baseOf(app).replace("http", "ws")}/ws?missionId=${mission.id}&afterSeq=0`;
    const messages: Array<Record<string, unknown>> = [];
    const ws = new WebSocket(wsUrl);
    ws.on("message", (raw) => {
      messages.push(JSON.parse(String(raw)) as Record<string, unknown>);
    });
    try {
      await new Promise<void>((resolve, reject) => {
        ws.on("open", () => {
          ws.send(JSON.stringify({ type: "replay.request", missionId: mission.id, afterSeq: 0 }));
          resolve();
        });
        ws.on("error", reject);
      });
      const replay = await waitFor(async () =>
        (messages.find((m) => m.type === "replay") ?? null), 4000);
      assert.ok(replay, "se recibio mensaje replay");
      const events = replay.events as AuditEvent[];
      assert.ok(events.length > 0);
      assert.ok(events.some((e) => e.type === "mission.created"));
      assert.ok(messages.some((m) => m.type === "snapshot"));
    } finally {
      ws.close();
    }
  });

  test("CRUD agentes: validacion Zod, update y delete con conflicto si tiene misiones", async () => {
    const invalid = await req(app, "/api/agents", {
      method: "POST",
      body: JSON.stringify({ name: "", role: "", tools: [] }),
    });
    assert.equal(invalid.status, 400);

    const created = await req<Agent>(app, "/api/agents", {
      method: "POST",
      body: JSON.stringify({
        name: "Temporal", role: "Rol temporal", tools: ["fetch_docs"], riskLevel: "LOW",
      }),
    });
    assert.equal(created.status, 201);

    const updated = await req<Agent>(app, `/api/agents/${created.body.id}`, {
      method: "PUT",
      body: JSON.stringify({
        name: "Temporal 2", role: "Rol editado", tools: ["calc_metric"], riskLevel: "MEDIUM",
      }),
    });
    assert.equal(updated.body.name, "Temporal 2");

    const del = await req(app, `/api/agents/${created.body.id}`, { method: "DELETE" });
    assert.equal(del.status, 204);

    const ops = await opsAgent(app);
    const conflict = await req(app, `/api/agents/${ops.id}`, { method: "DELETE" });
    assert.equal(conflict.status, 409);
  });

  test("agente sin permiso para write_ticket: high_approval no inventa el paso", async () => {
    const writer = (await req<Agent[]>(app, "/api/agents")).body.find((a) => a.name === "Support Writer");
    assert.ok(writer);
    const mission = await launch(app, writer.id, "high_approval", "Objetivo solo borrador");
    const done = await waitStatus(app, mission.id, "COMPLETED");
    assert.equal(done.status, "COMPLETED");
    assert.ok(!(mission.steps ?? []).some((s) => s.tool === "write_ticket"));
  });
});

describe("pausa/reanudacion y cancelacion (mock lento)", () => {
  test("PAUSED -> resume -> COMPLETED", async () => {
    const slow = await start({ mockStepDelayMs: 300 });
    try {
      const agent = await opsAgent(slow);
      const mission = await launch(slow, agent.id, "happy", "Objetivo pausable");
      await waitStatus(slow, mission.id, "RUNNING");

      const pausedRes = await req<Mission>(slow, `/api/missions/${mission.id}/pause`, { method: "POST", body: "{}" });
      assert.equal(pausedRes.body.status, "PAUSED");

      const resumedRes = await req<Mission>(slow, `/api/missions/${mission.id}/resume`, { method: "POST", body: "{}" });
      assert.equal(resumedRes.status, 200);

      await waitStatus(slow, mission.id, "COMPLETED");
    } finally {
      await slow.close();
    }
  });

  test("kill en RUNNING -> CANCELLED terminal", async () => {
    const slow = await start({ mockStepDelayMs: 400 });
    try {
      const agent = await opsAgent(slow);
      const mission = await launch(slow, agent.id, "happy", "Objetivo cancelable");
      await waitStatus(slow, mission.id, "RUNNING");

      const cancelled = await req<Mission>(slow, `/api/missions/${mission.id}/cancel`, { method: "POST", body: "{}" });
      assert.equal(cancelled.body.status, "CANCELLED");

      // Esperar a que el engine observe la cancelacion y no resucite la mision.
      await new Promise((r) => setTimeout(r, 900));
      const after = await missionStatus(slow, mission.id);
      assert.equal(after.status, "CANCELLED");
    } finally {
      await slow.close();
    }
  });
});
