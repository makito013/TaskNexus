import { useEffect, useId, useRef, useState } from 'react'
import Button from '../../components/Button/Button.jsx'
import { DialogIcon } from '../../components/Dialog/Dialog.jsx'
import { describeSaveRefusal } from './runErrors.js'

export const TZDATA_MISSING_TEXT = 'O servidor está sem o pacote de fusos horários (tzdata). As automações de horário fixo (uma vez, todo dia, toda semana, N dias antes do prazo) não disparam. Só “A cada N minutos” funciona. Instale o pacote tzdata no servidor e reinicie.'

// The text of the banner for a zone that is not `ok`, by `timezone.status`; null when it is fine.
export function timezoneProblemText(timezone) {
  if (!timezone || timezone.status === 'ok') return null
  if (timezone.status === 'tzdata_missing') return TZDATA_MISSING_TEXT
  if (timezone.status === 'unknown_zone') return `O fuso “${timezone.name ?? ''}” não é reconhecido pelo servidor. As automações de horário fixo não disparam até você corrigir.`
  return 'Não consegui descobrir o fuso do servidor. As automações de horário fixo não disparam até você informar o fuso.'
}

// The names the browser knows, only as a hint for the field (the SERVER decides what is a zone). A browser without the
// function leaves the field without a list.
function suggestedZones() {
  try {
    return typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : []
  } catch {
    return []
  }
}

// The panel "Corrigir o fuso do servidor", inline (nothing floats). `scheduleInfo` is the hook (useScheduleInfo.js: the
// one writer of the zone). Saved: it closes through `onClose(true)`; Esc and "Cancelar" close through `onClose(false)`.
function TimezonePanel({ id, scheduleInfo, onClose }) {
  const timezone = scheduleInfo.info?.timezone ?? null
  const [mode, setMode] = useState(timezone?.source === 'configured' ? 'choose' : 'auto')
  const [name, setName] = useState(timezone?.source === 'configured' ? timezone.name : '')
  const [error, setError] = useState(null)
  const panelRef = useRef(null)
  const listId = useId()
  const zones = useRef(suggestedZones()).current
  const missing = timezone?.status === 'tzdata_missing'

  useEffect(() => {
    panelRef.current?.querySelector('input:not([disabled])')?.focus()
  }, [])

  const submit = async (target) => {
    setError(null)
    try {
      const saved = await scheduleInfo.save(target)
      onClose(true, saved)
    } catch (failure) {
      setError(failure?.status === 422 || failure?.code ? describeSaveRefusal(failure).message : 'Não consegui salvar o fuso. Tente de novo.')
    }
  }
  const save = () => {
    if (mode === 'auto') return submit(null)
    if (!name.trim()) {
      setError('Escreva o nome do fuso. Use o formato Região/Cidade, como America/Sao_Paulo.')
      return undefined
    }
    return submit(name.trim())
  }
  const onKeyDown = (event) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      onClose(false)
    }
  }

  return (
    <div id={id} ref={panelRef} role="group" aria-label="Corrigir o fuso do servidor" className="v3-auto-switchpanel v3-auto-tz__panel" onKeyDown={onKeyDown}>
      {missing ? (
        <p className="v3-type-body-sm">{TZDATA_MISSING_TEXT}</p>
      ) : (
        <>
          <div role="radiogroup" aria-label="Como o fuso é definido">
            <label className="v3-auto-choice">
              <input type="radio" name="tz-mode" checked={mode === 'auto'} onChange={() => setMode('auto')} />
              <span className="v3-type-body-sm">
                {`Automático. Usar o do computador${timezone?.source === 'detected' && timezone.name ? `: ${timezone.name}` : timezone?.detected_windows_id ? ` (${timezone.detected_windows_id})` : ''}`}
              </span>
            </label>
            <label className="v3-auto-choice">
              <input type="radio" name="tz-mode" checked={mode === 'choose'} onChange={() => setMode('choose')} />
              <span className="v3-type-body-sm">Escolher um fuso</span>
            </label>
          </div>
          {mode === 'choose' ? (
            <div className="v3-field">
              <label className="v3-field__label" htmlFor={`${id}-name`}>Nome do fuso</label>
              <input
                id={`${id}-name`}
                className="v3-input"
                value={name}
                list={zones.length > 0 ? listId : undefined}
                autoComplete="off"
                spellCheck={false}
                aria-invalid={error ? 'true' : undefined}
                aria-describedby={`${id}-help`}
                onChange={(event) => setName(event.target.value)}
              />
              {zones.length > 0 ? <datalist id={listId}>{zones.map((zone) => <option key={zone} value={zone} />)}</datalist> : null}
              <span id={`${id}-help`} className="v3-field__help">Use o formato Região/Cidade, como America/Sao_Paulo.</span>
            </div>
          ) : null}
          <p className="v3-type-body-sm">Trocar o fuso recalcula os horários de todas as automações. Nada é marcado como perdido por causa da troca.</p>
        </>
      )}
      {error ? <p className="v3-msg v3-msg--err" role="alert">{error}</p> : null}
      <div className="v3-auto-inline-actions">
        {missing ? null : (
          <Button variant="primary" size="sm" className="v3-auto-touch" aria-busy={scheduleInfo.saving ? 'true' : undefined} disabled={scheduleInfo.saving} onClick={save}>
            {scheduleInfo.saving ? 'Salvando…' : 'Salvar fuso'}
          </Button>
        )}
        {!missing && timezone?.source === 'configured' ? (
          <Button variant="secondary" size="sm" className="v3-auto-touch" disabled={scheduleInfo.saving} onClick={() => submit(null)}>Voltar ao automático</Button>
        ) : null}
        <Button variant="secondary" size="sm" className="v3-auto-touch" onClick={() => onClose(false)}>{missing ? 'Fechar' : 'Cancelar'}</Button>
      </div>
    </div>
  )
}

// The line of the zone inside the card "Quando dispara" of a wall-clock kind: the name and where it came from, the warning
// when its offset disagrees with the computer's, and "Corrigir fuso". `toast` is the toast of the screen.
export default function TimezoneBlock({ scheduleInfo, toast, buttonId: givenButtonId = null }) {
  const [open, setOpen] = useState(false)
  const ownButtonId = useId()
  const buttonId = givenButtonId ?? ownButtonId
  const panelId = useId()
  const timezone = scheduleInfo.info?.timezone ?? null

  const close = (saved, zone) => {
    setOpen(false)
    window.setTimeout(() => document.getElementById(buttonId)?.focus(), 0)
    if (saved && zone) toast?.push({ text: `Fuso do servidor: ${zone.name ?? 'automático'}. Os horários foram recalculados.`, kind: 'info' })
  }

  if (scheduleInfo.status === 'failed') {
    return (
      <div className="v3-auto-tz">
        <p className="v3-type-body-sm">Não consegui ler o fuso do servidor.</p>
        <Button variant="text" size="sm" className="v3-auto-touch" onClick={scheduleInfo.refetch}>Tentar de novo</Button>
      </div>
    )
  }
  if (!timezone) return <div className="v3-auto-tz"><p className="v3-type-body-sm v3-auto-muted">Lendo o fuso do servidor…</p></div>

  const where = timezone.status !== 'ok' ? (timezone.status === 'unknown_zone' ? `“${timezone.name}” não reconhecido` : timezone.status === 'tzdata_missing' ? 'indisponível' : 'não detectado')
    : null
  return (
    <div className="v3-auto-tz">
      <p className="v3-type-body-sm">
        {'Fuso do servidor: '}
        {where ? <b>{where}</b> : <><b>{timezone.name}</b>{` (${timezone.source === 'configured' ? 'escolhido por você' : 'detectado'})`}</>}
      </p>
      <p className="v3-type-caption v3-auto-muted">Vale para todas as automações de horário. Os horários desta tela são os do servidor.</p>
      {timezone.offset_mismatch ? (
        <div className="v3-callout v3-callout--warn" role="note">
          <DialogIcon name="alert" />
          <p>O deslocamento deste fuso não bate com o do relógio do computador. Se não foi de propósito, corrija o fuso.</p>
        </div>
      ) : null}
      <Button
        id={buttonId}
        variant="text"
        size="sm"
        className="v3-auto-touch"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={() => setOpen((value) => !value)}
      >
        Corrigir fuso
      </Button>
      {open ? <TimezonePanel id={panelId} scheduleInfo={scheduleInfo} onClose={close} /> : null}
    </div>
  )
}

// The banner of a zone in trouble (`tzdata_missing`, `unknown_zone`, `undetected`): at the top of the list, in the editor
// and in the block of the monitor. A note (it persists), text first. `relevant`: there is a wall-clock automation (or the editor is
// on one). It leaves by itself when the zone is `ok` again.
export function TimezoneBanner({ scheduleInfo, toast, relevant = true }) {
  const [open, setOpen] = useState(false)
  const buttonId = useId()
  const panelId = useId()
  const timezone = scheduleInfo?.info?.timezone ?? null
  const text = timezoneProblemText(timezone)
  if (!relevant || !text) return null
  const close = (saved, zone) => {
    setOpen(false)
    window.setTimeout(() => document.getElementById(buttonId)?.focus(), 0)
    if (saved && zone) toast?.push({ text: `Fuso do servidor: ${zone.name ?? 'automático'}. Os horários foram recalculados.`, kind: 'info' })
  }
  return (
    <div className="v3-auto-tzbanner" role="note">
      <div className="v3-callout v3-callout--warn">
        <DialogIcon name="alert" />
        <p>{text}</p>
      </div>
      {timezone.status === 'tzdata_missing' ? null : (
        <Button id={buttonId} variant="secondary" size="sm" className="v3-auto-touch" aria-expanded={open} aria-controls={open ? panelId : undefined} onClick={() => setOpen((value) => !value)}>
          Corrigir fuso
        </Button>
      )}
      {open ? <TimezonePanel id={panelId} scheduleInfo={scheduleInfo} onClose={close} /> : null}
    </div>
  )
}
