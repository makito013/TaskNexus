import Button from '../../components/Button/Button.jsx'
import Dialog from '../../components/Dialog/Dialog.jsx'
import Panel from '../../components/Panel/Panel.jsx'
import UnassignedBucket from './UnassignedBucket.jsx'
import WorkspaceGroupView, { WorkspaceHead } from './WorkspaceGroupView.jsx'

const TITLE_ID = 'dlg-manage-projects-title'

// "Gerenciar projetos": everything that registers or changes the registry, which used to live in the Agentes
// tab. It shows, per workspace, the projects with their agents and the actions on them (Editar, Arquivar /
// Desarquivar, Arquivar workspace, Adicionar projeto, Cadastrar como projeto) plus the clients that have no
// workspace yet ("Criar workspace a partir de …"). Mount it only while it is open.
//
// The actions are the ones of the screen (`actions`, unchanged: they move, they do not change); the dialogs they
// open (ProjectDialog, WorkspaceDialog) stay mounted by the screen and stack on top of this one.
// filtered: filterBoard output WITHOUT the "only who waits" filter (the dialog manages, it does not triage).
// actionError: { name, archived, message } of the last quick archive that failed, or null.
// showArchived / onShowArchivedChange: the page's own "Mostrar arquivados" state, repeated here because the page
//   behind this modal dialog is inert (archived rows can be shown and unarchived without closing it).
// bodyRef: lets the screen move the focus here when the control that opened a child dialog is gone (an archived
//   row), because the page behind this modal dialog is inert and cannot take it.
export default function ManageProjectsDialog({
  filtered,
  registry,
  actions,
  actionError = null,
  nothingOutside = false,
  showArchived = false,
  onShowArchivedChange = () => {},
  onClose,
  returnFocusTo = null,
  bodyRef = null,
}) {
  return (
    <Dialog open title="Gerenciar projetos" titleId={TITLE_ID} onClose={onClose} returnFocusTo={returnFocusTo}>
      <div ref={bodyRef} tabIndex={-1} className="v3-manage">
        <label className="v3-projects__check v3-type-body-sm">
          <input type="checkbox" checked={showArchived} onChange={(event) => onShowArchivedChange(event.target.checked)} />
          Mostrar arquivados
        </label>
        {actionError && (
          <Panel notice="fin" role="alert">
            <b>Não foi possível {actionError.archived ? 'arquivar' : 'desarquivar'} {actionError.name}.</b> {actionError.message}
          </Panel>
        )}
        <ManageBody filtered={filtered} registry={registry} actions={actions} nothingOutside={nothingOutside} />
      </div>
    </Dialog>
  )
}

function ManageBody({ filtered, registry, actions, nothingOutside }) {
  const { groups, unassigned, unknown, hasContent } = filtered
  const allArchived = registry.workspaces.length > 0 && registry.workspaces.every((workspace) => workspace.archived)
  return (
    <>
      {!hasContent && (
        nothingOutside
          ? (
            <div className="v3-state-box">
              <h3 className="v3-type-title-md v3-state-box__title">Nada fora dos workspaces</h3>
              <p className="v3-type-body v3-state-box__text">
                Nenhuma sessão ou cartão está fora de um workspace agora.
              </p>
            </div>
          )
          : allArchived
            ? (
              <div className="v3-state-box">
                <h3 className="v3-type-title-md v3-state-box__title">Todos os workspaces estão arquivados</h3>
                <p className="v3-type-body v3-state-box__text">
                  Marque &quot;Mostrar arquivados&quot; aqui no diálogo para vê-los ou crie um workspace novo.
                </p>
                <Button variant="primary" onClick={(event) => actions.onNewWorkspace(event.currentTarget)}>Novo workspace</Button>
              </div>
            )
            : (
              <div className="v3-state-box">
                <h3 className="v3-type-title-md v3-state-box__title">Nenhum workspace cadastrado</h3>
                <p className="v3-type-body v3-state-box__text">
                  Quando houver workspaces e projetos cadastrados, eles aparecem aqui.
                </p>
                <Button variant="primary" onClick={(event) => actions.onNewWorkspace(event.currentTarget)}>Novo workspace</Button>
              </div>
            )
      )}
      {groups.map((group) => <WorkspaceGroupView key={group.workspace.key} group={group} actions={actions} />)}
      {unassigned.length > 0 && (
        <section aria-label="Sem workspace" className="v3-workspace">
          <WorkspaceHead
            name="Sem workspace"
            dot="--v3-ink-faint"
            meta="clientes que a V2 criou depois da migração"
          />
          {unassigned.map((bucket) => (
            <UnassignedBucket
              key={bucket.clientKey}
              title={bucket.clientKey}
              paths={bucket.keys}
              cards={bucket.cards}
              actions={actions}
            />
          ))}
        </section>
      )}
      {unknown.length > 0 && (
        <section aria-label="Projeto não encontrado" className="v3-workspace">
          <WorkspaceHead name="Projeto não encontrado" dot="--v3-ink-faint" meta="chaves que não estão no cadastro" />
          {unknown.map((bucket) => (
            <UnassignedBucket key={bucket.key} title={bucket.key} cards={bucket.cards} variant="unknown" />
          ))}
        </section>
      )}
    </>
  )
}
