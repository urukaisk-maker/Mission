import type { MissionStatus, RiskLevel, StepStatus } from "@mission/shared";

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
  return <span className={`badge ${missionColors[status]}`}>{status}</span>;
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
  return <span className={`badge ${stepColors[status]}`}>{status}</span>;
}

export function RiskBadge({ risk }: { risk: RiskLevel }) {
  return <span className={`badge risk-${risk.toLowerCase()}`}>{risk}</span>;
}
