import { loadConfig } from "./config.js";
import { createApp } from "./app.js";

const config = loadConfig();
const { server } = createApp(config);

server.listen(config.port, config.host, () => {
  console.log(
    `[api] Agent Mission Control en http://${config.host}:${config.port} provider=${config.providerName} db=${config.databasePath}`,
  );
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
  });
}
