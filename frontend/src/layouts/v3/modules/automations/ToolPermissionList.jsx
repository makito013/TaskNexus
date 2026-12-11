import { useState } from 'react'
import { DialogIcon } from '../../components/Dialog/Dialog.jsx'
import ApproveAllConfirm from './ApproveAllConfirm.jsx'
import { shellToolsIn } from './editorModel.js'

const GROUPS = [
  { id: 'read', label: 'Leitura' },
  { id: 'edit', label: 'Edição de arquivos' },
  { id: 'shell', label: 'Shell' },
  { id: 'web', label: 'Web' },
  { id: 'subagents', label: 'Subagentes' },
]
const MCP_TOOL = /^mcp__[A-Za-z0-9_-]+__[A-Za-z0-9_-]+$/

// The card "Permissões do agente" of a Claude automation: a list of tools (the groups come from the server's
// `tools`, the screen codes no tool name) or "Aprovar tudo" (which asks for a confirmation every time it is turned on).
//   tools: the catalog of GET /capabilities     form: { permissionMode, allowedTools, approveAllConfirmed, shellConfirmed }
//   onChange(patch): { permissionMode?, allowedTools?, approveAllConfirmed?, shellConfirmed? }
// The confirmation of a shell in the list is asked by the editor when it saves (ApproveAllConfirm, variant "shell").
export default function ToolPermissionList({ tools, form, onChange, problem }) {
  const [confirming, setConfirming] = useState(false)
  const approveAll = form.permissionMode === 'approve_all'
  const known = new Set(tools.map((tool) => tool.name))
  // A connector the server accepts but the catalog does not list, and anything else it would refuse.
  const extras = form.allowedTools.filter((name) => !known.has(name))

  // The confirmation of a shell goes with the shell: once the last one is unticked, a new one asks again.
  const setTools = (next) => {
    onChange(shellToolsIn(next, tools).length > 0 ? { allowedTools: next } : { allowedTools: next, shellConfirmed: false })
  }
  const toggle = (name) => {
    setTools(form.allowedTools.includes(name) ? form.allowedTools.filter((item) => item !== name) : [...form.allowedTools, name])
  }
  const toggleGroup = (names) => {
    const all = names.every((name) => form.allowedTools.includes(name))
    setTools(all ? form.allowedTools.filter((name) => !names.includes(name)) : [...new Set([...form.allowedTools, ...names])])
  }

  return (
    <fieldset id="v3-auto-f-permissions" className="v3-auto-card v3-auto-perms" tabIndex={-1} aria-describedby={problem ? 'v3-auto-perms-problem' : undefined}>
      <legend className="v3-type-label">Permissões do agente</legend>

      <label className="v3-auto-radio">
        <input
          type="radio"
          name="v3-auto-permission-mode"
          checked={!approveAll}
          onChange={() => onChange({ permissionMode: 'tool_list', approveAllConfirmed: false, shellConfirmed: false })}
        />
        <span>
          <b className="v3-type-body-sm">Lista de ferramentas</b> <span className="v3-type-caption v3-auto-muted">(recomendado)</span>
          <span className="v3-type-caption v3-auto-muted v3-auto-block">O agente só usa o que você marcar. O resto é negado na hora, sem perguntar.</span>
        </span>
      </label>

      {!approveAll ? (
        <div className="v3-auto-tools">
          {GROUPS.map((group) => {
            const items = tools.filter((tool) => tool.group === group.id)
            if (items.length === 0) return null
            const names = items.map((tool) => tool.name)
            const allOn = names.every((name) => form.allowedTools.includes(name))
            return (
              <section key={group.id} className="v3-auto-tools__group" aria-label={group.label}>
                <div className="v3-auto-tools__head">
                  <h3 className="v3-type-label">{group.label}</h3>
                  <button type="button" className="v3-auto-linkbtn v3-type-caption" onClick={() => toggleGroup(names)}>
                    {allOn ? 'Desmarcar todos do grupo' : 'Marcar todos do grupo'}
                  </button>
                </div>
                {group.id === 'shell' ? (
                  <p className="v3-type-caption v3-auto-muted">
                    Comandos prontos como /orquestrador-review costumam precisar de Shell. O shell não fica preso à pasta do
                    projeto: salvar com ele pede confirmação.
                  </p>
                ) : null}
                {items.map((tool) => (
                  <label key={tool.name} className="v3-auto-check">
                    <input type="checkbox" checked={form.allowedTools.includes(tool.name)} onChange={() => toggle(tool.name)} />
                    <span>
                      <span className="v3-type-mono-sm">{tool.name}</span>
                      <span className="v3-type-caption v3-auto-muted v3-auto-block">{tool.label}</span>
                    </span>
                  </label>
                ))}
              </section>
            )
          })}
          {extras.length > 0 ? (
            <section className="v3-auto-tools__group" aria-label="Conectores liberados">
              <h3 className="v3-type-label">Conectores liberados</h3>
              {extras.map((name) => {
                const recognised = MCP_TOOL.test(name)
                return (
                  <label key={name} className="v3-auto-check">
                    <input type="checkbox" checked disabled={!recognised} onChange={() => toggle(name)} />
                    <span>
                      <span className="v3-type-mono-sm">{name}</span>
                      {!recognised ? <span className="v3-type-caption v3-auto-muted v3-auto-block">Não reconhecida pelo servidor</span> : null}
                    </span>
                  </label>
                )
              })}
            </section>
          ) : null}
        </div>
      ) : null}

      <label className="v3-auto-radio">
        <input
          type="radio"
          name="v3-auto-permission-mode"
          checked={approveAll}
          onChange={() => {
            if (!approveAll) setConfirming(true)
          }}
        />
        <span>
          <b className="v3-type-body-sm"><DialogIcon name="alert" size={14} /> Aprovar tudo</b>
          <span className="v3-type-caption v3-auto-muted v3-auto-block">
            O agente roda sem pedir permissão para: editar arquivos dentro das pastas do projeto, ler, usar o shell e usar os
            conectores liberados. Todo o resto é negado.
          </span>
        </span>
      </label>

      {approveAll ? (
        <p className="v3-callout v3-callout--warn" role="note">
          <DialogIcon name="alert" />
          <span>Aprovar tudo ligado. O shell não fica preso à pasta do projeto.</span>
        </p>
      ) : null}
      {problem ? <p id="v3-auto-perms-problem" className="v3-msg v3-msg--err">{problem}</p> : null}

      {confirming ? (
        <ApproveAllConfirm
          onCancel={() => setConfirming(false)}
          onConfirm={() => {
            setConfirming(false)
            onChange({ permissionMode: 'approve_all', approveAllConfirmed: true })
          }}
        />
      ) : null}
    </fieldset>
  )
}
