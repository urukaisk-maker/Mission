# Agent Mission Control

Centro de mando para lanzar, monitorizar, pausar, auditar y aprobar
(**human-in-the-loop**) flujos de agentes IA, con trazabilidad de pasos,
latencia y coste estimado. MVP con proveedor `mock` determinista por
defecto (sin API keys) y adaptador OpenRouter/HTTP enchufable.

```
┌────────────┐   /api + /ws (proxy Vite)   ┌──────────────────────────────────┐
│  React UI  │ ──────────────────────────▶ │  API (Express + ws + Zod)        │
│ apps/web   │ ◀── eventos WS en vivo ──── │  ├─ runner/engine (cola, HITL)   │
└────────────┘                             │  ├─ providers: mock | openrouter│
                                           │  ├─ persistence: SQLite         │
                                           │  └─ auditoria inmutable         │
                                           └──────────────┬───────────────────┘
                                                          ▼
                                              mission.db (SQLite, WAL)
```

## Puesta en marcha (local)

Requisito: **Node.js ≥ 22** (usa `node:sqlite` integrado; no requiere
dependencias nativas ni Docker/Bun).

```bash
git clone <este-repo> && cd Mission
npm install
cp .env.example .env      # valores por defecto validos tal cual; sin keys externas
npm run dev               # construye @mission/shared y levanta API + Web
```

- Web: http://localhost:5173
- API: http://localhost:4000 (`GET /health` para comprobar)

Comandos utiles:

| Comando | Que hace |
|---|---|
| `npm run dev` | API (tsx watch, :4000) + Web (Vite, :5173) en paralelo |
| `npm run dev:api` / `npm run dev:web` | Solo uno de los dos |
| `npm test` | Tests del ciclo de vida (node:test, BD en memoria) |
| `npm run build` | Build de `shared` + build de produccion de la web (`apps/web/dist`) |
| `npm run seed` | Crea los 3 agentes de ejemplo si la BD esta vacia (tambien ocurre al arrancar con `SEED_ON_START=true`) |
| `docker compose up --build` | Alternativa con Docker (web :5173, API :4000, volumen para la BD) |

### Primer uso

1. En **Agentes** vienen sembrados: *Ops Analyst* (`MEDIUM`, las 4
   herramientas), *Support Writer* (`LOW`, `fetch_docs`+`draft_email`) y
   *Release Manager* (`HIGH`, sin `draft_email`). Puedes crear/editar/eliminar
   (no se puede borrar un agente con misiones: `409`).
2. En **Lanzar mision** elige agente, escribe un objetivo y un escenario.
   Botones rapidos: *Release v2* (aprobacion HIGH), *KPI soporte* (happy),
   *Correo cliente* (coste elevado).
3. Observa la linea de tiempo y la telemetria en vivo. Cuando un paso
   `write_ticket` (HIGH) o un coste alto lo exija, la mision pasa a
   `WAITING_APPROVAL` y aparece en la cola de aprobaciones: **APPROVE** la
   deja continuar; **REJECT** (con comentario) falla paso y mision.
4. Controles por mision: **Pausar** / **Reanudar** / **Kill**. La ejecucion
   se puede ver como linea de tiempo o como **grafo** horizontal, la lista
   de misiones se puede filtrar por texto/estado y la auditoria de la
   mision seleccionada se puede **exportar en JSON** desde telemetria.

## Modelo de datos (SQLite, `apps/api/src/db/client.ts`)

Migraciones idempotentes (`PRAGMA user_version`). Sin ORM: SQL parametrizado
en `apps/api/src/persistence/repository.ts`.

| Tabla | Campos clave |
|---|---|
| `agents` | `id, name, role, description, instructions, tools_json, risk_level (LOW/MEDIUM/HIGH), created_at, updated_at` |
| `missions` | `id, agent_id FK, title, objective, scenario, status, provider, error, total_tokens, total_cost_usd, started/finished_at` |
| `steps` | `id, mission_id FK, agent_id, idx, title, tool, tool_input_json, status, risk_level, estimated_cost_usd, requires_approval, approval_reason, tokens_in/out, cost_usd, latency_ms, output, error, UNIQUE(mission_id, idx)` |
| `approvals` | `id, mission_id FK, step_id FK, tool, reason, estimated_cost_usd, status (PENDING/APPROVED/REJECTED), comment, decided_by, decided_at` |
| `audit_events` | `seq PK AUTOINCREMENT, mission_id, step_id, agent_id, actor (system/engine/agent/user), type, message, payload_json, created_at` — **inmutable**: la API solo inserta y lee |

**Atomicidad:** toda transicion de mision/paso/aprobacion y su fila de
auditoria se escriben en una sola transaccion `BEGIN IMMEDIATE`
(`Repository.tx`). Ej.: decidir `REJECT` actualiza aprobacion + paso
`FAILED` + mision `FAILED` + 3 filas de auditoria, o nada.

Estados de mision: `QUEUED → RUNNING → (WAITING_APPROVAL | PAUSED) →
COMPLETED | FAILED | CANCELLED`. Pasos: los mismos + `SKIPPED`.

## Politica HITL (cuando se pausa para aprobar)

Un paso requiere aprobacion si **cualquiera** de:

1. La herramienta es de riesgo `HIGH` (`write_ticket`).
2. Su coste estimado supera `APPROVAL_COST_THRESHOLD_USD` (def. `0.05`).
3. Agente `HIGH` + herramienta `MEDIUM` (`draft_email`).

La compuerta se evalua **antes** de ejecutar la herramienta. En
`WAITING_APPROVAL` no se puede pausar (`409`): aprueba, rechaza o cancela.
Al rechazar, mision y paso quedan `FAILED` con el comentario del operador.

## Proveedores

- **`mock`** (defecto): planificacion y ejecucion deterministas (semilla =
  hash de agente+escenario+objetivo). Escenarios: `happy`,
  `high_approval`, `cost_spike`, `failure`. Si el objetivo contiene
  `__FAIL__`, `calc_metric` falla igualmente. El plan respeta las
  herramientas permitidas del agente (nunca inventa un permiso).
- **`openrouter`**: `PROVIDER=openrouter` + `OPENROUTER_API_KEY`. Pide al
  LLM un plan JSON (validado con Zod y filtrado por herramientas
  permitidas) y la salida de cada paso. Ante cualquier fallo (sin key,
  timeout 15 s, JSON invalido) **cae al mock** y lo registra en consola.
  Las herramientas siguen siendo simulaciones locales seguras en ambos
  casos: ningun agente ejecuta comandos del sistema ni codigo arbitrario.

Herramientas seguras: `fetch_docs` (LOW, KB local), `calc_metric` (LOW,
metrica determinista), `draft_email` (MEDIUM, borrador no enviado),
`write_ticket` (HIGH, ticket `SIM-####` sin efecto externo).

## API HTTP

| Metodo / ruta | Descripcion |
|---|---|
| `GET /health` | `{status, provider, uptimeS}` |
| `GET/POST /api/agents`, `GET/PUT/DELETE /api/agents/:id` | CRUD de agentes (`DELETE` → `409` si tiene misiones) |
| `GET/POST /api/missions` | Listar (filtros `?status=&agentId=`) / lanzar (devuelve detalle con pasos) |
| `GET /api/missions/:id` | Detalle: mision + pasos + aprobaciones |
| `POST /api/missions/:id/pause` · `/resume` · `/cancel` | Controles de operador (`409` si el estado no lo permite) |
| `GET /api/missions/:id/steps` · `/audit?afterSeq=&limit=` · `/approvals` | Subrecursos |
| `GET /api/approvals?status=PENDING` | Cola global de aprobaciones |
| `POST /api/approvals/:id/decide` | `{decision: APPROVE\|REJECT, comment?, decidedBy?}` (`409` si ya decidida) |
| `GET /api/stats` | Totales y contadores |

Errores: `{error:{code,message,details?}}` — `400` validacion Zod,
`404` no encontrado, `409` conflicto de estado, `500` interno.
Un `POST /api/missions` crea la mision en `QUEUED` con sus pasos ya
planificados y devuelve `201` con el detalle; la ejecucion es asincrona.

## Protocolo WebSocket (`/ws`)

Conexion: `ws://<host>/ws` (acepta `?missionId=&afterSeq=` para replay
inicial). Al conectar, el servidor envia `snapshot`.

**Servidor → cliente** (todos llevan `seq` global monotono):

| Tipo | Contenido |
|---|---|
| `snapshot` | `{seq, missions[], pendingApprovals[]}` |
| `mission.updated` / `step.updated` | Entidad actualizada |
| `approval.requested` / `approval.decided` | Aprobacion creada/decidida |
| `log` | Fila de `audit_events` en vivo (misma fuente que el replay REST) |
| `replay` | `{events: AuditEvent[]}` — respuesta a `replay.request` |
| `pong` / `error` | |

**Cliente → servidor**: `{type:"ping"}`,
`{type:"subscribe", missionId?}` (filtra emisiones a esa mision),
`{type:"replay.request", missionId?, afterSeq?}` (eventos con
`seq > afterSeq`).

La web reconecta sola con backoff exponencial (0,5 s → 5 s) y al
reconectar pide `replay.request` con el ultimo `seq` visto; el cliente
deduplica por `seq`. El boton **Replay** de telemetria re-pide la
auditoria completa de la mision seleccionada.

## Variables de entorno (ver `.env.example`)

| Variable | Defecto | Descripcion |
|---|---|---|
| `PORT` / `HOST` | `4000` / `0.0.0.0` | Escucha de la API |
| `DATABASE_PATH` | `./data/mission.db` | Ruta SQLite (`:memory:` en tests) |
| `PROVIDER` | `mock` | `mock` \| `openrouter` |
| `APPROVAL_COST_THRESHOLD_USD` | `0.05` | Umbral HITL por coste |
| `APPROVAL_TTL_MINUTES` | `30` | Expiración de aprobaciones: sin decisión en ese tiempo, rechazo automático del sistema (`0` = sin expiración) |
| `AUTH_ENABLED` | `false` | Exigir token en `/api` y `/ws` (401 sin token, 403 al escribir con rol auditor) |
| `OPERATOR_TOKEN` / `AUDITOR_TOKEN` | — | `Bearer <token>` (o cabecera `x-api-key`); en WS via `?token=`. En la web: botón **Acceso** |
| `MOCK_STEP_DELAY_MS` | `700` | Pausa simulada por paso (mock) |
| `SEED_ON_START` | `true` | Sembrar agentes si la tabla esta vacia |
| `CORS_ORIGIN` | `*` | Origenes CORS (coma-separados); en local no hace falta por el proxy de Vite |
| `OPENROUTER_API_KEY` / `OPENROUTER_MODEL` / `OPENROUTER_BASE_URL` | — / `openai/gpt-4o-mini` / `https://openrouter.ai/api/v1` | Solo con `PROVIDER=openrouter` |
| `API_PROXY_TARGET` | `http://localhost:4000` | Destino del proxy de Vite (red Docker: `http://api:4000`); variable solo del proceso `web` |
| `VITE_API_URL` / `VITE_WS_URL` | (vacio) | Si se fijan, la web habla directo con esa API/WS sin proxy |

## Tests

```bash
npm test   # 28 tests: ciclo feliz, pausa HITL + APPROVE, REJECT, fallo,
           # cost_spike, pausa/reanudar, kill, CRUD+validacion,
           # auditoria/replay REST y WS, determinismo del mock, politica HITL,
           # recuperacion tras reinicio (RUNNING/WAITING/PAUSED),
           # adaptador OpenRouter con fetch mockeado (parseo, filtros, fallbacks),
           # autenticacion por roles (REST+WS) y expiracion de aprobaciones
```

## Estructura

```
apps/api/src/
  runner/engine.ts        Motor: cola por mision, pausa, kill, compuerta HITL
  providers/              types+politica | mock | openrouter | tools seguras
  routes/http.ts          Express (rutas REST + errores)
  ws/server.ts            EventBus + WebSocket /ws (snapshot y replay)
  persistence/            repository.ts (tx atomicas) + seed-data.ts
  db/client.ts            Esquema SQLite y migraciones
  config.ts / app.ts / index.ts / seed.ts
apps/web/src/
  App.tsx                 Layout 3 columnas y estado global
  ws.ts                   Hook WS con reconexion y replay
  api.ts                  Cliente REST tipado
  components/             AgentPanel, StepTimeline, StepGraph, ApprovalsPanel, TelemetryFeed
packages/shared/src/      Tipos, schemas Zod, TOOL_DEFS y protocolo WS (unica fuente)
```

## Limites conocidos (MVP deliberados)

- **Autenticacion basica opcional:** con `AUTH_ENABLED=true` hay roles
  `OPERATOR_TOKEN` (todo) y `AUDITOR_TOKEN` (solo lectura, 403 al escribir),
  tambien en WS (`?token=`). Es un token compartido sin sesiones/MFA ni
  TLS-termination: suficiente para una LAN/VPN, no para internet tal cual.
  Por defecto desactivada para desarrollo local. Las aprobaciones expiran
  a los `APPROVAL_TTL_MINUTES` si nadie decide (rechazo del sistema).
- **Pausa cooperativa:** pausar en `RUNNING` se aplica tras la herramienta
  en curso (su resultado se descarta y el paso vuelve a cola al reanudar).
  En `WAITING_APPROVAL` la pausa devuelve `409`.
- **Monoproceso:** SQLite + engine en memoria (sin leader election). No
  escalar a multiples replicas compartiendo la misma BD sin rehacer la
  cola como trabajo persistido. Si el proceso se reinicia, las misiones
  en curso o en espera HITL se recuperan solas (evento
  `mission.recovered` en auditoria; las `PAUSED` no se reanudan), con
  re-ejecucion del paso interrumpido (las herramientas son idempotentes).
- **Costes** del mock y del adaptador OpenRouter ($2/1M tokens
  orientativo) son estimaciones para la compuerta HITL, no facturacion.
- `node:sqlite` es experimental en Node 22 (funciona, con aviso en logs).
- La UI recarga el detalle por REST ante eventos WS (ademas de aplicarlos
  incrementalmente) y usa polling de respaldo si el WS no se puede abrir.
