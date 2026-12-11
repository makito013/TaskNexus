import { useEffect, useReducer, useState } from 'react'
import { chatApi } from '../../../../services/chatApi.js'
import { connect } from '../../../../services/chatSocket.js'
import { createChatState, reduceChat } from '../../../../utils/chatEvents.js'

// How many events a panel of the grid replays: the tail of the conversation, never the whole log.
export const PANEL_EVENTS = 200

const RESET = { type: 'panel.reset' }
function reducer(state, action) {
  return action.type === RESET.type ? createChatState() : reduceChat(state, action)
}

// The READ-ONLY tail of one conversation for a panel of the monitor: the last 200 events and the live ones, folded by
// the same reducer as the chat screen. The second owner of the chat socket (chatWriteGuard.test.js): it never sends a
// frame (no ack, no decision, no message), so a panel never moves the conversation.
//   enabled: false closes the socket (the panel is off screen) and keeps what was read
//   -> { state, connection: { state }, truncated }   truncated: there are older events than the ones shown
export function useChatPanelFeed(sessionKey, { enabled = true } = {}) {
  const [state, dispatch] = useReducer(reducer, undefined, createChatState)
  const [connection, setConnection] = useState({ state: 'idle' })
  const [truncated, setTruncated] = useState(false)

  useEffect(() => {
    if (!sessionKey || !enabled) {
      setConnection({ state: 'idle' })
      return undefined
    }
    let active = true
    let socket = null
    setConnection({ state: 'connecting' })
    // The newest seq first (one event of the log), so the socket replays only the tail.
    chatApi.fetchEvents(sessionKey, { since: 0, limit: 1 }).then(
      (page) => {
        if (!active) return
        const lastSeq = Number(page?.last_seq) || 0
        const since = Math.max(0, lastSeq - PANEL_EVENTS)
        dispatch(RESET)
        setTruncated(since > 0)
        socket = connect(sessionKey, {
          since,
          onEvent: (frame) => {
            if (active) dispatch(frame)
          },
          onStatus: (status) => {
            if (active) setConnection(status)
          },
        })
      },
      (error) => {
        if (active) setConnection({ state: error?.status === 404 ? 'not_found' : 'failed' })
      },
    )
    return () => {
      active = false
      socket?.close()
    }
  }, [sessionKey, enabled])

  return { state, connection, truncated }
}
