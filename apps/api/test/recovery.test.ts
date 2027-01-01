import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, test } from "node:test";
import type { AddressInfo } from "node:net";
import type { Agent, Approval, AuditEvent, Mission, MissionDetail } from "@mission/shared";
import { createApp, type CreatedApp } from "../src/app.js";
import { testConfig, type AppConfig } from "../src/config.js";

const openApps: CreatedApp[] = [];
const tempDirs: string[] = [];

afterEach(async () => {
  while (openApps.length) await openApps.pop()!.close();
  while (tempDirs.length) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

async function start(dbPath: string, overrides: Partial<AppConfig> = {}): Promise<{ app: CreatedApp; base: string }> {
  const created = createApp(testConfig({ databasePath: dbPath, ...overrides }));
  openApps.push(created);
  await new Promise<void>((resolve) => created.server.listen(0, "127.0.0.1", resolve));
  const port = (created.server.address() as AddressInfo).port;
  return { app: created, base: `http://127.0.0.1:${port}` };
}

async function req<T>(base: string, path: string, init?: RequestInit): Promise<{ status: number; body: T }> {
  const res = await fetch(`${base}${path}`, { headers: { "content-type": "application/json" }, ...init });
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

async function statusOf(base: string, id: string): Promise<Mission["status"]> {
  return (await req<MissionDetail>(base, `/api/missions/${id}`)).body.status;
}

async function opsAgentId(base: string): Promise<string> {
  const agents = (await req<Agent[]>(base, "/api/agents")).body;
  return agents.find((a) => a.name === "Ops Analyst")!.id;
}

function tempDb(): string {
  const dir = mkdtempSync(join(tmpdir(), "mission-recovery-"));
  tempDirs.push(dir);
  return join(dir, "mission.db");
}

describe("recuperacion tras reinicio del proceso", () => {
  test("mision en RUNNING al caer el proceso se recupera y completa", async () => {
    const db = tempDb();
    const first = await start(db, { mockStepDelayMs: 400 });
    const agentId = await opsAgentId(first.base);
    const mission = (await req<MissionDetail>(first.base, "/api/missions", {
      method: "POST",
      body: JSON.stringify({ agentId, objective: "Recuperar tras crash", scenario: "happy" }),
    })).body;
    await waitFor(async () => ((await statusOf(first.base, mission.id)) === "RUNNING" ? true : null));

    // "Crash": se cierra el proceso a mitad del primer paso.
    await first.app.close();
    openApps.splice(openApps.indexOf(first.app), 1);

    const second = await start(db, { mockStepDelayMs: 5 });
    await waitFor(async () => ((await statusOf(second.base, mission.id)) === "COMPLETED" ? true : null));

    const audit = (await req<AuditEvent[]>(second.base, `/api/missions/${mission.id}/audit?limit=1000`)).body;
    assert.ok(audit.some((e) => e.type === "mission.recovered"), "auditoria de recuperacion");
  });

  test("mision en WAITING_APPROVAL sobrevive al reinicio y se puede aprobar", async () => {
    const db = tempDb();
    const first = await start(db, { mockStepDelayMs: 5 });
    const agentId = await opsAgentId(first.base);
    const mission = (await req<MissionDetail>(first.base, "/api/missions", {
      method: "POST",
      body: JSON.stringify({ agentId, objective: "Esperar aprobacion tras crash", scenario: "high_approval" }),
    })).body;
    await waitFor(async () => ((await statusOf(first.base, mission.id)) === "WAITING_APPROVAL" ? true : null));
    const beforeApproval = (await req<Approval[]>(first.base, "/api/approvals?status=PENDING")).body[0]!;
    await first.app.close();
    openApps.splice(openApps.indexOf(first.app), 1);

    const second = await start(db, { mockStepDelayMs: 5 });
    assert.equal(await statusOf(second.base, mission.id), "WAITING_APPROVAL");
    const pending = (await req<Approval[]>(second.base, "/api/approvals?status=PENDING")).body;
    assert.equal(pending.length, 1);
    assert.equal(pending[0]!.id, beforeApproval.id, "misma aprobacion persistida");

    await req(second.base, `/api/approvals/${pending[0]!.id}/decide`, {
      method: "POST",
      body: JSON.stringify({ decision: "APPROVE", comment: "aprobada tras reinicio" }),
    });
    await waitFor(async () => ((await statusOf(second.base, mission.id)) === "COMPLETED" ? true : null));
  });

  test("mision PAUSED no se reanuda sola al reiniciar", async () => {
    const db = tempDb();
    const first = await start(db, { mockStepDelayMs: 300 });
    const agentId = await opsAgentId(first.base);
    const mission = (await req<MissionDetail>(first.base, "/api/missions", {
      method: "POST",
      body: JSON.stringify({ agentId, objective: "Quedarse pausada", scenario: "happy" }),
    })).body;
    await waitFor(async () => ((await statusOf(first.base, mission.id)) === "RUNNING" ? true : null));
    await req(first.base, `/api/missions/${mission.id}/pause`, { method: "POST", body: "{}" });
    await waitFor(async () => ((await statusOf(first.base, mission.id)) === "PAUSED" ? true : null));
    await first.app.close();
    openApps.splice(openApps.indexOf(first.app), 1);

    const second = await start(db, { mockStepDelayMs: 5 });
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(await statusOf(second.base, mission.id), "PAUSED");
  });
});
