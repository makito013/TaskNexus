import { useEffect, useRef } from 'react'
import { applyFoldAll, foldAllState, toggleCollapsed } from './columnState.js'
import ActionMenu from '../chat/ActionMenu.jsx'
import { PlusButton } from './NewChatPlus.jsx'
import './ChatFolderAccordion.css'

const NO_IDS = new Set()
// APG: more than a handful of regions pollutes the landmarks, so a folder is a region (its <section>, named by its heading)
// up to this many; beyond them it is a plain group and its <ul> stays a list.
const MAX_REGIONS = 6
const HIDE_ALL_TEXT = 'Esconder todos'
const SHOW_ALL_TEXT = 'Mostrar todos'
const SEARCH_REASON = 'Limpe a busca para esconder ou mostrar as pastas.'

const plural = (count, one, many) => `${count} ${count === 1 ? one : many}`

// The one list of "a folder with its chats inside" that Projetos ("Todos" and a project) and the chat panel share.
// Presentation only: no request, no storage, no route; the host owns every value and writes every change.
//   sections            [{ id, title, projectLabel | null, rows, waitingCount, newChat: { name, onClick(event) } | null,
//                         onClearChats() | null }]  `onClearChats`: a "⋯" after the "+" with "Limpar conversas" (the host confirms)
//                       (folderSections of chatDirectory.js gives all but `newChat`); `rows` are what `renderRow` draws
//   collapsed           the ids that are folded
//   onCollapsedChange(next)  the new list of folded ids; never called for a folder that is forced open
//   renderRow(row)      the <li> of one chat (Projetos draws a read-only link; the chat panel adds rename and "⋯")
//   forcedOpen          Set of ids that stay open and cannot fold (the folder of the open chat, or every folder while a
//                       search is on). Their header is a heading with no button, and their fold is never written
//   foldable            false when there is one folder only, or the folder filter picked one: no button anywhere
//   toggleAll           show the "Esconder todos" / "Mostrar todos" button (it is left out when there is nothing to fold)
//   searching           a search is on: the button stays, aria-disabled, and says why
//   summary             text for the left of the list header ("3 pastas, 7 chats")
//   announce(text)      the host's role="status" region; the button speaks "Todas as pastas escondidas/abertas."
//   idPrefix            required: prefixes every id of the DOM (Projetos and the chat panel may be on the page together)
export default function ChatFolderAccordion({
  sections,
  collapsed,
  onCollapsedChange,
  renderRow,
  forcedOpen = NO_IDS,
  foldable = true,
  toggleAll = false,
  searching = false,
  summary = null,
  announce = null,
  idPrefix,
}) {
  const frameRef = useRef(null)
  useEffect(() => () => {
    if (frameRef.current !== null) window.cancelAnimationFrame(frameRef.current)
  }, [])

  // Clear, then write on the next frame: the same sentence twice in a row (hide, open one, hide again) is spoken again.
  const speak = (text) => {
    if (!announce) return
    announce('')
    if (frameRef.current !== null) window.cancelAnimationFrame(frameRef.current)
    frameRef.current = window.requestAnimationFrame(() => {
      frameRef.current = null
      announce(text)
    })
  }

  const ids = sections.map((section) => section.id)
  const foldState = toggleAll && foldable ? foldAllState({ ids, collapsed, forcedOpen, searching }) : null
  const foldableIds = ids.filter((id) => !forcedOpen.has(id))
  const toggleText = foldableIds.some((id) => collapsed.includes(id)) ? SHOW_ALL_TEXT : HIDE_ALL_TEXT
  const reasonId = `${idPrefix}-fold-reason`
  const pressToggleAll = () => {
    if (foldState === 'disabled' || foldState === null) return
    onCollapsedChange(applyFoldAll(collapsed, foldableIds, foldState))
    speak(foldState === 'hide' ? 'Todas as pastas escondidas.' : 'Todas as pastas abertas.')
  }
  const regions = sections.length <= MAX_REGIONS

  return (
    <div className="v3-folders">
      {(summary || foldState) && (
        <div className="v3-folders__head">
          {summary && <p className="v3-folders__summary v3-type-body-sm">{summary}</p>}
          {foldState && (
            <>
              <button
                type="button"
                className="v3-folders__toggle-all v3-type-body-sm"
                aria-disabled={foldState === 'disabled' ? 'true' : undefined}
                aria-describedby={foldState === 'disabled' ? reasonId : undefined}
                onClick={pressToggleAll}
              >
                {toggleText}
              </button>
              {foldState === 'disabled' && <span id={reasonId} className="v3-folders__reason v3-type-caption">{SEARCH_REASON}</span>}
            </>
          )}
        </div>
      )}
      {sections.length > 0 && (
        <div className="v3-folders__sheet">
          {sections.map((section, index) => {
            const headingId = `${idPrefix}-heading-${index}`
            const listId = `${idPrefix}-list-${index}`
            const canFold = foldable && !forcedOpen.has(section.id)
            const open = !canFold || !collapsed.includes(section.id)
            // The name of the header is its own text: "{folder}, {project}, {N} chats, {N} esperando você". The commas are read
            // aloud and never drawn, and the "·" and the dot are drawn and never read, so the visible words are all in the name.
            const body = (
              <>
                {/* The caret keeps its room in a folder that cannot fold, so the name never shifts. */}
                <span className="v3-folders__caret" aria-hidden="true">{canFold ? (open ? '▾' : '▸') : ''}</span>
                {/* Only the text wraps: a long name goes on under itself, and the caret stays on its first line. */}
                <span className="v3-folders__head-text">
                  <span className="v3-folders__name v3-type-body">{section.title}</span>
                  {section.projectLabel && (
                    <>
                      <span className="v3-folders__sr">, </span>
                      <span className="v3-folders__project v3-type-body-sm"><span aria-hidden="true">· </span>{section.projectLabel}</span>
                    </>
                  )}
                  <span className="v3-folders__sr">, </span>
                  <span className="v3-folders__count v3-type-mono-sm">{plural(section.rows.length, 'chat', 'chats')}</span>
                  {section.waitingCount > 0 && (
                    <>
                      <span className="v3-folders__sr">, </span>
                      <span className="v3-folders__waiting v3-type-mono-sm">
                        <i className="v3-folders__dot" aria-hidden="true" />
                        {section.waitingCount} esperando você
                      </span>
                    </>
                  )}
                </span>
              </>
            )
            return (
              <section
                key={section.id}
                className="v3-folders__folder"
                data-open={open ? 'true' : 'false'}
                role={regions ? undefined : 'group'}
                aria-labelledby={headingId}
              >
                <div className="v3-folders__folder-head">
                  <h2 id={headingId} className="v3-folders__heading">
                    {canFold
                      ? (
                        <button
                          type="button"
                          className="v3-folders__toggle"
                          aria-expanded={open}
                          aria-controls={open ? listId : undefined}
                          onClick={() => onCollapsedChange(toggleCollapsed(collapsed, section.id))}
                        >
                          {body}
                        </button>
                      )
                      : <div className="v3-folders__static">{body}</div>}
                  </h2>
                  {section.newChat && <PlusButton name={section.newChat.name} onClick={section.newChat.onClick} />}
                  {section.onClearChats && (
                    <ActionMenu
                      className="v3-folders__menu"
                      label={`Ações da pasta ${section.title}${section.projectLabel ? ` (${section.projectLabel})` : ''}`}
                      items={[{ id: 'clear', label: 'Limpar conversas', tone: 'danger', onSelect: section.onClearChats }]}
                    />
                  )}
                </div>
                {open && (
                  <ul id={listId} className="v3-folders__list" aria-labelledby={headingId}>
                    {section.rows.map((row) => renderRow(row))}
                  </ul>
                )}
              </section>
            )
          })}
        </div>
      )}
    </div>
  )
}
