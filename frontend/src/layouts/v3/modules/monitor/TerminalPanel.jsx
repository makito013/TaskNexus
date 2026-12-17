import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Button from '../../components/Button/Button.jsx'
import { DialogIcon } from '../../components/Dialog/Dialog.jsx'
import TerminalFrame from '../chat/terminal/TerminalFrame.jsx'
import { isEndedRun, isWaitingRow } from './activityModel.js'
import { useFocusReturn } from './focusReturn.js'
import PanelHeader from './PanelHeader.jsx'
import ResultStrip from './ResultStrip.jsx'
import WaitingBlock from './WaitingBlock.jsx'
import TakeoverConfirm from './TakeoverConfirm.jsx'

// The closes of the automation terminal socket (contract C4) that end it for good: never reconnect by itself.
export const CLOSE_NORMAL = 1000 // after an {type: "error"} frame
export const CLOSE_FORBIDDEN = 4403
export const CLOSE_NOT_FOUND = 4404
export const CLOSE_TAKEN_OVER = 4409
const FINAL_CLOSES = [CLOSE_NORMAL, CLOSE_FORBIDDEN, CLOSE_NOT_FOUND, CLOSE_TAKEN_OVER]
const CONTROL_FRAMES = ['ready', 'busy', 'exited', 'error']
// A "busy" right after this same screen let go of the terminal (a reload, a remount) is usually its own old reader that
// the server has not released yet: the panel attaches once more after this pause before asking anything. It never
// takes over by itself.
export const BUSY_RECHECK_MS = 1000

export function terminalSocketUrl(attemptId) {
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
  return `${protocol}//${window.location.host}/ws/automation-terminal/${encodeURIComponent(attemptId)}`
}

// The reading of the panel:
//   reading   the terminal is open here (live, or the output kept after the end)
//   busy      another device reads it: an inline block offers "Assumir aqui" (never a black screen, never a retry)
//   declined  "Agora não" was chosen on the block
//   lost      another device took it over: the screen freezes as it was and offers "Assumir de volta" (never a retry)
//   gone      the server no longer keeps it (4404)
//   failed    the panel failed (an error frame, a refusal): "Tentar de novo"
function Blocked({ phase, onTakeover, onDecline, onRetry }) {
  if (phase === 'busy' || phase === 'declined') {
    return (
      <div className="v3-mon-panel__block">
        <DialogIcon name="lock" />
        <p className="v3-type-body-sm"><b>Este terminal está aberto em outro aparelho.</b></p>
        <p className="v3-type-caption v3-mon-muted">Só um aparelho lê o terminal por vez.</p>
        <div className="v3-mon-panel__block-actions">
          <Button variant="primary" size="sm" className="v3-mon-touch" onClick={onTakeover}>Assumir aqui</Button>
          {phase === 'busy' ? <Button variant="secondary" size="sm" className="v3-mon-touch" onClick={onDecline}>Agora não</Button> : null}
        </div>
      </div>
    )
  }
  if (phase === 'gone') {
    return <p className="v3-mon-panel__empty v3-type-body-sm">A saída deste terminal não está mais guardada.</p>
  }
  return (
    <div className="v3-mon-panel__block">
      <p className="v3-type-body-sm">Não consegui abrir este terminal.</p>
      <Button variant="secondary" size="sm" className="v3-mon-touch" onClick={onRetry}>Tentar de novo</Button>
    </div>
  )
}

// A terminal panel of the grid (codex and terminal runs), interactive, with ONE reader at a time (the server's rule):
// opening it where another device reads asks before taking it over. The panel never animates its size (fit() of xterm
// measures the final size) and the process follows the size of the panel.
//   attemptId: the attempt the socket attaches to (null while the run waits)
export default function TerminalPanel({ panelId, row, title, caption, attemptId, agentName, onUnpin, waiting = null }) {
  const articleRef = useRef(null)
  const takeoverRef = useRef(false)
  const [mount, setMount] = useState(0)
  // The attempt whose terminal the person asked to open again: it takes the focus when it mounts, until the server
  // answers "ready" (a first "busy" remounts it on the way there).
  const [askedAttempt, setAskedAttempt] = useState(null)
  const [phase, setPhase] = useState('reading')
  const [confirming, setConfirming] = useState(false)
  const [exitCode, setExitCode] = useState(null)
  const recheckedRef = useRef(false)
  const recheckTimerRef = useRef(null)
  useEffect(() => () => clearTimeout(recheckTimerRef.current), [])

  const handleFrame = useCallback((frame) => {
    if (frame.type === 'busy') {
      if (!recheckedRef.current && !takeoverRef.current) {
        recheckedRef.current = true
        recheckTimerRef.current = setTimeout(() => {
          // Who moved elsewhere during the pause keeps the focus: the request ends there.
          const active = document.activeElement
          if (active !== document.body && !articleRef.current?.contains(active)) setAskedAttempt(null)
          setMount((n) => n + 1)
        }, BUSY_RECHECK_MS)
        return
      }
      setPhase('busy')
    } else if (frame.type === 'ready') {
      takeoverRef.current = false // a reconnection after a network drop must not take the terminal back silently
      recheckedRef.current = false
      setAskedAttempt(null)
      if (frame.state === 'exited') setExitCode(typeof frame.exit_code === 'number' ? frame.exit_code : null)
    } else if (frame.type === 'exited') setExitCode(typeof frame.exit_code === 'number' ? frame.exit_code : null)
    else if (frame.type === 'error') setPhase('failed')
  }, [])

  const handleClose = useCallback((code) => {
    if (code === CLOSE_TAKEN_OVER) setPhase('lost')
    else if (code === CLOSE_NOT_FOUND) setPhase('gone')
    else setPhase((current) => (current === 'reading' ? 'failed' : current))
  }, [])

  const connection = useMemo(() => (attemptId ? {
    wsUrl: terminalSocketUrl(attemptId),
    initFrame: ({ cols, rows }) => ({ type: 'attach', takeover: takeoverRef.current, cols, rows }),
    controlFrameTypes: CONTROL_FRAMES,
    resetOnFrames: ['ready'],
    terminalCloseCodes: FINAL_CLOSES,
    onTerminalClose: handleClose,
    label: title,
  } : null), [attemptId, handleClose, title])

  const reopen = (takeover) => {
    takeoverRef.current = takeover
    setConfirming(false)
    setPhase('reading')
    setAskedAttempt(attemptId)
    setMount((n) => n + 1)
  }

  const leave = () => articleRef.current?.querySelector('.v3-mon-panel__head button')?.focus()

  const waitingRun = isWaitingRow(row)
  const titleRef = useRef(null)
  useFocusReturn(articleRef, { targetRef: titleRef, when: waitingRun })
  let body
  if (waitingRun) {
    body = <WaitingBlock row={row} waiting={waiting} />
  } else if (!attemptId) {
    let text = row ? 'Este terminal não chegou a abrir.' : 'Este item saiu da fila.'
    if (row?.status === 'queued') text = 'Na fila. Esperando vaga para abrir o terminal.'
    else if (row?.status === 'running' && row.origin === 'automation') text = 'Nova tentativa começou. Abrindo o terminal…'
    body = <p className="v3-mon-panel__empty v3-type-body-sm">{text}</p>
  } else if (phase === 'reading' || phase === 'lost') {
    body = (
      <div className="v3-mon-term">
        <TerminalFrame
          key={mount}
          agentName={agentName}
          folderLabel={title}
          connection={connection}
          autoFocus={askedAttempt !== null && askedAttempt === attemptId}
          onControlFrame={handleFrame}
          onLeave={leave}
        />
        {phase === 'lost' ? (
          <div className="v3-mon-term__lost v3-type-body-sm" role="group" aria-label="Leitura perdida">
            <span>Outro aparelho assumiu este terminal.</span>
            <Button variant="secondary" size="sm" className="v3-mon-touch" onClick={() => setConfirming(true)}>Assumir de volta</Button>
          </div>
        ) : null}
      </div>
    )
  } else {
    body = (
      <Blocked
        phase={phase}
        onTakeover={() => setConfirming(true)}
        onDecline={() => setPhase('declined')}
        onRetry={() => reopen(false)}
      />
    )
  }

  const ended = row && isEndedRun(row)
  return (
    <article ref={articleRef} className="v3-mon-panel v3-mon-panel--terminal" aria-labelledby={`${panelId}-title`}>
      <PanelHeader id={`${panelId}-title`} titleRef={titleRef} row={row} title={title} caption={caption} onUnpin={onUnpin} />
      <div className="v3-mon-panel__body v3-mon-panel__body--terminal">{body}</div>
      {ended ? <ResultStrip row={row} exitCode={exitCode} actions={waiting?.actions} notify={waiting?.notify} /> : null}
      <p className="v3-mon-panel__foot v3-type-caption">F6 sai do terminal · Tamanho do painel = tamanho do terminal</p>
      {confirming ? (
        <TakeoverConfirm titleId={`${panelId}-takeover`} onConfirm={() => reopen(true)} onCancel={() => setConfirming(false)} />
      ) : null}
    </article>
  )
}
