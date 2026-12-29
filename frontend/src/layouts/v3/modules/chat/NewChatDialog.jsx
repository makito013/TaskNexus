import { useCallback, useEffect, useRef, useState } from 'react'
import Button from '../../components/Button/Button.jsx'
import Dialog from '../../components/Dialog/Dialog.jsx'
import { api } from '../../../../services/api.js'
import { chatApi } from '../../../../services/chatApi.js'
import ProjectScopeSelect from '../projects/ProjectScopeSelect.jsx'
import { isFieldChoice } from '../projects/projectScopeOptions.js'
import { newPtySessionKey } from './terminal/ptySessionKey.js'

const TITLE_ID = 'dlg-new-chat-title'
const EMPTY_HINT_ID = 'new-chat-empty'
const EMPTY_PROJECTS_ID = 'new-chat-no-projects'
const MODEL_ERROR_ID = 'new-chat-model-error'
const MODEL_HELP_ID = 'new-chat-model-help'
// The choice of "Outro…", which shows the free text field. Never sent: no model id has this shape.
const CUSTOM_MODEL = '__custom__'
const EMPTY_CUSTOM_MODEL = 'Escreva o nome do modelo.'
const MODEL_ERRORS = {
  invalid_model: 'Esse nome de modelo não é válido.',
  model_not_allowed: 'Este modelo não está liberado.',
}

// The catalog entries the field offers. "default" is left out: "Padrão do agente" is that choice. A name two
// entries share gets its value along.
function modelOptions(list) {
  const entries = list.filter((entry) => entry && entry.enabled !== false && entry.value && entry.value !== 'default')
  const names = entries.map((entry) => entry.display_name || entry.value)
  return entries.map((entry, index) => ({
    value: entry.value,
    label: names.indexOf(names[index]) === names.lastIndexOf(names[index]) ? names[index] : `${names[index]} (${entry.value})`,
  }))
}

// "Novo chat" (Designer 3.3): the project is fixed (the chat opens inside it), the agent is any registered
// agent, the title is optional. A Claude agent opens in a chat (POST /api/chat/sessions); every other one opens
// in the terminal view (C6): there is nothing to create on the server, the PTY is spawned by the first
// /ws/pty connection, so the dialog only mints the session key (ptySessionKey.js) and has no title to keep.
// A Claude chat can also start on a chosen model: "Padrão do agente" (no `model` sent), an enabled entry of the
// catalog, or a typed id or alias ("Outro…"), whose syntax only the server checks.
// Mount it only while it is open: its form starts clean every time.
//   projectRef / projectName   the project the chat belongs to
// A second, additive mode lets the person pick the project (level 2 of Projetos, where there is no open chat to
// borrow one from): `projects` ([{ ref, name }], never archived ones) turns the fixed project into a select,
// `initialProjectRef` pre-selects one (a ref that is not in the list falls back to the first), and
// `workspaceName` is shown as the fixed "Workspace" field. Without `projects` nothing of this exists.
// A third, additive mode lets the person pick the workspace too (Projetos, where none is open or the scope may differ):
// `workspaces` ([{ key, name, projects: [{ ref, name }] }], never archived ones) turns the "Projeto" field into the
// ProjectScopeSelect combobox (mode `field`: no "Todos", "Sem projeto" always, "Novo projeto" as an action) and makes
// `projects` / `workspaceName` unused. The host hands over `registryIndex` and `refetchRegistry` (the registry it
// already holds) for the options and the "Novo projeto" dialog. `initialWorkspaceKey` pre-selects one (a key that
// is neither listed nor a project of the registry falls back to the first) and `initialProjectRef` pre-selects a folder
// inside it. A project with no usable folder, and "Sem projeto" (there is no folder outside a project to offer), are
// valid choices that show "Nenhuma pasta neste projeto." Changing the project swaps the folders and CLEARS the
// folder choice (the "Escolha uma pasta" option) until one is picked.
//   onCreated(sessionKey)      after POST /api/chat/sessions, or with the new key of a terminal session (the screen
//                              registers the grace window and navigates)
//   onClose()                  Esc, "Cancelar", the backdrop
export default function NewChatDialog({
  projectRef: fixedProjectRef,
  projectName,
  projects: fixedProjects = null,
  workspaces = null,
  registryIndex = null,
  refetchRegistry = null,
  initialWorkspaceKey = null,
  initialProjectRef = null,
  workspaceName = '',
  onClose,
  onCreated,
  returnFocusTo = null,
}) {
  const pickWorkspace = Array.isArray(workspaces)
  // A project can be chosen when it lists folders or when the registry knows it (it may have none yet).
  // The one just made by the "Novo projeto" action counts too, until the registry the host holds knows it.
  const [createdKey, setCreatedKey] = useState(null)
  const isChoosable = (key) => key === createdKey
    || workspaces.some((workspace) => workspace.key === key)
    || isFieldChoice(key, registryIndex)
  const [chosenWorkspaceKey, setChosenWorkspaceKey] = useState(
    () => (pickWorkspace && initialWorkspaceKey !== null && isChoosable(initialWorkspaceKey)
      ? initialWorkspaceKey
      : workspaces?.[0]?.key ?? ''),
  )
  // The lists come from props and can change while the dialog is open (the screen polls), so the local choices are
  // re-checked against the current lists on every render: a workspace that left falls back to the first one with no
  // project chosen, and a project that left is "Escolha um projeto" again. A ref that is gone is never submitted.
  const workspaceStillListed = pickWorkspace && isChoosable(chosenWorkspaceKey)
  const workspaceKey = pickWorkspace ? (workspaceStillListed ? chosenWorkspaceKey : workspaces[0]?.key ?? '') : ''
  const projects = pickWorkspace
    ? (workspaces.find((workspace) => workspace.key === workspaceKey)?.projects ?? [])
    : fixedProjects
  const pickable = Array.isArray(projects)
  const [preselected] = useState(() => pickable && projects.some((project) => project.ref === initialProjectRef))
  const [chosenRef, setChosenRef] = useState(() => (preselected ? initialProjectRef : projects?.[0]?.ref ?? ''))
  const refStillListed = pickable && (!pickWorkspace || workspaceStillListed) && projects.some((project) => project.ref === chosenRef)
  const selectedRef = refStillListed ? chosenRef : ''
  const projectRef = pickable ? selectedRef : fixedProjectRef
  const agentSelectRef = useRef(null)

  // The dialog's own first focus goes to the first select in the document, which is the project one. With a
  // project already chosen (the "+" of a group) the next thing to decide is the agent, so the focus moves there.
  // This effect runs after the Dialog's, which is its child.
  useEffect(() => {
    if (preselected) agentSelectRef.current?.focus()
  }, [preselected])
  const [agents, setAgents] = useState({ status: 'loading', list: [] })
  const [agentId, setAgentId] = useState('')
  const [title, setTitle] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [failed, setFailed] = useState(false)
  // 'loading' | 'ready' | 'failed': without the catalog the default and "Outro…" still work.
  const [catalog, setCatalog] = useState({ status: 'loading', options: [] })
  const [modelChoice, setModelChoice] = useState('')
  const [customModel, setCustomModel] = useState('')
  const [modelError, setModelError] = useState(null)
  const customModelRef = useRef(null)
  const custom = modelChoice === CUSTOM_MODEL

  useEffect(() => {
    let cancelled = false
    const failCatalog = () => {
      if (!cancelled) setCatalog({ status: 'failed', options: [] })
    }
    chatApi.fetchModels().then((list) => {
      if (!Array.isArray(list)) failCatalog()
      else if (!cancelled) setCatalog({ status: 'ready', options: modelOptions(list) })
    }, failCatalog)
    return () => {
      cancelled = true
    }
  }, [])

  const loadAgents = useCallback(() => {
    setAgents({ status: 'loading', list: [] })
    api.fetchAgents().then(
      (all) => {
        const list = Array.isArray(all) ? all : []
        setAgents({ status: 'ready', list })
        setAgentId((current) => current || (list.find((agent) => agent.ia === 'claude') ?? list[0])?.id || '')
      },
      () => setAgents({ status: 'error', list: [] }),
    )
  }, [])

  useEffect(() => {
    loadAgents()
  }, [loadAgents])

  const noAgents = agents.status === 'ready' && agents.list.length === 0
  const noProjects = pickable && projects.length === 0
  const changeWorkspace = (key) => {
    setChosenWorkspaceKey(key)
    setChosenRef('')
  }
  const blocked = agents.status !== 'ready' || noAgents || !agentId || !projectRef
  // A terminal session: any agent that is not Claude.
  const terminal = agents.list.some((agent) => agent.id === agentId && agent.ia !== 'claude')

  const submit = async (event) => {
    event?.preventDefault()
    if (blocked || submitting) return
    setFailed(false)
    if (terminal) {
      setSubmitting(true)
      onCreated(newPtySessionKey(projectRef, agentId))
      return
    }
    const model = custom ? customModel.trim() : modelChoice
    // "Outro…" left empty never falls back to the default on its own.
    if (custom && !model) {
      setModelError(EMPTY_CUSTOM_MODEL)
      customModelRef.current?.focus()
      return
    }
    setModelError(null)
    setSubmitting(true)
    try {
      const created = await chatApi.createSession({ projectRef, agentId, ...(model ? { model } : {}) })
      const name = title.trim()
      if (name) {
        // The chat already exists: a refused title must not undo it, the list shows "Nova conversa".
        await chatApi.renameSession(created.session_key, name).catch(() => null)
      }
      onCreated(created.session_key)
    } catch (error) {
      if (model && MODEL_ERRORS[error?.code]) setModelError(MODEL_ERRORS[error.code])
      else setFailed(true)
      setSubmitting(false)
    }
  }

  return (
    <Dialog
      open
      size="narrow"
      title="Novo chat"
      titleId={TITLE_ID}
      onClose={onClose}
      returnFocusTo={returnFocusTo}
      footer={(
        <>
          {failed ? <p className="v3-dialog__why" role="alert">Não foi possível criar o chat. Tente de novo.</p> : <span className="v3-dialog__footer-spacer" />}
          <Button onClick={onClose}>Cancelar</Button>
          <Button
            variant="primary"
            aria-disabled={blocked ? 'true' : undefined}
            aria-busy={submitting ? 'true' : undefined}
            aria-describedby={noProjects ? EMPTY_PROJECTS_ID : noAgents ? EMPTY_HINT_ID : undefined}
            onClick={submit}
          >
            {submitting ? 'Iniciando…' : terminal ? 'Abrir terminal' : 'Iniciar chat'}
          </Button>
        </>
      )}
    >
      <form className="v3-chat-new" onSubmit={submit}>
        {pickable ? (
          <>
            {pickWorkspace ? (
              <div className="v3-field">
                <ProjectScopeSelect
                  mode="field"
                  inDialog
                  initialFocus={!preselected}
                  value={workspaceKey}
                  onValueChange={(key, meta) => {
                    if (meta?.created) setCreatedKey(key)
                    changeWorkspace(key)
                  }}
                  index={registryIndex}
                  registryStatus="ready"
                  refetchRegistry={refetchRegistry}
                  accent="kan"
                />
              </div>
            ) : (
              <div className="v3-field">
                <span className="v3-field__label">Projeto</span>
                <p className="v3-chat-new__project">{workspaceName}</p>
              </div>
            )}
            <div className="v3-field">
              <label className="v3-field__label" htmlFor="new-chat-project">Pasta</label>
              {noProjects ? (
                <p id={EMPTY_PROJECTS_ID} className="v3-msg v3-msg--warn">Nenhuma pasta neste projeto.</p>
              ) : (
                <select
                  id="new-chat-project"
                  className="v3-input"
                  data-autofocus={preselected || pickWorkspace ? undefined : ''}
                  value={selectedRef}
                  onChange={(event) => {
                    // Also pins the workspace shown, which may be the fallback of one that left the list.
                    if (pickWorkspace) setChosenWorkspaceKey(workspaceKey)
                    setChosenRef(event.target.value)
                  }}
                >
                  {selectedRef === '' && <option value="">Escolha uma pasta</option>}
                  {projects.map((project) => (
                    <option key={project.ref} value={project.ref}>{project.name}</option>
                  ))}
                </select>
              )}
            </div>
          </>
        ) : (
          <div className="v3-field">
            <span className="v3-field__label">Pasta</span>
            <p className="v3-chat-new__project">{projectName}</p>
          </div>
        )}

        <div className="v3-field">
          <label className="v3-field__label" htmlFor="new-chat-agent">Agente</label>
          {noAgents ? (
            <p id={EMPTY_HINT_ID} className="v3-msg v3-msg--warn">Nenhum agente cadastrado.</p>
          ) : (
            // Never `disabled`: the dialog's initial focus goes to this field and a disabled field cannot take it.
            <select
              ref={agentSelectRef}
              id="new-chat-agent"
              className="v3-input"
              data-autofocus={pickable && !preselected ? undefined : ''}
              value={agentId}
              aria-busy={agents.status === 'loading' ? 'true' : undefined}
              onChange={(event) => {
                setAgentId(event.target.value)
                setModelError(null)
              }}
            >
              {agents.status === 'loading' ? <option value="">Carregando agentes…</option> : null}
              {agents.status === 'error' ? <option value="">Não foi possível carregar os agentes.</option> : null}
              {agents.list.map((agent) => (
                <option key={agent.id} value={agent.id}>{agent.nome || agent.id}</option>
              ))}
            </select>
          )}
          {agents.status === 'error' ? (
            <Button size="sm" variant="text" onClick={loadAgents}>Tentar de novo</Button>
          ) : (
            <span className="v3-field__help">Só agentes Claude abrem em chat. Os outros abrem em terminal.</span>
          )}
        </div>

        {terminal ? null : (
          <div className="v3-field">
            <label className="v3-field__label" htmlFor="new-chat-model">Modelo</label>
            <select
              id="new-chat-model"
              className="v3-input"
              value={modelChoice}
              aria-invalid={modelError && !custom ? 'true' : undefined}
              aria-describedby={modelError && !custom ? MODEL_ERROR_ID : catalog.status === 'failed' ? MODEL_HELP_ID : undefined}
              onChange={(event) => {
                setModelChoice(event.target.value)
                setModelError(null)
              }}
            >
              <option value="">Padrão do agente</option>
              {catalog.options.map((option) => (
                <option key={option.value} value={option.value}>{option.label}</option>
              ))}
              <option value={CUSTOM_MODEL}>Outro…</option>
            </select>
            {custom ? (
              <input
                ref={customModelRef}
                className="v3-input"
                aria-label="Nome do modelo"
                value={customModel}
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                aria-invalid={modelError ? 'true' : undefined}
                aria-describedby={modelError ? MODEL_ERROR_ID : undefined}
                onChange={(event) => {
                  setCustomModel(event.target.value)
                  setModelError(null)
                }}
              />
            ) : null}
            {modelError ? <p id={MODEL_ERROR_ID} className="v3-msg v3-msg--err" role="alert">{modelError}</p> : null}
            {catalog.status === 'failed' ? (
              <span id={MODEL_HELP_ID} className="v3-field__help">
                Não foi possível carregar os modelos. Você ainda pode usar o padrão ou escrever um.
              </span>
            ) : null}
          </div>
        )}

        <div className="v3-field">
          <label className="v3-field__label" htmlFor="new-chat-title">Título (opcional)</label>
          <input
            id="new-chat-title"
            className="v3-input"
            value={title}
            maxLength={120}
            disabled={terminal}
            placeholder="Sem título"
            onChange={(event) => setTitle(event.target.value)}
          />
          <span className="v3-field__help">
            {terminal ? 'O terminal não guarda título.' : 'Se vazio, usamos a sua primeira mensagem.'}
          </span>
        </div>
        <button type="submit" hidden />
      </form>
    </Dialog>
  )
}
