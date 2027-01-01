import type { Server } from "node:http";
import { WebSocketServer, type WebSocket } from "ws";
import type { ClientMessage, ServerEvent } from "@mission/shared";
import type { Repository } from "../persistence/repository.js";

interface ClientState {
  missionId?: string;
}

/**
 * Bus de eventos + servidor WS en /ws.
 * - Al conectar: envia `snapshot` y, si viene ?missionId=&afterSeq=, el replay.
 * - Acepta {type:"replay.request"} para rehidratar tras reconexion (dedupe por seq en cliente).
 * - Cada fila de audit_events se reemite como {type:"log"} en vivo.
 */
export class EventBus {
  private clients = new Map<WebSocket, ClientState>();

  attach(
    httpServer: Server,
    repo: Repository,
    authorize?: (token: string | null) => boolean,
  ): WebSocketServer {
    const wss = new WebSocketServer({ noServer: true });

    httpServer.on("upgrade", (req, socket, head) => {
      const url = new URL(req.url ?? "/ws", "http://localhost");
      if (url.pathname !== "/ws") {
        socket.destroy();
        return;
      }
      // Los navegadores no pueden enviar cabeceras en WS: token por query (?token=).
      if (authorize && !authorize(url.searchParams.get("token"))) {
        socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
        socket.destroy();
        return;
      }
      wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws, req));
    });

    repo.onAudit((event) => {
      this.broadcast({ type: "log", seq: event.seq, event }, event.missionId ?? undefined);
    });

    wss.on("connection", (ws: WebSocket, req) => {
      const url = new URL(req.url ?? "/ws", "http://localhost");
      const missionId = url.searchParams.get("missionId") ?? undefined;
      const afterSeqParam = url.searchParams.get("afterSeq");
      const state: ClientState = missionId ? { missionId } : {};
      this.clients.set(ws, state);

      const snapshotSeq = repo.listAudit({ limit: 1 }).at(-1)?.seq ?? 0;
      this.send(ws, {
        type: "snapshot",
        seq: snapshotSeq,
        missions: repo.listMissions({ limit: 100 }),
        pendingApprovals: repo.listApprovals({ status: "PENDING" }),
      });

      const afterSeq = afterSeqParam ? Number(afterSeqParam) : undefined;
      if (missionId || afterSeq !== undefined) {
        this.send(ws, {
          type: "replay",
          events: repo.listAudit({ missionId, afterSeq, limit: 1000 }),
        });
      }

      ws.on("message", (raw) => {
        let msg: ClientMessage;
        try {
          msg = JSON.parse(String(raw)) as ClientMessage;
        } catch {
          this.send(ws, { type: "error", seq: 0, message: "Mensaje no es JSON valido" });
          return;
        }
        switch (msg.type) {
          case "ping":
            this.send(ws, { type: "pong", seq: snapshotSeq });
            break;
          case "subscribe":
            state.missionId = msg.missionId;
            break;
          case "replay.request":
            this.send(ws, {
              type: "replay",
              events: repo.listAudit({ missionId: msg.missionId, afterSeq: msg.afterSeq, limit: 1000 }),
            });
            break;
          default:
            this.send(ws, { type: "error", seq: 0, message: "Tipo de mensaje desconocido" });
        }
      });

      ws.on("close", () => this.clients.delete(ws));
      ws.on("error", () => this.clients.delete(ws));
    });

    return wss;
  }

  broadcast(event: ServerEvent, missionId?: string): void {
    for (const [ws, state] of this.clients) {
      if (missionId && state.missionId && state.missionId !== missionId) continue;
      this.send(ws, event);
    }
  }

  private send(ws: WebSocket, event: ServerEvent): void {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(event));
  }
}
