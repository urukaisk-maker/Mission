import type { NextFunction, Request, Response } from "express";
import type { AppConfig } from "./config.js";

export type AuthRole = "operator" | "auditor";

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      authRole?: AuthRole;
      userName?: string;
    }
  }
}

/**
 * Autenticacion basica por token compartido (MVP, sin sesiones):
 * - OPERATOR_TOKEN: lectura + escritura + decisiones HITL + controles.
 * - AUDITOR_TOKEN: solo lectura (GET); cualquier escritura devuelve 403.
 * Si AUTH_ENABLED=false (defecto en local) todo el trafico pasa como operator.
 * Los navegadores no pueden poner cabeceras en WebSocket: en /ws el token
 * viaja como ?token= (ver ws/server.ts). No registrar nunca esas URLs.
 */
export function resolveRole(config: AppConfig, token: string | null | undefined): AuthRole | null {
  if (!token) return null;
  if (config.operatorToken && token === config.operatorToken) return "operator";
  if (config.auditorToken && token === config.auditorToken) return "auditor";
  return null;
}

export function tokenAuthorized(config: AppConfig, token: string | null | undefined): boolean {
  return !config.authEnabled || resolveRole(config, token) !== null;
}

function bearerToken(req: Request): string | null {
  const auth = req.header("authorization") ?? "";
  if (auth.toLowerCase().startsWith("bearer ")) return auth.slice(7).trim() || null;
  return req.header("x-api-key") ?? null;
}

export function requireAuth(config: AppConfig) {
  return (req: Request, res: Response, next: NextFunction): void => {
    req.userName = req.header("x-user-name")?.trim() || undefined;
    if (!config.authEnabled) {
      req.authRole = "operator";
      next();
      return;
    }
    const role = resolveRole(config, bearerToken(req));
    if (!role) {
      res.status(401).json({ error: { code: "UNAUTHORIZED", message: "Token ausente o invalido" } });
      return;
    }
    if (role !== "operator" && req.method !== "GET" && req.method !== "HEAD") {
      res.status(403).json({ error: { code: "FORBIDDEN", message: "El rol auditor es de solo lectura" } });
      return;
    }
    req.authRole = role;
    next();
  };
}
