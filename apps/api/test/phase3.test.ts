import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import type { AddressInfo } from "node:net";
import WebSocket from "ws";
import type { Agent, Approval, AuthMe, Mission, MissionDetail } from "@mission/shared";
import { createApp, type CreatedApp } from "../src/app.js";
import { testConfig, type AppConfig } from "../src/config.js";

const openApps: CreatedApp[] = [];
afterEach(async () => {
  while (openApps.length) await openApps.pop()!.close();
});

async function start(overrides: Partial<AppConfig> = {}): Promise<{ app: CreatedApp; base: string }> {
  const created = createApp(testConfig(overrides));
  openApps.push(created);
  await new Promise<void>((resolve) => created.server.listen(0, "127.0.0.1", resolve));
  const port = (created.server.address() as AddressInfo).port;
  return { app: created, base: `http://127.0.0.1:${port}` };
}

async function req<T>(base: string, path: string, init?: RequestInit, token?: string): Promise<{ status: number; body: T }> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(`${base}${path}`, { headers, ...init });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : null) as T };
}

async function waitFor<T>(fn: () => Promise<T | null>, timeoutMs = 10_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await fn();
    if (value) return value;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("timeout esperando condicion");
}

async function launchHigh(base: string, token: string): Promise<MissionDetail> {
  const agents = (await req<Agent[]>(base, "/api/agents", undefined, token)).body;
  const agentId = agents.find((a) => a.name === "Ops Analyst")!.id;
  return (await req<MissionDetail>(base, "/api/missions", {
    method: "POST",
    body: JSON.stringify({ agentId, objective: "Mision fase 3", scenario: "high_approval" }),
  }, token)).body;
}

async function waitStatus(base: string, token: string, id: string, status: Mission["status"]): Promise<Mission> {
  return waitFor(async () => {
    const m = (await req<Mission>(base, `/api/missions/${id}`, undefined, token)).body;
    return m.status === status ? m : null;
  });
}

const authConfig: Partial<AppConfig> = {
  mockStepDelayMs: 5,
  authEnabled: true,
  operatorToken: "op-secret",
  auditorToken: "aud-secret",
};

describe("autenticacion por roles", () => {
  test("sin token 401; auditor lee pero no escribe (403); operador escribe", async () => {
    const { base } = await start(authConfig);

    assert.equal((await req(base, "/api/agents")).status, 401);
    assert.equal((await req(base, "/api/agents", undefined, "mal")).status, 401);
    assert.equal((await req(base, "/api/agents", undefined, "aud-secret")).status, 200);

    const me = await req<AuthMe>(base, "/api/auth/me", undefined, "aud-secret");
    assert.deepEqual(me.body, { enabled: true, role: "auditor" });

    const writeAuditor = await req(base, "/api/agents", {
      method: "POST",
      body: JSON.stringify({ name: "X", role: "Y", tools: ["fetch_docs"] }),
    }, "aud-secret");
    assert.equal(writeAuditor.status, 403);

    const writeOperator = await req(base, "/api/agents", {
      method: "POST",
      body: JSON.stringify({ name: "X", role: "Y", tools: ["fetch_docs"] }),
    }, "op-secret");
    assert.equal(writeOperator.status, 201);
  });

  test("el auditor no puede decidir aprobaciones; el operador si", async () => {
    const { base } = await start(authConfig);
    const mission = await launchHigh(base, "op-secret");
    await waitStatus(base, "op-secret", mission.id, "WAITING_APPROVAL");

    const pending = (await req<Approval[]>(base, "/api/approvals?status=PENDING", undefined, "aud-secret")).body[0]!;
    const forbidden = await req(base, `/api/approvals/${pending.id}/decide`, {
      method: "POST", body: JSON.stringify({ decision: "APPROVE" }),
    }, "aud-secret");
    assert.equal(forbidden.status, 403);

    const ok = await req<Approval>(base, `/api/approvals/${pending.id}/decide`, {
      method: "POST", body: JSON.stringify({ decision: "APPROVE", comment: "ok" }),
    }, "op-secret");
    assert.equal(ok.status, 200);
    assert.equal(ok.body.decidedBy, "operador");
    await waitStatus(base, "op-secret", mission.id, "COMPLETED");
  });

  test("WS: sin token el upgrade es rechazado; con ?token= se conecta", async () => {
    const { base } = await start(authConfig);
    const wsBase = base.replace("http", "ws");

    const attempt = (url: string) => new Promise<boolean>((resolve) => {
      const ws = new WebSocket(url);
      const timer = setTimeout(() => { ws.close(); resolve(false); }, 3000);
      ws.on("open", () => { clearTimeout(timer); ws.close(); resolve(true); });
      ws.on("error", () => { clearTimeout(timer); resolve(false); });
    });

    assert.equal(await attempt(`${wsBase}/ws`), false);
    assert.equal(await attempt(`${wsBase}/ws?token=mal`), false);
    assert.equal(await attempt(`${wsBase}/ws?token=aud-secret`), true);
  });
});

describe("expiracion de aprobaciones", () => {
  test("sin decision en el TTL, el sistema rechaza y la mision FALLA", async () => {
    // TTL ~0.002 min = 120 ms; el polling del engine decide solo.
    const { base } = await start({ mockStepDelayMs: 5, approvalTtlMinutes: 0.002 });
    const agents = (await req<Agent[]>(base, "/api/agents")).body;
    const agentId = agents.find((a) => a.name === "Ops Analyst")!.id;
    const mission = (await req<MissionDetail>(base, "/api/missions", {
      method: "POST",
      body: JSON.stringify({ agentId, objective: "Expira sola", scenario: "high_approval" }),
    })).body;

    await waitStatus(base, "", mission.id, "FAILED").catch(async () => {
      // waitStatus hace polling de GET; sin auth en este app el token vacio vale.
      return waitFor(async () => {
        const m = (await req<Mission>(base, `/api/missions/${mission.id}`)).body;
        return m.status === "FAILED" ? m : null;
      });
    });

    const detail = (await req<MissionDetail>(base, `/api/missions/${mission.id}`)).body;
    const approval = detail.approvals[0]!;
    assert.equal(approval.status, "REJECTED");
    assert.equal(approval.decidedBy, "sistema");
    assert.match(approval.comment ?? "", /expirada/i);
  });
});
