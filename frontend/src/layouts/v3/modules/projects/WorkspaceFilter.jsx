// Toolbar filters: the Pasta selector (`folderFilter`, a node the screen builds: it needs the rows) and the two
// checkboxes (the Projeto selector is in the header of the screen). Controlled; the state lives in the view context and is
// applied on the view model (no request).
// showOnlyWaiting is false on the Artefatos tab: "who waits for you" is about agents.
export default function WorkspaceFilter({
  folderFilter = null,
  onlyWaiting,
  onOnlyWaitingChange,
  showArchived,
  onShowArchivedChange,
  showOnlyWaiting = true,
}) {
  return (
    <div role="group" aria-label="Filtros" className="v3-projects__filters">
      {folderFilter}
      {showOnlyWaiting && (
        <label className="v3-projects__check v3-type-body-sm">
          <input type="checkbox" checked={onlyWaiting} onChange={(event) => onOnlyWaitingChange(event.target.checked)} />
          Só quem espera você
        </label>
      )}
      <label className="v3-projects__check v3-type-body-sm">
        <input type="checkbox" checked={showArchived} onChange={(event) => onShowArchivedChange(event.target.checked)} />
        Mostrar arquivados
      </label>
    </div>
  )
}
