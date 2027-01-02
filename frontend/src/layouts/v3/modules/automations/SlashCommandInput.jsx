import { forwardRef, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { isComposingEvent } from '../../../../utils/imeComposition.js'
import { DialogIcon } from '../../components/Dialog/Dialog.jsx'
import SlashMenu, { slashListId, slashOptionIdOf } from '../chat/SlashMenu.jsx'
import { matchCommands, selectableCommands } from '../chat/slashCommands.js'
import { slashCommandNotice } from './editorModel.js'

// The text from the start to the cursor is "/" and a name being typed: the menu may open.
const SLASH_TEXT = /^\/[^\s]*$/
// The first token is finished: a space or a line break follows it.
const CLOSED_TOKEN = /^\s*\S+\s/
const ERROR_TEXT = 'Não consegui carregar os comandos. Você pode escrever o nome e salvar.'
const MODE_CAPTIONS = {
  card: 'Comandos da pasta do card não aparecem aqui. Escreva o nome; ele é conferido ao rodar.',
  unpicked: 'Escolha a pasta para ver também os comandos dela.',
}

// A textarea of the automation editor that is also the combobox of the "/" menu (lot 3.5, Designer F2.1): the keys are
// the chat composer's (Up/Down walk, Enter and Tab pick, Esc closes keeping the text), but the menu opens IN LINE below
// the field (`v3-auto-slash*`, never the chat's classes). Picking replaces only the first token with "/name ".
//   slash: { enabled, commands: { status, dispatch, all } of useReadyCommands, mode: 'card' | 'fixed' | 'unpicked', caps }
//          (`enabled` false = an agent without slash commands: a plain textarea, no menu, no notice)
//   idPrefix: the ids of the menu (`v3-auto-slash-cmd`)
//   describedBy: the ids the field already points at; error: the field refuses (aria-invalid)
const SlashCommandInput = forwardRef(function SlashCommandInput(
  { id, value, onChange, slash, idPrefix, describedBy = '', error = false, className, rows = 4, spellCheck },
  forwardedRef,
) {
  const innerRef = useRef(null)
  const pendingCaret = useRef(null)
  const [caret, setCaret] = useState(null)
  const [typing, setTyping] = useState(false)
  // The text that was already there when the field mounted (a saved automation) counts as finished: the notice of an
  // unknown name must not wait for a blur. Typing opens it again (`onChange`) until the name is closed or the field left.
  const [left, setLeft] = useState(true)
  const [dismissedFor, setDismissedFor] = useState(null)
  const [activeIndex, setActiveIndex] = useState(0)
  const [argHint, setArgHint] = useState(null)
  const enabled = Boolean(slash?.enabled)
  const commands = slash?.commands ?? { status: 'idle', dispatch: [], all: [] }

  const head = caret === null ? value : value.slice(0, caret)
  const wantsMenu = enabled && typing && SLASH_TEXT.test(head)
  const open = wantsMenu && dismissedFor !== value
  const query = wantsMenu ? head.slice(1) : ''
  const items = useMemo(() => selectableCommands(commands.dispatch), [commands.dispatch])
  const match = useMemo(() => matchCommands(items, query), [items, query])
  const navigable = open && commands.status === 'ready' && match.flat.length > 0
  const active = navigable ? Math.min(activeIndex, match.flat.length - 1) : -1
  const activeId = navigable ? slashOptionIdOf(idPrefix, active) : undefined

  const setRef = (node) => {
    innerRef.current = node
    if (typeof forwardedRef === 'function') forwardedRef(node)
    else if (forwardedRef) forwardedRef.current = node
  }

  useEffect(() => {
    setActiveIndex(0)
  }, [query])
  useEffect(() => {
    if (activeId) document.getElementById(activeId)?.scrollIntoView?.({ block: 'nearest' })
  }, [activeId])
  // The hint of a command's argument lives only while the text still starts with that command.
  useEffect(() => {
    if (argHint && !value.startsWith(`/${argHint.name} `)) setArgHint(null)
  }, [value, argHint])
  // After a pick the cursor goes right after "/name ".
  useLayoutEffect(() => {
    if (pendingCaret.current === null) return
    const position = pendingCaret.current
    pendingCaret.current = null
    innerRef.current?.focus()
    innerRef.current?.setSelectionRange?.(position, position)
  })

  const choose = (index) => {
    const item = match.flat[index]
    if (!item) return
    const tokenEnd = value.search(/\s/)
    const rest = tokenEnd === -1 ? '' : value.slice(tokenEnd).replace(/^[ \t]+/, '')
    const position = item.name.length + 2
    pendingCaret.current = position
    setCaret(position)
    setArgHint(item.argumentHint ? { name: item.name, text: item.argumentHint } : null)
    onChange(`/${item.name} ${rest}`)
  }

  const onKeyDown = (event) => {
    if (!open || isComposingEvent(event)) return
    if (event.key === 'Escape') {
      event.preventDefault()
      setDismissedFor(value)
      return
    }
    if (!navigable) return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const step = event.key === 'ArrowDown' ? 1 : -1
      setActiveIndex((active + step + match.flat.length) % match.flat.length)
      return
    }
    if ((event.key === 'Enter' && !event.shiftKey) || event.key === 'Tab') {
      event.preventDefault()
      choose(active)
    }
  }

  const notice = enabled && !error
    ? slashCommandNotice(value, {
      caps: slash.caps, mode: slash.mode, status: commands.status, commands: commands.all, settled: left || CLOSED_TOKEN.test(value),
    })
    : null
  const noticeId = `${idPrefix}-notice`
  const described = [describedBy, notice ? noticeId : ''].filter(Boolean).join(' ') || undefined
  const combobox = enabled
    ? {
      role: 'combobox',
      'aria-autocomplete': 'list',
      'aria-expanded': open ? 'true' : 'false',
      'aria-controls': navigable ? slashListId(idPrefix) : undefined,
      'aria-activedescendant': activeId,
    }
    : {}

  return (
    <>
      <textarea
        id={id}
        ref={setRef}
        className={className}
        rows={rows}
        spellCheck={spellCheck}
        value={value}
        aria-invalid={error ? 'true' : undefined}
        aria-describedby={described}
        {...combobox}
        onChange={(event) => {
          onChange(event.target.value)
          setCaret(event.target.selectionStart ?? null)
          setTyping(true)
          setLeft(false)
        }}
        onSelect={(event) => setCaret(event.target.selectionStart ?? null)}
        onKeyDown={onKeyDown}
        onBlur={() => {
          setTyping(false)
          setLeft(true)
        }}
      />
      {open ? (
        <div className="v3-auto-slash-box">
          <SlashMenu
            status={commands.status}
            match={match}
            query={query}
            activeIndex={active}
            onChoose={choose}
            idPrefix={idPrefix}
            classPrefix="v3-auto-slash"
            srOnlyClass="v3-auto-sr-only"
            errorText={ERROR_TEXT}
          />
          {MODE_CAPTIONS[slash.mode] ? <p className="v3-type-caption v3-auto-muted">{MODE_CAPTIONS[slash.mode]}</p> : null}
        </div>
      ) : null}
      {argHint ? (
        <p className="v3-type-caption v3-auto-muted">
          Argumento: <span className="v3-type-mono-sm">{argHint.text}</span>
        </p>
      ) : null}
      {notice?.tone === 'warn' ? (
        <p id={noticeId} className="v3-msg v3-msg--warn v3-auto-slash-notice">
          <DialogIcon name="alert" size={14} />
          <span>{notice.text}</span>
        </p>
      ) : null}
      {notice?.tone === 'note' ? <p id={noticeId} className="v3-type-caption v3-auto-muted v3-auto-slash-notice">{notice.text}</p> : null}
    </>
  )
})

export default SlashCommandInput
