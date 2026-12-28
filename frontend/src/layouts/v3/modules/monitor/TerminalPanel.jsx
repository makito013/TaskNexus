import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import Button from '../../components/Button/Button.jsx'
import { DialogIcon } from '../../components/Dialog/Dialog.jsx'
import { usePersonLeft } from '../../usePersonLeft.js'
import { hasPendingAttention } from '../automations/runStates.js'
import TerminalFrame from '../chat/terminal/TerminalFrame.jsx'
import { TERMINAL_FONT_SIZE } from '../chat/terminal/terminalTheme.js'
import { useOnScreen } from './useOnScreen.js'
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
// The block is focusable (tabIndex -1): when the control that had the focus left with the terminal, the focus lands on
// what the panel says now, never on <body> (blockRef).
function Blocked({ phase, blockRef, onTakeover, onDecline, onRetry }) {
  if (phase === 'busy' || phase === 'declined') {
    return (
      <div ref={blockRef} className="v3-mon-panel__block" tabIndex={-1}>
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
    return <p ref={blockRef} className="v3-mon-panel__empty v3-type-body-sm" tabIndex={-1}>A saída deste terminal não está mais guardada.</p>
  }
  return (
    <div ref={blockRef} className="v3-mon-panel__block" tabIndex={-1}>
      <p className="v3-type-body-sm">Não consegui abrir este terminal.</p>
      <Button variant="secondary" size="sm" className="v3-mon-touch" onClick={onRetry}>Tentar de novo</Button>
    </div>
  )
}

// The size the terminal would take in this body (C152): an estimate from the box and the xterm cell, never a terminal
// mounted only to measure. Null when the box has no size (not laid out yet).
const CELL_WIDTH_RATIO = 0.6
const CELL_HEIGHT_RATIO = 1.2
export function estimateTerminalSize(width, height) {
  if (!(width > 0) || !(height > 0)) return null
  const cols = Math.floor(width / (TERMINAL_FONT_SIZE * CELL_WIDTH_RATIO))
  const rows = Math.floor(height / (TERMINAL_FONT_SIZE * CELL_HEIGHT_RATIO))
  return cols > 0 && rows > 0 ? { cols, rows } : null
}

// The panel while its terminal is not connected (the phone connects one at a time, by a gesture: attaching sends the
// size of this panel and resizes the real process, which the other device sees).
function Disconnected({ bodyRef, released, onConnect }) {
  const [size, setSize] = useState(null)
  useLayoutEffect(() => {
    const box = bodyRef.current?.getBoundingClientRect?.()
    setSize(box ? estimateTerminalSize(box.width, box.height) : null)
  }, [bodyRef])
  const hint = size
    ? `Ao conectar, o terminal passa a ter o tamanho deste painel (cerca de ${size.cols}x${size.rows}) e muda no outro aparelho.`
    : 'Ao conectar, o terminal passa a ter o tamanho deste painel e muda no outro aparelho.'
  return (
    <div className="v3-mon-panel__block v3-mon-connect">
      {released ? <p className="v3-mon-connect__released v3-type-caption">Desconectado para poupar bateria e rede.</p> : null}
      <p className="v3-type-body-sm"><b>Terminal desconectado.</b></p>
      <Button variant="secondary" size="lg" className="v3-mon-connect__button" onClick={onConnect}>Tocar para conectar</Button>
      <p className="v3-type-caption v3-mon-muted">{hint}</p>
    </div>
  )
}

// A terminal panel of the grid (codex and terminal runs), interactive, with ONE reader at a time (the server's rule):
// opening it where another device reads asks before taking it over. The panel never animates its size (fit() of xterm
// measures the final size) and the process follows the size of the panel.
//   attemptId: the attempt the socket attaches to (null while the run waits)
//   connect: the gate of the connection (C26.5), decided by the grid (LiveGrid); false = no TerminalFrame, the panel
//            offers "Tocar para conectar" (onConnect). onVisibleChange(visible): whether the panel is on screen.
//   onReadingChange(reading): whether its terminal is mounted and reading here (not waiting, queued, blocked or gone),
//            so the grid knows which one is really connected when it falls to the phone (C144).
export default function TerminalPanel({
  panelId, row, title, caption, attemptId, agentName, onUnpin, waiting = null, connect = true, onConnect = null, onVisibleChange = null,
  onReadingChange = null,
}) {
  const articleRef = useRef(null)
  const bodyRef = useRef(null)
  const onScreen = useOnScreen(articleRef)
  const visibleRef = useRef(onVisibleChange)
  visibleRef.current = onVisibleChange
  useEffect(() => {
    visibleRef.current?.(onScreen)
  }, [onScreen])
  const takeoverRef = useRef(false)
  const [mount, setMount] = useState(0)
  // The attempt whose terminal the person asked to open again: it takes the focus when it mounts, until the server
  // answers "ready" (a first "busy" remounts it on the way there).
  const [askedAttempt, setAskedAttempt] = useState(null)
  // Several grids on one page: the terminal mounts only after its fonts load, so a person who went to another grid meanwhile
  // keeps the focus there (the request ends).
  usePersonLeft(articleRef, () => setAskedAttempt(null))
  const [phase, setPhase] = useState('reading')
  const [confirming, setConfirming] = useState(false)
  // It was connected here and the gate closed (another terminal took the turn, or it left the screen).
  const [released, setReleased] = useState(false)
  const [lastConnect, setLastConnect] = useState(connect)
  if (lastConnect !== connect) {
    setLastConnect(connect)
    setReleased(!connect)
    // An opened gate starts a fresh reading (what the last connection ended in is stale now).
    if (connect) {
      setPhase('reading')
      setConfirming(false)
    }
  }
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

  // "Tocar para conectar": the same way as "Tentar de novo" (the terminal takes the focus when it mounts, the button that
  // had it goes away), without taking over; the grid opens the gate.
  const connectHere = () => {
    recheckedRef.current = false
    reopen(false)
    onConnect?.()
  }

  const leave = () => articleRef.current?.querySelector('.v3-mon-panel__head button')?.focus()

  const waitingRun = isWaitingRow(row)
  const titleRef = useRef(null)
  useFocusReturn(articleRef, { targetRef: titleRef, when: `${waitingRun}:${row ? hasPendingAttention(row) : false}` })
  // The reading ends blocked (busy, gone, failed) while the focus was in this panel (the terminal it had, or "Tocar para
  // conectar" that went away): the focus goes to the block. A focus the person moved elsewhere is never touched.
  const blockRef = useRef(null)
  useFocusReturn(articleRef, { targetRef: blockRef, when: phase })
  let body
  let reading = false
  if (waitingRun) {
    body = <WaitingBlock row={row} waiting={waiting} />
  } else if (!attemptId) {
    let text = row ? 'Este terminal não chegou a abrir.' : 'Este item não tem atividade recente.'
    if (row?.status === 'queued') text = 'Na fila. Esperando vaga para abrir o terminal.'
    else if (row?.status === 'running' && row.origin === 'automation') text = 'Nova tentativa começou. Abrindo o terminal…'
    body = <p className="v3-mon-panel__empty v3-type-body-sm">{text}</p>
  } else if (!connect && row) {
    body = <Disconnected bodyRef={bodyRef} released={released} onConnect={connectHere} />
  } else if (phase === 'reading' || phase === 'lost') {
    reading = phase === 'reading'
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
        blockRef={blockRef}
        onTakeover={() => setConfirming(true)}
        onDecline={() => setPhase('declined')}
        onRetry={() => reopen(false)}
      />
    )
  }

  const readingRef = useRef(onReadingChange)
  readingRef.current = onReadingChange
  useEffect(() => {
    readingRef.current?.(reading)
  }, [reading])
  // On unmount the panel is no longer reading: the grid must not keep its (old) key in the map as connected.
  useEffect(() => () => readingRef.current?.(false), [])

  const ended = row && isEndedRun(row)
  return (
    <article ref={articleRef} className="v3-mon-panel v3-mon-panel--terminal" aria-labelledby={`${panelId}-title`}>
      <PanelHeader id={`${panelId}-title`} titleRef={titleRef} row={row} title={title} caption={caption} onUnpin={onUnpin} />
      <div ref={bodyRef} className="v3-mon-panel__body v3-mon-panel__body--terminal">{body}</div>
      {ended ? <ResultStrip row={row} exitCode={exitCode} actions={waiting?.actions} notify={waiting?.notify} /> : null}
      <p className="v3-mon-panel__foot v3-type-caption">F6 sai do terminal · Tamanho do painel = tamanho do terminal</p>
      {confirming ? (
        <TakeoverConfirm titleId={`${panelId}-takeover`} onConfirm={() => reopen(true)} onCancel={() => setConfirming(false)} />
      ) : null}
    </article>
  )
}
