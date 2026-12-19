import { useCallback, useEffect, useRef, useState } from 'react'
import Button from '../../components/Button/Button.jsx'
import AgentBubble from '../chat/bubbles/AgentBubble.jsx'
import SystemRow from '../chat/bubbles/SystemRow.jsx'
import UserBubble from '../chat/bubbles/UserBubble.jsx'
import { isEndedRun, isWaitingRow } from './activityModel.js'
import { useFocusReturn } from './focusReturn.js'
import PanelHeader from './PanelHeader.jsx'
import ResultStrip from './ResultStrip.jsx'
import WaitingBlock from './WaitingBlock.jsx'
import { PANEL_EVENTS, useChatPanelFeed } from './useChatPanelFeed.js'
import { useOnScreen } from './useOnScreen.js'

const FAILED_STATES = new Set(['failed', 'forbidden', 'too_many_readers', 'offline'])
// The conversation is gone (card 415: the chats of the automations are erased 30 days after their run): nothing to
// retry and nothing to open, only "Desafixar" is left.
const GONE_STATE = 'not_found'

// The thread of a panel: the same bubbles as the chat, compact, in a log that is NOT live (the screen has one status
// region; a log per panel would talk over each other). Read only: no card can be decided here.
function Thread({ state, title, agentName, truncated }) {
  if (state.messages.length === 0) return <p className="v3-mon-panel__empty v3-type-body-sm">Ainda sem mensagens.</p>
  return (
    <>
      {truncated ? (
        <p className="v3-mon-panel__note v3-type-caption">Mostrando os últimos {PANEL_EVENTS} eventos. Abrir completo para ver tudo.</p>
      ) : null}
      {state.messages.map((item) => {
        if (item.kind === 'user') return <UserBubble key={item.id} message={item} />
        if (item.kind === 'agent') return <AgentBubble key={item.id} message={item} agentName={agentName} toolsById={state.toolsById} />
        return <SystemRow key={item.id} item={item} />
      })}
      <span className="v3-mon-sr-only">Fim da conversa de {title}.</span>
    </>
  )
}

function Feed({ sessionKey, onScreen, title, agentName, onRetry, onGone }) {
  const { state, connection, truncated } = useChatPanelFeed(sessionKey, { enabled: onScreen })
  const failed = FAILED_STATES.has(connection.state)
  const gone = connection.state === GONE_STATE
  useEffect(() => {
    if (gone) onGone()
  }, [gone, onGone])
  const waiting = state.cards.some((card) => card.status === 'pending')
  let note = null
  if (!onScreen) note = 'Pausado: fora da tela. Volta sozinho ao rolar até aqui.'
  else if (connection.state === 'connecting') note = state.messages.length ? 'Retomando…' : 'Conectando…'
  else if (connection.state === 'reconnecting') note = 'Reconectando…'
  return (
    <>
      <div className="v3-mon-panel__log" role="log" aria-live="off" tabIndex={0} aria-label={`Conversa de ${title}`}>
        {gone ? (
          <div className="v3-mon-panel__block">
            <p className="v3-type-body-sm">Este chat foi removido. Execuções de automação antigas são apagadas depois de 30 dias.</p>
          </div>
        ) : failed ? (
          <div className="v3-mon-panel__block">
            <p className="v3-type-body-sm">Não consegui acompanhar este chat.</p>
            <Button variant="secondary" size="sm" className="v3-mon-touch" onClick={onRetry}>Tentar de novo</Button>
          </div>
        ) : <Thread state={state} title={title} agentName={agentName} truncated={truncated} />}
      </div>
      {note ? <p className="v3-mon-panel__status v3-type-caption">{note}</p> : null}
      {waiting ? <p className="v3-mon-panel__waiting v3-type-body-sm">Esperando você. Abra o chat para responder.</p> : null}
    </>
  )
}

// A chat panel of the grid (Claude runs and chats of a project): the last 200 events, live while it is on screen, the
// connection closed while it is not. Read only, also for a manual chat in phase 1 ("Abrir completo" answers).
//   row: the row of the activity (null when it left the queue); sessionKey: the conversation (null while a run waits)
//   connect: false while the panel sits in a hidden view (the phone's other view): no connection at all, not even the
//   one of the first render, before the observer answers
export default function ChatPanel({ panelId, row, title, caption, sessionKey, agentName = 'Claude', onUnpin, onOpenFull, onSeeDenied, waiting = null, connect = true }) {
  const ref = useRef(null)
  const onScreen = useOnScreen(ref) && connect
  const [retry, setRetry] = useState(0)
  // `gone` belongs to one chat key: a panel pointed at another key (new attempt) starts clean.
  const [goneKey, setGoneKey] = useState(null)
  const gone = goneKey !== null && goneKey === sessionKey
  const markGone = useCallback(() => setGoneKey(sessionKey), [sessionKey])
  const automation = row?.origin === 'automation'
  // A run that waits keeps the ref of the failed attempt: no connection is opened for it.
  const waitingRun = isWaitingRow(row)
  const titleRef = useRef(null)
  useFocusReturn(ref, { targetRef: titleRef, when: waitingRun })
  const liveKey = waitingRun ? null : sessionKey
  let body
  if (waitingRun) {
    body = <WaitingBlock row={row} waiting={waiting} />
  } else if (liveKey) {
    body = <Feed key={retry} sessionKey={liveKey} onScreen={onScreen} title={title} agentName={agentName} onRetry={() => setRetry((n) => n + 1)} onGone={markGone} />
  } else if (row?.status === 'running' && automation) {
    body = <p className="v3-mon-panel__empty v3-type-body-sm">Nova tentativa começou. Abrindo o chat…</p>
  } else if (row?.status === 'queued') {
    body = <p className="v3-mon-panel__empty v3-type-body-sm">Na fila. Esperando vaga para abrir o chat.</p>
  } else {
    body = <p className="v3-mon-panel__empty v3-type-body-sm">{row ? 'Este chat não chegou a abrir.' : 'Este item saiu da fila.'}</p>
  }
  return (
    <article ref={ref} className="v3-mon-panel v3-mon-panel--chat" aria-labelledby={`${panelId}-title`}>
      <PanelHeader id={`${panelId}-title`} titleRef={titleRef} row={row} title={title} caption={caption} onOpenFull={liveKey && !gone ? onOpenFull : null} onUnpin={onUnpin} />
      <div className="v3-mon-panel__body">{body}</div>
      {row && isEndedRun(row) ? <ResultStrip row={row} onSeeDenied={onSeeDenied} actions={waiting?.actions} notify={waiting?.notify} /> : null}
      <p className="v3-mon-panel__foot v3-type-caption">
        {automation ? 'Execução de automação: só acompanhamento.' : 'Só leitura. Abra completo para responder.'}
      </p>
    </article>
  )
}
