import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

/**
 * Carga .env (si existe) sin pisar variables ya presentes en el entorno.
 * Busca en el cwd y en la raiz del repo (apps/api/src -> ../../..).
 * Sin .env se usan los valores por defecto del schema.
 */
function loadDotEnv(): void {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [join(process.cwd(), ".env"), join(here, "..", "..", "..", ".env")];
  for (const path of candidates) {
    if (existsSync(path)) {
      try {
        process.loadEnvFile(path);
        return;
      } catch {
        return;
      }
    }
  }
}

export interface AppConfig {
  host: string;
  port: number;
  databasePath: string;
  providerName: "mock" | "openrouter";
  approvalCostThresholdUsd: number;
  mockStepDelayMs: number;
  seedOnStart: boolean;
  corsOrigin: string;
  openrouterBaseUrl: string;
  openrouterApiKey: string;
  openrouterModel: string;
  /** Si es true, /api y /ws exigen token Bearer (ver OPERATOR_TOKEN/AUDITOR_TOKEN). */
  authEnabled: boolean;
  operatorToken: string;
  auditorToken: string;
  /** Minutos maximos para decidir una aprobacion; 0 = sin expiracion. */
  approvalTtlMinutes: number;
}

const EnvSchema = z.object({
  HOST: z.string().default("0.0.0.0"),
  PORT: z.coerce.number().int().positive().default(4000),
  DATABASE_PATH: z.string().default("./data/mission.db"),
  PROVIDER: z.enum(["mock", "openrouter"]).default("mock"),
  APPROVAL_COST_THRESHOLD_USD: z.coerce.number().nonnegative().default(0.05),
  MOCK_STEP_DELAY_MS: z.coerce.number().nonnegative().default(700),
  SEED_ON_START: z
    .string()
    .default("true")
    .transform((v) => v === "true" || v === "1"),
  CORS_ORIGIN: z.string().default("*"),
  OPENROUTER_BASE_URL: z.string().default("https://openrouter.ai/api/v1"),
  OPENROUTER_API_KEY: z.string().default(""),
  OPENROUTER_MODEL: z.string().default("openai/gpt-4o-mini"),
  AUTH_ENABLED: z
    .string()
    .default("false")
    .transform((v) => v === "true" || v === "1"),
  OPERATOR_TOKEN: z.string().default(""),
  AUDITOR_TOKEN: z.string().default(""),
  APPROVAL_TTL_MINUTES: z.coerce.number().nonnegative().default(30),
});

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  if (env === process.env) loadDotEnv();
  const e = EnvSchema.parse(env);
  if (e.AUTH_ENABLED && !e.OPERATOR_TOKEN && !e.AUDITOR_TOKEN) {
    throw new Error("AUTH_ENABLED=true requiere OPERATOR_TOKEN y/o AUDITOR_TOKEN (secrets en .env, nunca en codigo)");
  }
  return {
    host: e.HOST,
    port: e.PORT,
    databasePath: e.DATABASE_PATH,
    providerName: e.PROVIDER,
    approvalCostThresholdUsd: e.APPROVAL_COST_THRESHOLD_USD,
    mockStepDelayMs: e.MOCK_STEP_DELAY_MS,
    seedOnStart: e.SEED_ON_START,
    corsOrigin: e.CORS_ORIGIN,
    openrouterBaseUrl: e.OPENROUTER_BASE_URL,
    openrouterApiKey: e.OPENROUTER_API_KEY,
    openrouterModel: e.OPENROUTER_MODEL,
    authEnabled: e.AUTH_ENABLED,
    operatorToken: e.OPERATOR_TOKEN,
    auditorToken: e.AUDITOR_TOKEN,
    approvalTtlMinutes: e.APPROVAL_TTL_MINUTES,
  };
}

export function testConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    host: "127.0.0.1",
    port: 0,
    databasePath: ":memory:",
    providerName: "mock",
    approvalCostThresholdUsd: 0.05,
    mockStepDelayMs: 10,
    seedOnStart: true,
    corsOrigin: "*",
    openrouterBaseUrl: "https://openrouter.ai/api/v1",
    openrouterApiKey: "",
    openrouterModel: "openai/gpt-4o-mini",
    authEnabled: false,
    operatorToken: "",
    auditorToken: "",
    approvalTtlMinutes: 30,
    ...overrides,
  };
}
