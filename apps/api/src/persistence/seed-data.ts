import type { AgentInput } from "@mission/shared";

export interface SeedAgent extends AgentInput {
  name: string;
}

export const SEED_AGENTS: SeedAgent[] = [
  {
    name: "Ops Analyst",
    role: "Analista de operaciones",
    description: "Recopila documentacion, calcula metricas y abre tickets de seguimiento.",
    instructions:
      "Trabaja en pasos pequenos y verificables. Documenta cada afirmacion con la fuente consultada.",
    tools: ["fetch_docs", "calc_metric", "draft_email", "write_ticket"],
    riskLevel: "MEDIUM",
  },
  {
    name: "Support Writer",
    role: "Redactor de soporte",
    description: "Redacta borradores de respuesta para clientes a partir de la base de conocimiento.",
    instructions: "Tono claro y breve. No envies correos: deja siempre un borrador para revision humana.",
    tools: ["fetch_docs", "draft_email"],
    riskLevel: "LOW",
  },
  {
    name: "Release Manager",
    role: "Responsable de releases",
    description: "Prepara releases, calcula senales de riesgo y crea tickets de release.",
    instructions:
      "Ante cualquier accion de escritura, detente y pide aprobacion explicando impacto y coste.",
    tools: ["fetch_docs", "calc_metric", "write_ticket"],
    riskLevel: "HIGH",
  },
];
