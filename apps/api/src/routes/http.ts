import cors from "cors";
import express, { type NextFunction, type Request, type Response } from "express";
import { AgentInput, ApprovalDecisionInput, MissionInput } from "@mission/shared";
import { z } from "zod";
import { requireAuth } from "../auth.js";
import type { AppConfig } from "../config.js";
import type { AgentProvider } from "../providers/types.js";
import type { Repository } from "../persistence/repository.js";
import { Engine, EngineError } from "../runner/engine.js";

class HttpError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

function asyncHandler(fn: (req: Request, res: Response) => Promise<void> | void) {
  return (req: Request, res: Response, next: NextFunction): void => {
    Promise.resolve(fn(req, res)).catch(next);
  };
}

export function createHttpApp(deps: {
  config: AppConfig;
  repo: Repository;
  engine: Engine;
  provider: AgentProvider;
}): express.Express {
  const { config, repo, engine, provider } = deps;
  const app = express();

  app.use(cors({
    origin: config.corsOrigin === "*" ? "*" : config.corsOrigin.split(",").map((s) => s.trim()),
    allowedHeaders: ["content-type", "authorization", "x-api-key", "x-user-name"],
  }));
  app.use(express.json({ limit: "256kb" }));
  // /health queda publica a proposito; todo /api exige token si AUTH_ENABLED=true.
  app.use("/api", requireAuth(config));

  app.get("/health", (_req, res) => {
    res.json({ status: "ok", provider: provider.name, uptimeS: Math.round(process.uptime()) });
  });

  app.get("/api/auth/me", (req, res) => {
    res.json({ enabled: config.authEnabled, role: req.authRole ?? "anonymous" });
  });

  /* ---------------- Agentes ---------------- */

  app.get("/api/agents", (_req, res) => res.json(repo.listAgents()));

  app.post("/api/agents", asyncHandler((req, res) => {
    const input = AgentInput.parse(req.body);
    const agent = repo.createAgent(input);
    res.status(201).json(agent);
  }));

  app.get("/api/agents/:id", (req, res) => {
    const agent = repo.getAgent(req.params.id!);
    if (!agent) throw new HttpError(404, "NOT_FOUND", "Agente no encontrado");
    res.json(agent);
  });

  app.put("/api/agents/:id", (req, res) => {
    const input = AgentInput.parse(req.body);
    const agent = repo.updateAgent(req.params.id!, input);
    if (!agent) throw new HttpError(404, "NOT_FOUND", "Agente no encontrado");
    res.json(agent);
  });

  app.delete("/api/agents/:id", (req, res) => {
    const id = req.params.id!;
    if (!repo.getAgent(id)) throw new HttpError(404, "NOT_FOUND", "Agente no encontrado");
    if (repo.countMissionsForAgent(id) > 0) {
      throw new HttpError(409, "CONFLICT", "No se puede eliminar un agente con misiones asociadas");
    }
    repo.deleteAgent(id);
    res.status(204).end();
  });

  /* ---------------- Misiones ---------------- */

  app.get("/api/missions", (req, res) => {
    res.json(repo.listMissions({
      ...(typeof req.query.status === "string" ? { status: req.query.status } : {}),
      ...(typeof req.query.agentId === "string" ? { agentId: req.query.agentId } : {}),
    }));
  });

  app.post("/api/missions", asyncHandler(async (req, res) => {
    const input = MissionInput.parse(req.body);
    const agent = repo.getAgent(input.agentId);
    if (!agent) throw new HttpError(404, "NOT_FOUND", "Agente no encontrado");

    const planned = await provider.plan({ agent, objective: input.objective, scenario: input.scenario });
    const detail = repo.createMissionWithSteps({
      agentId: agent.id,
      title: input.title ?? input.objective.slice(0, 60),
      objective: input.objective,
      scenario: input.scenario,
      provider: provider.name,
      steps: planned,
    });
    engine.emitMission(detail.id);
    engine.launch(detail.id);
    res.status(201).json(detail);
  }));

  app.get("/api/missions/:id", (req, res) => {
    const mission = repo.getMissionDetail(req.params.id!);
    if (!mission) throw new HttpError(404, "NOT_FOUND", "Mision no encontrada");
    res.json(mission);
  });

  const missionAction = (fn: (id: string) => unknown) => asyncHandler((req, res) => {
    res.json(fn(req.params.id!));
  });

  app.post("/api/missions/:id/pause", missionAction((id) => engine.pauseMission(id)));
  app.post("/api/missions/:id/resume", missionAction((id) => engine.resumeMission(id)));
  app.post("/api/missions/:id/cancel", missionAction((id) => engine.cancelMission(id)));

  app.get("/api/missions/:id/steps", (req, res) => {
    if (!repo.getMission(req.params.id!)) throw new HttpError(404, "NOT_FOUND", "Mision no encontrada");
    res.json(repo.listSteps(req.params.id!));
  });

  app.get("/api/missions/:id/audit", (req, res) => {
    const id = req.params.id!;
    if (!repo.getMission(id)) throw new HttpError(404, "NOT_FOUND", "Mision no encontrada");
    const afterSeq = req.query.afterSeq ? Number(req.query.afterSeq) : undefined;
    const limit = req.query.limit ? Number(req.query.limit) : undefined;
    res.json(repo.listAudit({
      missionId: id,
      ...(afterSeq !== undefined && Number.isFinite(afterSeq) ? { afterSeq } : {}),
      ...(limit !== undefined && Number.isFinite(limit) ? { limit } : {}),
    }));
  });

  app.get("/api/missions/:id/approvals", (req, res) => {
    if (!repo.getMission(req.params.id!)) throw new HttpError(404, "NOT_FOUND", "Mision no encontrada");
    res.json(repo.listApprovals({ missionId: req.params.id! }));
  });

  /* ---------------- Aprobaciones ---------------- */

  app.get("/api/approvals", (req, res) => {
    const status = req.query.status;
    const valid = status === "PENDING" || status === "APPROVED" || status === "REJECTED";
    res.json(repo.listApprovals(valid ? { status } : {}));
  });

  app.post("/api/approvals/:id/decide", (req, res) => {
    const input = ApprovalDecisionInput.parse(req.body);
    const approval = engine.decideApproval(
      req.params.id!,
      input.decision,
      input.comment ?? null,
      input.decidedBy ?? req.userName ?? "operador",
    );
    res.json(approval);
  });

  app.get("/api/stats", (_req, res) => res.json(repo.stats(provider.name, {
    authEnabled: config.authEnabled,
    approvalTtlMinutes: config.approvalTtlMinutes,
  })));

  /* ---------------- Errores ---------------- */

  app.use((_req, _res, next) => next(new HttpError(404, "NOT_FOUND", "Ruta no encontrada")));

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof z.ZodError) {
      res.status(400).json({
        error: { code: "VALIDATION", message: "Datos invalidos", details: err.flatten().fieldErrors },
      });
      return;
    }
    if (err instanceof EngineError) {
      res.status(err.code === "NOT_FOUND" ? 404 : 409).json({ error: { code: err.code, message: err.message } });
      return;
    }
    if (err instanceof HttpError) {
      res.status(err.status).json({ error: { code: err.code, message: err.message } });
      return;
    }
    console.error("[api]", err);
    res.status(500).json({ error: { code: "INTERNAL", message: "Error interno" } });
  });

  return app;
}
