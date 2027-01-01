import { createServer, type Server } from "node:http";
import type { DatabaseSync } from "node:sqlite";
import type { AppConfig } from "./config.js";
import { openDatabase } from "./db/client.js";
import { Repository } from "./persistence/repository.js";
import { tokenAuthorized } from "./auth.js";
import { createProvider } from "./providers/openrouter.js";
import type { AgentProvider } from "./providers/types.js";
import { Engine } from "./runner/engine.js";
import { createHttpApp } from "./routes/http.js";
import { EventBus } from "./ws/server.js";

export interface CreatedApp {
  server: Server;
  db: DatabaseSync;
  repo: Repository;
  engine: Engine;
  provider: AgentProvider;
  bus: EventBus;
  close: () => Promise<void>;
}

export function createApp(config: AppConfig): CreatedApp {
  const db = openDatabase(config.databasePath);
  const repo = new Repository(db);
  if (config.seedOnStart) repo.seedIfEmpty();

  const provider = createProvider(config);
  const bus = new EventBus();
  const engine = new Engine(repo, bus, provider, { approvalTtlMinutes: config.approvalTtlMinutes });
  // Reinicio del proceso: reanuda lo que quedo en curso o en espera HITL.
  engine.recoverOnStart();

  const app = createHttpApp({ config, repo, engine, provider });
  const server = createServer(app);
  bus.attach(server, repo, (token) => tokenAuthorized(config, token));

  const close = async (): Promise<void> => {
    engine.stop();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await new Promise((resolve) => setTimeout(resolve, 60));
    db.close();
  };

  return { server, db, repo, engine, provider, bus, close };
}
