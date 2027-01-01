import type { ToolId } from "@mission/shared";

/**
 * Herramientas seguras del MVP: simulaciones locales y deterministas.
 * Nunca ejecutan comandos del sistema, red ni codigo arbitrario.
 */

const KB: Array<{ keywords: string[]; text: string }> = [
  {
    keywords: ["release", "deploy", "version"],
    text: "Runbook de releases: etiqueta la version, ejecuta la suite de smoke tests y registra el changelog antes de promover a produccion.",
  },
  {
    keywords: ["cliente", "soporte", "ticket", "email", "correo"],
    text: "Guia de soporte: responde en <24h laborables, cita el ID del ticket y enlaza el articulo de la base de conocimiento.",
  },
  {
    keywords: ["metrica", "kpi", "convers"],
    text: "Definicion de metricas: las conversiones se cuentan a 30 dias desde el primer contacto, excluyendo cuentas internas.",
  },
  {
    keywords: ["seguridad", "acceso", "permiso"],
    text: "Politica de accesos: revision trimestral, minimo privilegio y aprobacion de dos personas para cuentas privilegiadas.",
  },
];

function hashString(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function seededRng(seedInput: string): () => number {
  let state = hashString(seedInput) || 1;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

export function runSimulatedTool(tool: ToolId, input: { objective?: string; [k: string]: unknown }): string {
  const objective = String(input.objective ?? input.query ?? input.topic ?? "objetivo general");
  switch (tool) {
    case "fetch_docs": {
      const lower = objective.toLowerCase();
      const hit = KB.find((d) => d.keywords.some((k) => lower.includes(k)));
      const doc = hit ?? KB[0]!;
      return `[KB interna] ${doc.text} (consulta: "${objective.slice(0, 80)}")`;
    }
    case "calc_metric": {
      const words = objective.split(/\s+/).filter(Boolean).length;
      const score = Math.round(((hashString(objective) % 400) / 10 + words) * 10) / 10;
      return `metrica=score_objetivo valor=${score.toFixed(1)} (palabras=${words}, ventana=30d, excluye cuentas internas)`;
    }
    case "draft_email": {
      const topic = String(input.topic ?? objective.slice(0, 80));
      return `BORRADOR (no enviado)\nPara: equipo@empresa.local\nAsunto: Seguimiento: ${topic}\n\nHola,\nTe escribo en relacion con "${topic}". Quedo a tu disposicion para revisar los siguientes pasos.\n\nUn saludo,\n${String(input.from ?? "Agente IA")}`;
    }
    case "write_ticket": {
      const id = `SIM-${(hashString(objective) % 9000 + 1000).toString()}`;
      return `Ticket ${id} creado (simulado, sin efecto externo): "${String(input.title ?? objective.slice(0, 80))}" prioridad=normal`;
    }
  }
}

export function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}
