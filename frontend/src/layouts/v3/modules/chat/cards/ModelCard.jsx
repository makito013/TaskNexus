import { useCallback, useEffect, useRef, useState } from 'react'
import Button from '../../../components/Button/Button.jsx'
import { chatApi } from '../../../../../services/chatApi.js'

// "Modelo desta conversa" (Designer 5.4), opened by /model or by the model chip of the header. It reads
// the catalog (GET /api/chat/models, the enabled entries) and asks the conversation to switch with
// `setModel(value)` (the `set_model` frame; it returns the request id, or null when there is no socket).
//
// Vocabulary: the conversation reports the model by the alias the user chose and then by the name the
// CLI resolved ("haiku" then "claude-haiku-4-5-..."). A catalog entry is "the current one" when its
// value equals the reported model or, when no value equals it, is contained in it. An apply is confirmed
// only when `currentModel` becomes exactly the requested value (other changes, like the `init` of the
// default model, are not an answer), and the card shows the NAME OF THE ENTRY that was chosen (never the
// resolved name). The error is a `command.rejected` with the request id of the apply, or no answer within
// APPLY_TIMEOUT_MS. A confirmation that arrives after a timeout or a `process_error` still counts: a start
// in flight can take longer than the card waits.
//
//   currentModel   state.model of the conversation
//   rejected       state.rejected of the conversation ({ requestId, code, message } | null)
//   disabled       the chat refused (spawn / resume / engine): the card cannot apply anything
//   setModel(value) -> requestId | null
//   cancelRequest(requestId)  takes back a frame still queued when the card gives up on it
//   onClose()
export function isCurrentModel(entryValue, currentModel) {
  if (!entryValue || !currentModel) return false
  const value = String(entryValue).toLowerCase()
  const current = String(currentModel).toLowerCase()
  return current === value || current.includes(value)
}

export const APPLY_TIMEOUT_MS = 35000

// The failures after which the requested model may still be applied.
const RECOVERABLE_REASONS = new Set(['timeout', 'process_error'])
const noCancel = () => false

function entryName(entry) {
  return entry.display_name || entry.value
}

export default function ModelCard({ currentModel, rejected = null, disabled = false, setModel, cancelRequest = noCancel, onClose }) {
  const [catalog, setCatalog] = useState({ status: 'loading', entries: [] })
  const [attempt, setAttempt] = useState(0)
  // { value, name, requestId, phase: 'applying' | 'applied' | 'error', reason }
  const [apply, setApply] = useState(null)
  const [focusIndex, setFocusIndex] = useState(0)
  const itemRefs = useRef([])
  const titleRef = useRef(null)

  useEffect(() => {
    let cancelled = false
    setCatalog({ status: 'loading', entries: [] })
    chatApi.fetchModels().then(
      (list) => {
        if (cancelled) return
        const entries = (Array.isArray(list) ? list : []).filter((entry) => entry && entry.enabled !== false && entry.value)
        setCatalog({ status: entries.length > 0 ? 'ready' : 'empty', entries })
      },
      () => {
        if (!cancelled) setCatalog({ status: 'empty', entries: [] })
      },
    )
    return () => {
      cancelled = true
    }
  }, [attempt])

  useEffect(() => {
    titleRef.current?.focus()
  }, [])

  // The confirmation and the refusal of an apply. The confirmation is checked first.
  useEffect(() => {
    if (!apply || apply.phase === 'applied') return
    const awaited = apply.phase === 'applying'
      || (apply.requestId !== null && RECOVERABLE_REASONS.has(apply.reason))
    if (awaited && currentModel === apply.value) {
      setApply((current) => (current ? { ...current, phase: 'applied' } : current))
    } else if (apply.phase === 'applying' && rejected && rejected.requestId === apply.requestId) {
      setApply((current) => (current ? { ...current, phase: 'error', reason: rejected.code } : current))
    }
  }, [apply, currentModel, rejected])

  // The clock of an apply in flight. Its own effect, so that other changes of the model never restart it.
  const pendingRequestId = apply?.phase === 'applying' ? apply.requestId : null
  useEffect(() => {
    if (pendingRequestId === null) return undefined
    const timer = setTimeout(() => {
      cancelRequest(pendingRequestId)
      setApply((current) => (current ? { ...current, phase: 'error', reason: 'timeout' } : current))
    }, APPLY_TIMEOUT_MS)
    return () => clearTimeout(timer)
  }, [pendingRequestId, cancelRequest])

  const exactIndex = catalog.entries.findIndex((entry) => entry.value === currentModel)
  const currentIndex = exactIndex >= 0
    ? exactIndex
    : catalog.entries.findIndex((entry) => isCurrentModel(entry.value, currentModel))
  useEffect(() => {
    setFocusIndex(currentIndex >= 0 ? currentIndex : 0)
  }, [currentIndex, catalog.entries.length])

  const applying = apply?.phase === 'applying'
  const choose = useCallback(
    (entry) => {
      if (disabled || applying || entry.value === currentModel) return
      const requestId = setModel(entry.value)
      setApply({ value: entry.value, name: entryName(entry), requestId, phase: requestId === null ? 'error' : 'applying' })
    },
    [applying, currentModel, disabled, setModel],
  )

  const move = (delta) => {
    const count = catalog.entries.length
    if (count === 0) return
    const next = (focusIndex + delta + count) % count
    setFocusIndex(next)
    itemRefs.current[next]?.focus()
  }
  const onItemKey = (event, entry) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowRight') {
      event.preventDefault()
      move(1)
    } else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') {
      event.preventDefault()
      move(-1)
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      choose(entry)
    }
  }
  const onKeyDown = (event) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      onClose()
    }
  }

  const currentEntry = catalog.entries[currentIndex]
  const exactEntry = catalog.entries[exactIndex]
  return (
    <section className="v3-chat-model" role="group" aria-label="Modelo desta conversa" onKeyDown={onKeyDown}>
      <header className="v3-chat-model__head">
        <h2 ref={titleRef} tabIndex={-1} className="v3-chat-model__title">Modelo desta conversa</h2>
        <Button size="sm" variant="text" onClick={onClose}>Fechar</Button>
      </header>
      <p className="v3-chat-model__sub v3-type-caption">A troca vale a partir da próxima resposta. A conversa não reinicia.</p>
      <p className="v3-chat-model__note v3-type-body-sm">
        Atual: {exactEntry ? entryName(exactEntry) : currentModel || 'Padrão do agente'}
      </p>

      {disabled ? <p className="v3-chat-model__note v3-type-body-sm">O chat está indisponível.</p> : null}

      {catalog.status === 'loading' ? (
        <div role="status" aria-busy="true">
          <span className="v3-chat-sr-only">Carregando modelos…</span>
          {[0, 1, 2].map((item) => <span key={item} className="v3-chat-model__skeleton" aria-hidden="true" />)}
        </div>
      ) : null}

      {catalog.status === 'empty' ? (
        <div className="v3-chat-model__empty">
          <p className="v3-type-body-sm">Nenhum modelo disponível agora.</p>
          <Button size="sm" onClick={() => setAttempt((count) => count + 1)}>Tentar de novo</Button>
        </div>
      ) : null}

      {catalog.status === 'ready' ? (
        <div role="radiogroup" aria-label="Modelos disponíveis" className="v3-chat-model__list">
          {catalog.entries.map((entry, index) => {
            const current = exactIndex >= 0 ? index === exactIndex : isCurrentModel(entry.value, currentModel)
            const busy = applying && apply.value === entry.value
            return (
              <button
                key={entry.value}
                ref={(node) => { itemRefs.current[index] = node }}
                type="button"
                role="radio"
                aria-checked={current}
                aria-busy={busy ? 'true' : undefined}
                aria-disabled={disabled || (applying && !busy) ? 'true' : undefined}
                tabIndex={index === focusIndex ? 0 : -1}
                className={`v3-chat-model__item${current ? ' v3-chat-model__item--current' : ''}`}
                onFocus={() => setFocusIndex(index)}
                onKeyDown={(event) => onItemKey(event, entry)}
                onClick={() => choose(entry)}
              >
                <span className="v3-chat-model__radio" aria-hidden="true" />
                <span className="v3-chat-model__text">
                  <span className="v3-chat-model__name">
                    {entryName(entry)}
                    {current ? <span className="v3-chat-model__badge v3-type-caption"> atual</span> : null}
                  </span>
                  {entry.description ? <span className="v3-chat-model__desc v3-type-caption">{entry.description}</span> : null}
                </span>
                {busy ? <span className="v3-type-caption">Aplicando…</span> : null}
              </button>
            )
          })}
        </div>
      ) : null}

      {apply?.phase === 'applied' ? (
        <p className="v3-chat-model__result v3-chat-model__result--ok v3-type-body-sm" role="status">
          Modelo trocado para {apply.name}. Vale a partir da próxima resposta.
        </p>
      ) : null}
      {apply?.phase === 'error' ? (
        <p className="v3-chat-model__result v3-chat-model__result--err v3-type-body-sm" role="alert">
          Não foi possível trocar o modelo. O modelo atual continua {currentEntry ? entryName(currentEntry) : currentModel || 'Padrão do agente'}.
        </p>
      ) : null}
    </section>
  )
}
