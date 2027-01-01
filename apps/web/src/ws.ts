import { useEffect, useRef, useState } from "react";
import type { ClientMessage, ServerEvent } from "@mission/shared";

export type WsStatus = "connecting" | "live" | "reconnecting";

function wsUrl(missionId: string | null, afterSeq: number): string {
  const configured = import.meta.env.VITE_WS_URL as string | undefined;
  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  const base = configured ?? `${proto}//${window.location.host}/ws`;
  const url = new URL(base);
  if (missionId) url.searchParams.set("missionId", missionId);
  if (afterSeq > 0) url.searchParams.set("afterSeq", String(afterSeq));
  // Con AUTH_ENABLED el WS se autentica por query (el navegador no manda cabeceras).
  const token = window.localStorage.getItem("mission-control-token");
  if (token) url.searchParams.set("token", token);
  return url.toString();
}

/**
 * WebSocket con reconexion automatica (backoff exponencial, max 5s).
 * Al reconectar envia replay.request con el ultimo seq visto: el servidor
 * reenvia solo los eventos perdidos (el cliente deduplica por seq).
 */
export function useMissionSocket(opts: {
  onEvent: (event: ServerEvent) => void;
  lastSeqRef: React.MutableRefObject<number>;
  selectedMissionId: string | null;
}) {
  const [status, setStatus] = useState<WsStatus>("connecting");
  const socketRef = useRef<WebSocket | null>(null);
  const handlerRef = useRef(opts.onEvent);
  handlerRef.current = opts.onEvent;
  const missionRef = useRef(opts.selectedMissionId);
  missionRef.current = opts.selectedMissionId;

  useEffect(() => {
    let closed = false;
    let attempt = 0;
    let timer: number | undefined;

    const connect = (): void => {
      if (closed) return;
      setStatus(attempt === 0 ? "connecting" : "reconnecting");
      const ws = new WebSocket(wsUrl(missionRef.current, opts.lastSeqRef.current));
      socketRef.current = ws;

      ws.onopen = () => {
        attempt = 0;
        setStatus("live");
        const events: ClientMessage[] = [
          ...(missionRef.current ? [{ type: "subscribe", missionId: missionRef.current } as ClientMessage] : []),
          { type: "replay.request", missionId: missionRef.current ?? undefined, afterSeq: opts.lastSeqRef.current },
        ];
        for (const e of events) ws.send(JSON.stringify(e));
      };

      ws.onmessage = (msg) => {
        try {
          handlerRef.current(JSON.parse(String(msg.data)) as ServerEvent);
        } catch {
          /* mensaje no-JSON: ignorar */
        }
      };

      ws.onclose = () => {
        socketRef.current = null;
        if (closed) return;
        setStatus("reconnecting");
        const delay = Math.min(500 * 2 ** attempt, 5000);
        attempt += 1;
        timer = window.setTimeout(connect, delay);
      };

      ws.onerror = () => ws.close();
    };

    connect();
    return () => {
      closed = true;
      if (timer !== undefined) window.clearTimeout(timer);
      socketRef.current?.close();
      socketRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const requestReplay = (missionId?: string): void => {
    const ws = socketRef.current;
    if (ws?.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: "replay.request", missionId, afterSeq: 0 } satisfies ClientMessage));
    }
  };

  const subscribe = (missionId: string | null): void => {
    const ws = socketRef.current;
    if (ws?.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: "subscribe", missionId: missionId ?? undefined } satisfies ClientMessage));
    }
  };

  return { status, requestReplay, subscribe };
}
