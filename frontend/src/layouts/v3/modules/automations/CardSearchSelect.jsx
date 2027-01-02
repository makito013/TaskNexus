import { useEffect, useId, useRef, useState } from 'react'
import { isComposingEvent } from '../../../../utils/imeComposition.js'
import Button from '../../components/Button/Button.jsx'
import Chip from '../../components/Chip/Chip.jsx'
import { CARD_OPTIONS_SEARCH_LIMIT, useCardOptions } from './useCardOptions.js'

// Combobox with a list (WAI-ARIA APG) to pick a card. The list opens INLINE (it pushes the content; nothing floats)
// and never holds the whole board: the 10 most recent without text, at most 20 matches with text (the server also caps
// it). "#132" works. Arrows move, Enter picks, Esc closes without picking.
//   value: { id, title?, column? } | null     onChange(card | null)     label: the visible label
export default function CardSearchSelect({ value, onChange, label = 'Qual card usar?', invalid = false, describedBy }) {
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(-1)
  const inputRef = useRef(null)
  const baseId = useId()
  const listId = `${baseId}-list`
  const { status, options, retry } = useCardOptions({ query, enabled: open && !value })
  const text = query.trim()

  useEffect(() => {
    setActive(options.length ? 0 : -1)
  }, [options])

  const pick = (card) => {
    onChange({ id: card.id, title: card.title, column: card.column })
    setOpen(false)
    setQuery('')
  }

  const onKeyDown = (event) => {
    if (event.key === 'Escape' && open) {
      event.preventDefault()
      event.stopPropagation()
      setOpen(false)
      return
    }
    if (isComposingEvent(event)) return
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      if (!open) setOpen(true)
      else if (options.length) setActive((current) => (current + 1) % options.length)
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      if (open && options.length) setActive((current) => (current - 1 + options.length) % options.length)
    } else if (event.key === 'Enter' && open && status === 'ready' && active >= 0 && options[active]) {
      event.preventDefault()
      pick(options[active])
    }
  }

  if (value) {
    return (
      <div className="v3-field v3-auto-card-picked">
        <span className="v3-field__label">{label}</span>
        <div className="v3-auto-card-picked__row">
          <Chip tone="id">#{value.id}</Chip>
          <span className="v3-type-body-sm v3-auto-card-picked__title">{value.title ?? 'Card escolhido'}</span>
          {value.column ? <Chip tone="neutral">{value.column}</Chip> : null}
          <Button
            variant="text"
            size="sm"
            className="v3-auto-touch"
            onClick={() => {
              onChange(null)
              window.setTimeout(() => inputRef.current?.focus(), 0)
            }}
          >
            Trocar
          </Button>
        </div>
      </div>
    )
  }

  const full = status === 'ready' && text !== '' && options.length >= CARD_OPTIONS_SEARCH_LIMIT
  return (
    <div className="v3-field v3-auto-card-select">
      <label className="v3-field__label" htmlFor={`${baseId}-input`}>{label}</label>
      <input
        id={`${baseId}-input`}
        ref={inputRef}
        className="v3-input"
        type="text"
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={open && active >= 0 ? `${baseId}-opt-${active}` : undefined}
        aria-invalid={invalid || undefined}
        aria-describedby={describedBy}
        autoComplete="off"
        spellCheck={false}
        placeholder="Título ou número do card"
        value={query}
        onFocus={() => setOpen(true)}
        onChange={(event) => {
          setQuery(event.target.value)
          setOpen(true)
        }}
        onKeyDown={onKeyDown}
        onBlur={() => setOpen(false)}
      />
      {open ? (
        <div className="v3-auto-card-select__pop" onMouseDown={(event) => event.preventDefault()}>
          <ul id={listId} role="listbox" aria-label="Cards" className="v3-auto-card-select__list">
            {options.map((card, index) => (
              <li
                key={card.id}
                id={`${baseId}-opt-${index}`}
                role="option"
                aria-selected={index === active}
                className={`v3-auto-card-select__option${index === active ? ' v3-auto-card-select__option--active' : ''}`}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => pick(card)}
              >
                <span className="v3-type-mono-sm v3-auto-card-select__id">#{card.id}</span>
                <span className="v3-type-body-sm v3-auto-card-select__title">{card.title}</span>
                <span className="v3-type-caption v3-auto-muted">{card.column}</span>
              </li>
            ))}
          </ul>
          <p className="v3-type-caption v3-auto-muted" aria-live="polite">
            {status === 'loading' ? 'Buscando cards…' : null}
            {status === 'ready' && options.length === 0 ? (text ? `Nenhum card encontrado para “${text}”.` : 'Nenhum card no Board.') : null}
            {status === 'ready' && options.length > 0 && text === '' ? 'Digite o título ou o número para buscar em todos os cards.' : null}
            {full ? `Mostrando os primeiros ${CARD_OPTIONS_SEARCH_LIMIT}. Continue digitando para filtrar.` : null}
          </p>
          {status === 'failed' ? (
            <p className="v3-msg v3-msg--err" role="alert">
              Não consegui buscar os cards.{' '}
              <Button variant="text" size="sm" onClick={retry}>Tentar de novo</Button>
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
