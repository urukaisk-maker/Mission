import { useCallback, useEffect, useRef, useState } from "react";
import {
  Crosshair, KeyRound, LogOut, Pause, Play, Rocket, RotateCcw, Square, Wallet, X,
} from "lucide-react";
import type {
  Agent, Approval, AuditEvent, AuthMe, Mission, MissionDetail, Scenario, ServerEvent, Stats,
} from "@mission/shared";
import { api, storedToken, TOKEN_KEY } from "./api.js";
import { useMissionSocket, type WsStatus } from "./ws.js";
import { AgentPanel } from "./components/AgentPanel.js";
import { ApprovalsPanel } from "./components/ApprovalsPanel.js";
import { TelemetryFeed } from "./components/TelemetryFeed.js";
import { StepTimeline } from "./components/StepTimeline.js";
import { MissionBadge, MISSION_STATUS_LABELS, RISK_LABELS, SCENARIO_LABELS, fmtUsd } from "./components/ui.js";

const SCENARIOS: Array<{ id: Scenario; label: string; hint: string }> = [
  { id: "happy", label: "Camino feliz", hint: "fetch_docs + calc_metric + draft_email, sin aprobaciones (agente no-ALTO)." },
  { id: "high_approval", label: "Aprobación de herramienta ALTA", hint: "Incluye write_ticket (riesgo ALTO): la misión se pausa hasta que apruebes o rechaces." },
  { id: "cost_spike", label: "Coste elevado", hint: "draft_email supera el umbral de coste y exige aprobacion." },
  { id: "failure", label: "Fallo inyectado", hint: "calc_metric falla (mock determinista): la misión termina FALLIDA." },
];

const EXAMPLES: Array<{ label: string; objective: string; scenario: Scenario }> = [
  { label: "Release v2", objective: "Preparar la release de la version 2 y abrir el ticket de seguimiento", scenario: "high_approval" },
  { label: "KPI soporte", objective: "Calcular metricas KPI de conversion del equipo de soporte", scenario: "happy" },
  { label: "Correo cliente", objective: "Redactar correo de seguimiento para un cliente de soporte", scenario: "cost_spike" },
];

export default function App() {
  const [agents, setAgents] = useState<Agent[]>([]);
  const [missions, setMissions] = useState<Mission[]>([]);
  const [pendingApprovals, setPendingApprovals] = useState<Approval[]>([]);
  const [stats, setStats] = useState<Stats | null>(null);
  const [detail, setDetail] = useState<MissionDetail | null>(null);
  const [logs, setLogs] = useState<AuditEvent[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [authMe, setAuthMe] = useState<AuthMe | null>(null);
  const [hasToken, setHasToken] = useState<boolean>(() => storedToken() !== null);
  const canWrite = !authMe?.enabled || authMe.role === "operator";

  const [selectedAgentId, setSelectedAgentId] = useState<string | null>(null);
  const [selectedMissionId, setSelectedMissionId] = useState<string | null>(null);
  const [objective, setObjective] = useState("");
  const [scenario, setScenario] = useState<Scenario>("happy");
  const [missionQuery, setMissionQuery] = useState("");
  const [missionStatusFilter, setMissionStatusFilter] = useState<string>("");

  const lastSeqRef = useRef(0);
  const seenSeqRef = useRef<Set<number>>(new Set());
  const selectedMissionRef = useRef<string | null>(null);
  selectedMissionRef.current = selectedMissionId;

  const showError = (err: unknown): void => {
    setError(err instanceof Error ? err.message : String(err));
  };

  /* ---------------- refrescos REST ---------------- */

  const refreshAgents = useCallback(async () => {
    const list = await api.listAgents();
    setAgents(list);
    setSelectedAgentId((cur) => cur ?? list[0]?.id ?? null);
  }, []);

  const refreshMissions = useCallback(async () => {
    setMissions(await api.listMissions());
  }, []);

  const refreshApprovals = useCallback(async () => {
    setPendingApprovals(await api.listPendingApprovals());
  }, []);

  const refreshStats = useCallback(async () => {
    setStats(await api.stats());
  }, []);

  const loadAuth = useCallback(async () => {
    try {
      setAuthMe(await api.me());
    } catch {
      // 401 (sin token con AUTH_ENABLED) o API caida: tratamos como sin acceso.
      setAuthMe({ enabled: true, role: "anonymous" });
    }
  }, []);

  const refreshDetail = useCallback(async (id: string) => {
    const d = await api.getMission(id);
    if (selectedMissionRef.current === id) setDetail(d);
    return d;
  }, []);

  const mergeAudit = useCallback((events: AuditEvent[]) => {
    const fresh = events.filter((e) => !seenSeqRef.current.has(e.seq));
    if (fresh.length === 0) return;
    for (const e of fresh) {
      seenSeqRef.current.add(e.seq);
      if (e.seq > lastSeqRef.current) lastSeqRef.current = e.seq;
    }
    setLogs((prev) => [...prev, ...fresh].sort((a, b) => a.seq - b.seq).slice(-600));
  }, []);

  /* ---------------- WebSocket ---------------- */

  const onWsEvent = useCallback((ev: ServerEvent) => {
    switch (ev.type) {
      case "snapshot":
        setMissions(ev.missions);
        setPendingApprovals(ev.pendingApprovals);
        if (ev.seq > lastSeqRef.current) lastSeqRef.current = ev.seq;
        void refreshStats().catch(() => undefined);
        break;
      case "mission.updated":
        setMissions((prev) => {
          const exists = prev.some((m) => m.id === ev.mission.id);
          const next = exists ? prev.map((m) => (m.id === ev.mission.id ? ev.mission : m)) : [ev.mission, ...prev];
          return next;
        });
        setDetail((d) => (d && d.id === ev.mission.id ? { ...d, ...ev.mission } : d));
        void refreshStats().catch(() => undefined);
        break;
      case "step.updated":
        setDetail((d) => {
          if (!d || d.id !== ev.step.missionId) return d;
          const steps = d.steps.some((s) => s.id === ev.step.id)
            ? d.steps.map((s) => (s.id === ev.step.id ? ev.step : s))
            : [...d.steps, ev.step].sort((a, b) => a.idx - b.idx);
          return { ...d, steps };
        });
        break;
      case "approval.requested":
        void refreshApprovals().catch(() => undefined);
        break;
      case "approval.decided":
        void refreshApprovals().catch(() => undefined);
        if (selectedMissionRef.current === ev.approval.missionId) {
          void refreshDetail(selectedMissionRef.current).catch(() => undefined);
        }
        break;
      case "log":
        mergeAudit([ev.event]);
        break;
      case "replay":
        mergeAudit(ev.events);
        break;
      case "error":
        setError(ev.message);
        break;
      case "pong":
        break;
    }
    // refreshApprovals / refreshDetail / refreshStats / mergeAudit son estables (useCallback sin deps cambiantes)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mergeAudit]);

  const { status: wsStatus, requestReplay, subscribe } = useMissionSocket({
    onEvent: onWsEvent,
    lastSeqRef,
    selectedMissionId,
  });

  /* ---------------- carga inicial ---------------- */

  useEffect(() => {
    void loadAuth();
    void (async () => {
      try {
        await Promise.all([refreshAgents(), refreshMissions(), refreshApprovals(), refreshStats()]);
      } catch (err) {
        showError(err);
      }
    })();
  }, [loadAuth, refreshAgents, refreshApprovals, refreshMissions, refreshStats]);

  // Fallback por polling solo si el WS no esta vivo (p. ej. proxy sin upgrade).
  useEffect(() => {
    if (wsStatus === "live") return;
    const timer = window.setInterval(() => {
      void refreshMissions().catch(() => undefined);
      void refreshApprovals().catch(() => undefined);
      const id = selectedMissionRef.current;
      if (id) void refreshDetail(id).catch(() => undefined);
    }, 3000);
    return () => window.clearInterval(timer);
  }, [wsStatus, refreshApprovals, refreshDetail, refreshMissions]);

  /* ---------------- acciones ---------------- */

  const selectMission = (id: string): void => {
    setSelectedMissionId(id);
    subscribe(id);
    void api.getMission(id).then((d) => setDetail(d)).catch(showError);
    void api.getAudit(id).then(mergeAudit).catch(() => undefined);
  };

  const launch = async (): Promise<void> => {
    if (!selectedAgentId || objective.trim().length < 3) return;
    setBusy(true);
    setError(null);
    try {
      const created = await api.createMission({ agentId: selectedAgentId, objective: objective.trim(), scenario });
      setMissions((prev) => [created, ...prev.filter((m) => m.id !== created.id)]);
      setSelectedMissionId(created.id);
      subscribe(created.id);
      setDetail(created);
      setObjective("");
    } catch (err) {
      showError(err);
    } finally {
      setBusy(false);
    }
  };

  const runMissionAction = async (action: "pause" | "resume" | "cancel"): Promise<void> => {
    if (!detail) return;
    setBusy(true);
    setError(null);
    try {
      if (action === "pause") await api.pauseMission(detail.id);
      else if (action === "resume") await api.resumeMission(detail.id);
      else await api.cancelMission(detail.id);
      await Promise.all([refreshDetail(detail.id), refreshMissions(), refreshApprovals()]);
    } catch (err) {
      showError(err);
    } finally {
      setBusy(false);
    }
  };

  const decide = async (id: string, decision: "APPROVE" | "REJECT", comment: string): Promise<void> => {
    setError(null);
    try {
      await api.decideApproval(id, { decision, comment: comment.trim() || undefined, decidedBy: "operador" });
      await refreshApprovals();
      const missionId = selectedMissionRef.current;
      if (missionId) await refreshDetail(missionId);
      await refreshMissions();
    } catch (err) {
      showError(err);
    }
  };

  const exportAudit = async (): Promise<void> => {
    if (!selectedMissionId) return;
    try {
      const events = await api.getAudit(selectedMissionId);
      const blob = new Blob([JSON.stringify(events, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `auditoria-${selectedMissionId}.json`;
      link.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      showError(err);
    }
  };

  const filteredMissions = missions.filter((m) => {
    if (missionStatusFilter && m.status !== missionStatusFilter) return false;
    const q = missionQuery.trim().toLowerCase();
    return !q || m.title.toLowerCase().includes(q) || m.objective.toLowerCase().includes(q);
  });

  const saveToken = (): void => {
    const token = window.prompt("Pega tu token de operador o de auditor:");
    if (token && token.trim()) {
      window.localStorage.setItem(TOKEN_KEY, token.trim());
      window.location.reload();
    }
  };

  const clearToken = (): void => {
    window.localStorage.removeItem(TOKEN_KEY);
    window.location.reload();
  };

  const terminal = detail ? ["COMPLETED", "FAILED", "CANCELLED"].includes(detail.status) : true;
  const visibleLogs = selectedMissionId
    ? logs.filter((e) => e.missionId === selectedMissionId || e.missionId === null)
    : logs;

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <Crosshair size={22} />
          <div>
            <h1>Agent Mission Control</h1>
            <p className="muted small">Lanza, monitoriza, pausa y aprueba misiones de agentes IA</p>
          </div>
        </div>
        <div className="topbar-stats">
          <span className={`ws-dot ${wsStatus}`} title="Estado del WebSocket" />
          <span className="small">{wsStatus === "live" ? "WS en vivo" : "WS reconectando…"}</span>
          <span className="chip">proveedor: <strong>{stats?.provider ?? "mock"}</strong></span>
          <span className="chip"><Wallet size={13} /> {fmtUsd(stats?.totalCostUsd ?? 0)} · {stats?.totalTokens ?? 0} tok</span>
          <span className={`chip ${pendingApprovals.length ? "chip-warn" : ""}`}>
            aprobaciones: <strong>{pendingApprovals.length}</strong>
          </span>
          {authMe?.enabled && authMe.role === "auditor" && (
            <span className="chip role-chip">auditor · solo lectura</span>
          )}
          {hasToken ? (
            <button className="btn btn-ghost btn-sm" onClick={clearToken} title="Borrar el token guardado">
              <LogOut size={13} /> Salir
            </button>
          ) : (
            <button className="btn btn-ghost btn-sm" onClick={saveToken} title="Guardar token de acceso (operador/auditor)">
              <KeyRound size={13} /> Acceso
            </button>
          )}
        </div>
      </header>

      {error && (
        <div className="error-banner" role="alert">
          <span>{error}</span>
          <button className="icon-btn" onClick={() => setError(null)}><X size={15} /></button>
        </div>
      )}

      <main className="layout">
        <aside className="col-left">
          <AgentPanel
            agents={agents}
            selectedAgentId={selectedAgentId}
            onSelect={setSelectedAgentId}
            busy={busy}
            readOnly={!canWrite}
            onCreate={async (input) => {
              setBusy(true);
              try { const a = await api.createAgent(input); await refreshAgents(); setSelectedAgentId(a.id); }
              catch (err) { showError(err); } finally { setBusy(false); }
            }}
            onUpdate={async (id, input) => {
              setBusy(true);
              try { await api.updateAgent(id, input); await refreshAgents(); }
              catch (err) { showError(err); } finally { setBusy(false); }
            }}
            onDelete={async (id) => {
              setBusy(true);
              try {
                await api.deleteAgent(id);
                await refreshAgents();
                if (selectedAgentId === id) setSelectedAgentId(null);
              } catch (err) { showError(err); } finally { setBusy(false); }
            }}
          />

          <section className="card">
            <header className="card-head"><h2><Rocket size={16} /> Lanzar mision</h2></header>
            <div className="example-row">
              {EXAMPLES.map((ex) => (
                <button
                  key={ex.label}
                  className="btn btn-ghost btn-sm"
                  onClick={() => { setObjective(ex.objective); setScenario(ex.scenario); }}
                >
                  {ex.label}
                </button>
              ))}
            </div>
            <label className="field">
              Agente
              <select value={selectedAgentId ?? ""} onChange={(e) => setSelectedAgentId(e.target.value || null)}>
                {agents.map((a) => (
                  <option key={a.id} value={a.id}>{a.name} · {a.role} · riesgo {RISK_LABELS[a.riskLevel]}</option>
                ))}
              </select>
            </label>
            <label className="field">
              Objetivo
              <textarea
                rows={3}
                placeholder="Ej: Preparar la release de la version 2 y abrir su ticket"
                value={objective}
                onChange={(e) => setObjective(e.target.value)}
              />
            </label>
            <label className="field">
              Escenario (proveedor mock)
              <select value={scenario} onChange={(e) => setScenario(e.target.value as Scenario)}>
                {SCENARIOS.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
              </select>
            </label>
            <p className="muted small">{SCENARIOS.find((s) => s.id === scenario)?.hint}</p>
            <button
              className="btn btn-primary btn-block"
              disabled={busy || !canWrite || !selectedAgentId || objective.trim().length < 3}
              title={!canWrite ? "Tu rol es de solo lectura (auditor) o falta el token de operador" : undefined}
              onClick={() => void launch()}
            >
              <Play size={15} /> Lanzar mision
            </button>
          </section>

          <section className="card missions-card">
            <header className="card-head"><h2>Misiones</h2><span className="muted small">{filteredMissions.length}/{missions.length}</span></header>
            <div className="mission-filters">
              <input
                placeholder="Buscar por titulo u objetivo..."
                value={missionQuery}
                onChange={(e) => setMissionQuery(e.target.value)}
              />
              <select value={missionStatusFilter} onChange={(e) => setMissionStatusFilter(e.target.value)}>
                <option value="">Todos los estados</option>
                {(Object.keys(MISSION_STATUS_LABELS) as Array<keyof typeof MISSION_STATUS_LABELS>).map((s) => (
                  <option key={s} value={s}>{MISSION_STATUS_LABELS[s]}</option>
                ))}
              </select>
            </div>
            <ul className="mission-list">
              {filteredMissions.map((m) => (
                <li
                  key={m.id}
                  className={`mission-item ${selectedMissionId === m.id ? "selected" : ""}`}
                  onClick={() => selectMission(m.id)}
                >
                  <div className="mission-item-top">
                    <strong title={m.objective}>{m.title}</strong>
                    <MissionBadge status={m.status} />
                  </div>
                  <div className="muted small">
                    {m.provider} · {m.totalTokens} tok · {fmtUsd(m.totalCostUsd)} · {SCENARIO_LABELS[m.scenario]}
                  </div>
                </li>
              ))}
              {filteredMissions.length === 0 && (
                <li className="muted">{missions.length === 0 ? "Sin misiones todavia." : "Ninguna mision coincide con el filtro."}</li>
              )}
            </ul>
          </section>
        </aside>

        <section className="col-center">
          {detail ? (
            <>
              <div className="card mission-head">
                <div>
                  <div className="mission-head-top">
                    <h2>{detail.title}</h2>
                    <MissionBadge status={detail.status} />
                  </div>
                  <p className="muted objective">{detail.objective}</p>
                  <p className="muted small">
                    escenario <strong>{SCENARIO_LABELS[detail.scenario]}</strong> · proveedor <strong>{detail.provider}</strong> ·
                    tokens <strong>{detail.totalTokens}</strong> · coste <strong>{fmtUsd(detail.totalCostUsd)}</strong>
                    {detail.error ? <> · <span className="text-bad">{detail.error}</span></> : null}
                  </p>
                </div>
                <div className="mission-controls">
                  <button
                    className="btn btn-ghost"
                    disabled={busy || !canWrite || !(detail.status === "RUNNING" || detail.status === "QUEUED")}
                    title={detail.status === "WAITING_APPROVAL" ? "Esperando aprobación no se puede pausar: aprueba o cancela" : "Pausar misión"}
                    onClick={() => void runMissionAction("pause")}
                  >
                    <Pause size={15} /> Pausar
                  </button>
                  <button
                    className="btn btn-ghost"
                    disabled={busy || !canWrite || detail.status !== "PAUSED"}
                    onClick={() => void runMissionAction("resume")}
                  >
                    <RotateCcw size={15} /> Reanudar
                  </button>
                  <button
                    className="btn btn-reject"
                    disabled={busy || !canWrite || terminal}
                    onClick={() => { if (window.confirm("¿Cancelar (kill) esta mision?")) void runMissionAction("cancel"); }}
                  >
                    <Square size={15} /> Detener
                  </button>
                </div>
              </div>

              <div className="card">
                <header className="card-head"><h2>Ejecucion</h2></header>
                <StepTimeline mission={detail} />
              </div>
            </>
          ) : (
            <div className="card empty-state">
              <Crosshair size={34} />
              <h2>Sin mision seleccionada</h2>
              <p className="muted">
                Lanza una mision con el panel de la izquierda o selecciona una de la lista.
                Prueba el escenario <strong>Aprobacion HIGH</strong> para ver la pausa HITL en vivo.
              </p>
            </div>
          )}
        </section>

        <aside className="col-right">
          <ApprovalsPanel
            approvals={pendingApprovals}
            missions={missions}
            onDecide={decide}
            onSelectMission={selectMission}
            readOnly={!canWrite}
            approvalTtlMinutes={stats?.approvalTtlMinutes ?? 0}
          />
          <TelemetryFeed
            events={visibleLogs}
            selectedMissionId={selectedMissionId}
            onExport={() => void exportAudit()}
            onReplay={() => {
              if (selectedMissionId) {
                void api.getAudit(selectedMissionId).then(mergeAudit).catch(showError);
              }
              requestReplay(selectedMissionId ?? undefined);
            }}
          />
        </aside>
      </main>
    </div>
  );
}

export type { WsStatus };
