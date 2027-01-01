import { loadConfig } from "./config.js";
import { openDatabase } from "./db/client.js";
import { Repository } from "./persistence/repository.js";

const config = loadConfig();
const db = openDatabase(config.databasePath);
const repo = new Repository(db);
const created = repo.seedIfEmpty();
console.log(`[seed] ${created} agente(s) creados (total: ${repo.listAgents().length})`);
for (const a of repo.listAgents()) {
  console.log(`  - ${a.name} [${a.riskLevel}] tools=${a.tools.join(",")}`);
}
db.close();
