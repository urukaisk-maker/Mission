import type {
  Agent, AgentInput, Approval, ApprovalDecisionInput, AuditEvent, AuthMe, Mission,
  MissionDetail, MissionInput, Stats,
} from "@mission/shared";

const BASE = import.meta.env.VITE_API_URL ?? "";

export const TOKEN_KEY = "mission-control-token";

export function storedToken(): string | null {
  return window.localStorage.getItem(TOKEN_KEY);
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const token = storedToken();
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(`${BASE}${path}`, {
    headers,
    ...init,
  });
  if (res.status === 204) return undefined as T;
  const body: unknown = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = body as { error?: { message?: string } };
    throw new Error(err.error?.message ?? `HTTP ${res.status}`);
  }
  return body as T;
}

export const api = {
  health: () => request<{ status: string; provider: string }>("/health"),
  me: () => request<AuthMe>("/api/auth/me"),
  listAgents: () => request<Agent[]>("/api/agents"),
  createAgent: (input: AgentInput) =>
    request<Agent>("/api/agents", { method: "POST", body: JSON.stringify(input) }),
  updateAgent: (id: string, input: AgentInput) =>
    request<Agent>(`/api/agents/${id}`, { method: "PUT", body: JSON.stringify(input) }),
  deleteAgent: (id: string) => request<void>(`/api/agents/${id}`, { method: "DELETE" }),

  listMissions: () => request<Mission[]>("/api/missions"),
  createMission: (input: MissionInput) =>
    request<MissionDetail>("/api/missions", { method: "POST", body: JSON.stringify(input) }),
  getMission: (id: string) => request<MissionDetail>(`/api/missions/${id}`),
  pauseMission: (id: string) => request<Mission>(`/api/missions/${id}/pause`, { method: "POST", body: "{}" }),
  resumeMission: (id: string) => request<Mission>(`/api/missions/${id}/resume`, { method: "POST", body: "{}" }),
  cancelMission: (id: string) => request<Mission>(`/api/missions/${id}/cancel`, { method: "POST", body: "{}" }),
  getAudit: (missionId: string) => request<AuditEvent[]>(`/api/missions/${missionId}/audit?limit=1000`),

  listPendingApprovals: () => request<Approval[]>("/api/approvals?status=PENDING"),
  decideApproval: (id: string, input: ApprovalDecisionInput) =>
    request<Approval>(`/api/approvals/${id}/decide`, { method: "POST", body: JSON.stringify(input) }),

  stats: () => request<Stats>("/api/stats"),
};
