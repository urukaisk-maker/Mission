import { useState } from "react";
import { Bot, Pencil, Plus, Trash2, X } from "lucide-react";
import { TOOL_DEFS, type Agent, type AgentInput, type RiskLevel, type ToolId } from "@mission/shared";
import { RiskBadge, RISK_LABELS } from "./ui.js";

const ALL_TOOLS = Object.keys(TOOL_DEFS) as ToolId[];
const RISKS: RiskLevel[] = ["LOW", "MEDIUM", "HIGH"];

interface FormState {
  name: string;
  role: string;
  description: string;
  instructions: string;
  tools: ToolId[];
  riskLevel: RiskLevel;
}

const EMPTY: FormState = { name: "", role: "", description: "", instructions: "", tools: ["fetch_docs"], riskLevel: "LOW" };

export function AgentPanel(props: {
  agents: Agent[];
  selectedAgentId: string | null;
  onSelect: (id: string) => void;
  onCreate: (input: AgentInput) => Promise<void>;
  onUpdate: (id: string, input: AgentInput) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  busy: boolean;
  readOnly?: boolean;
}) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY);
  const [showForm, setShowForm] = useState(false);

  const startEdit = (a: Agent): void => {
    setEditingId(a.id);
    setShowForm(true);
    setForm({
      name: a.name, role: a.role, description: a.description, instructions: a.instructions,
      tools: [...a.tools], riskLevel: a.riskLevel,
    });
  };

  const toggleTool = (t: ToolId): void => {
    setForm((f) => ({
      ...f,
      tools: f.tools.includes(t) ? f.tools.filter((x) => x !== t) : [...f.tools, t],
    }));
  };

  const submit = async (): Promise<void> => {
    const input: AgentInput = { ...form, name: form.name.trim(), role: form.role.trim() };
    if (editingId) await props.onUpdate(editingId, input);
    else await props.onCreate(input);
    setForm(EMPTY);
    setEditingId(null);
    setShowForm(false);
  };

  return (
    <section className="card">
      <header className="card-head">
        <h2><Bot size={16} /> Agentes</h2>
        <button
          className="btn btn-ghost btn-sm"
          disabled={props.readOnly}
          title={props.readOnly ? "Tu rol es de solo lectura (auditor)" : undefined}
          onClick={() => { setShowForm((s) => !s); setEditingId(null); setForm(EMPTY); }}
        >
          {showForm ? <X size={14} /> : <Plus size={14} />} {showForm ? "Cerrar" : "Nuevo"}
        </button>
      </header>

      <ul className="agent-list">
        {props.agents.map((a) => (
          <li
            key={a.id}
            className={`agent-item ${props.selectedAgentId === a.id ? "selected" : ""}`}
            onClick={() => props.onSelect(a.id)}
          >
            <div className="agent-main">
              <strong>{a.name}</strong>
              <span className="muted">{a.role}</span>
            </div>
            <RiskBadge risk={a.riskLevel} />
            <div className="agent-actions" onClick={(e) => e.stopPropagation()}>
              <button className="icon-btn" title="Editar" disabled={props.readOnly} onClick={() => startEdit(a)}><Pencil size={14} /></button>
              <button
                className="icon-btn danger"
                title="Eliminar"
                disabled={props.busy || props.readOnly}
                onClick={() => { if (window.confirm(`¿Eliminar "${a.name}"?`)) void props.onDelete(a.id); }}
              >
                <Trash2 size={14} />
              </button>
            </div>
          </li>
        ))}
        {props.agents.length === 0 && <li className="muted">Sin agentes. Crea el primero.</li>}
      </ul>

      {showForm && (
        <form
          className="agent-form"
          onSubmit={(e) => { e.preventDefault(); void submit(); }}
        >
          <label>Nombre<input required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
          <label>Rol<input required value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })} /></label>
          <label>Descripcion<input value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} /></label>
          <label>
            Instrucciones base
            <textarea rows={3} value={form.instructions} onChange={(e) => setForm({ ...form, instructions: e.target.value })} />
          </label>
          <fieldset>
            <legend>Herramientas permitidas</legend>
            {ALL_TOOLS.map((t) => (
              <label key={t} className="check-row">
                <input type="checkbox" checked={form.tools.includes(t)} onChange={() => toggleTool(t)} />
                <code>{t}</code>
                <RiskBadge risk={TOOL_DEFS[t].risk} />
                <span className="muted small">{TOOL_DEFS[t].description}</span>
              </label>
            ))}
          </fieldset>
          <label>
            Nivel de riesgo
            <select value={form.riskLevel} onChange={(e) => setForm({ ...form, riskLevel: e.target.value as RiskLevel })}>
              {RISKS.map((r) => <option key={r} value={r}>{RISK_LABELS[r]}</option>)}
            </select>
          </label>
          <button className="btn btn-primary" type="submit" disabled={props.busy || props.readOnly || form.tools.length === 0}>
            {editingId ? "Guardar cambios" : "Crear agente"}
          </button>
        </form>
      )}
    </section>
  );
}
