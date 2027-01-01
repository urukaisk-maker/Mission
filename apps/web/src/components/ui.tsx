import type { MissionStatus, RiskLevel, Scenario, StepStatus } from "@mission/shared";

/** Etiquetas en espanol para la interfaz (los valores internos siguen siendo los codigos de la API). */
export const MISSION_STATUS_LABELS: Record<MissionStatus, string> = {
  QUEUED: "EN COLA",
  RUNNING: "EN EJECUCIÓN",
  WAITING_APPROVAL: "ESPERANDO APROBACIÓN",
  PAUSED: "PAUSADA",
  COMPLETED: "COMPLETADA",
  FAILED: "FALLIDA",
  CANCELLED: "CANCELADA",
};

export const STEP_STATUS_LABELS: Record<StepStatus, string> = {
  ...MISSION_STATUS_LABELS,
  SKIPPED: "OMITIDO",
};

export const RISK_LABELS: Record<RiskLevel, string> = {
  LOW: "BAJO",
  MEDIUM: "MEDIO",
  HIGH: "ALTO",
};

export const SCENARIO_LABELS: Record<Scenario, string> = {
  happy: "Camino feliz",
  high_approval: "Aprobación de herramienta ALTA",
  cost_spike: "Coste elevado",
  failure: "Fallo inyectado",
};

export function fmtUsd(v: number): string {
  return `$${v.toFixed(4)}`;
}

export function fmtTime(iso: string | null): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleTimeString([], { hour12: false });
}

const missionColors: Record<MissionStatus, string> = {
  QUEUED: "st-queued",
  RUNNING: "st-running",
  WAITING_APPROVAL: "st-waiting",
  PAUSED: "st-paused",
  COMPLETED: "st-completed",
  FAILED: "st-failed",
  CANCELLED: "st-cancelled",
};

export function MissionBadge({ status }: { status: MissionStatus }) {
  return <span className={`badge ${missionColors[status]}`}>{MISSION_STATUS_LABELS[status]}</span>;
}

const stepColors: Record<StepStatus, string> = {
  QUEUED: "st-queued",
  RUNNING: "st-running",
  WAITING_APPROVAL: "st-waiting",
  PAUSED: "st-paused",
  COMPLETED: "st-completed",
  FAILED: "st-failed",
  CANCELLED: "st-cancelled",
  SKIPPED: "st-cancelled",
};

export function StepBadge({ status }: { status: StepStatus }) {
  return <span className={`badge ${stepColors[status]}`}>{STEP_STATUS_LABELS[status]}</span>;
}

export function RiskBadge({ risk }: { risk: RiskLevel }) {
  return <span className={`badge risk-${risk.toLowerCase()}`}>{RISK_LABELS[risk]}</span>;
}
