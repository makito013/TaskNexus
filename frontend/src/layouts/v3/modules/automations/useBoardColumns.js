import { useCallback, useEffect, useRef, useState } from 'react'
import { api } from '../../../../services/api.js'

// The columns of the Board (GET /api/board/columns), for the "Coluna de destino" parameter of "Rodar agora". The
// server accepts a column by its label or its slug and tells `column_not_found` when it is neither.
//   -> { status: 'idle' | 'loading' | 'ready' | 'failed', columns: [{ slug, label, isDone }], retry }
// `isDone` is the done column of the Board (the server already sends it): a `before_due` filter never lists it.
export function useBoardColumns({ enabled }) {
  const [state, setState] = useState({ status: 'idle', columns: [] })
  const ticketRef = useRef(0)

  const read = useCallback(() => {
    ticketRef.current += 1
    const ticket = ticketRef.current
    setState((current) => ({ status: 'loading', columns: current.columns }))
    return api.fetchBoardColumns().then(
      (columns) => {
        if (ticket === ticketRef.current) setState({ status: 'ready', columns: columns.map(({ slug, label, is_done: isDone }) => ({ slug, label, isDone: Boolean(isDone) })) })
      },
      () => {
        if (ticket === ticketRef.current) setState({ status: 'failed', columns: [] })
      },
    )
  }, [])

  useEffect(() => {
    if (!enabled) return undefined
    read()
    return () => {
      ticketRef.current += 1
    }
  }, [enabled, read])

  return { ...state, retry: read }
}
