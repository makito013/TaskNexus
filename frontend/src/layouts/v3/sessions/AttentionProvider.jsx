import { useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../../../services/api.js'
import { readSeenAt, subscribeSeenAt } from '../modules/automations/runsSeen.js'
import { useAttentionRuns } from '../modules/automations/useAttentionRuns.js'
import { resolveProjectName } from '../modules/chat/useProjectName.js'
import { resolveKey } from '../modules/projects/registryIndex.js'
import { useWorkspaceRegistry } from '../modules/projects/useWorkspaceRegistry.js'
import { buildAttentionItems, compareAttentionItems } from './attentionItems.js'
import { POLL_INTERVAL_MS } from './sessionsPoll.js'
import { AttentionContext } from './useAttention.js'
import { useProjectsSessions } from './useProjectsSessions.js'

const NO_AGENTS = Object.freeze([])

// The agents, for their names: read once, and again every 7 s of a visible tab until it works.
function useAgents() {
  const [agents, setAgents] = useState(NO_AGENTS)

  useEffect(() => {
    let cancelled = false
    let timer = null
    const read = async () => {
      try {
        const list = await api.fetchAgents()
        if (!Array.isArray(list)) throw new Error('GET /api/agents answered without a list')
        if (!cancelled) setAgents(list)
      } catch {
        // The ids stand in for the names meanwhile.
        if (!cancelled) timer = setTimeout(retry, POLL_INTERVAL_MS)
      }
    }
    const retry = () => {
      if (document.hidden) timer = setTimeout(retry, POLL_INTERVAL_MS)
      else void read()
    }
    void read()
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [])

  return agents
}

// The registry reads once, and this provider lives as long as the shell: a failed first read is tried again.
function useRetriedRegistry() {
  const registry = useWorkspaceRegistry()
  const { status, refetch } = registry

  useEffect(() => {
    if (status !== 'failed') return undefined
    const timer = setInterval(() => {
      // The failure is already told by `status`.
      if (!document.hidden) refetch().catch(() => {})
    }, POLL_INTERVAL_MS)
    return () => clearInterval(timer)
  }, [status, refetch])

  return registry
}

function useTabHidden() {
  const [hidden, setHidden] = useState(() => document.visibilityState === 'hidden')

  useEffect(() => {
    const update = () => setHidden(document.visibilityState === 'hidden')
    update()
    document.addEventListener('visibilitychange', update)
    return () => document.removeEventListener('visibilitychange', update)
  }, [])

  return hidden
}

// The mark of the failures already seen on this device. It only goes up while the page lives.
function useSeenAt() {
  const [seenAt, setSeenAt] = useState(readSeenAt)

  useEffect(() => {
    const raise = (value) => setSeenAt((current) => Math.max(current, value))
    const stop = subscribeSeenAt(raise)
    // A screen below may have written it before this subscription.
    raise(readSeenAt())
    return stop
  }, [])

  return seenAt
}

const sourceStatus = (loaded, available) => (loaded ? (available ? 'ready' : 'failed') : 'loading')

// The one list of what waits for the person, from every product, on any screen. Read only: it never acks, triages,
// marks as seen, plays a sound or notifies. It sits inside ProjectsSessionsProvider and reads the chats from it.
// `openKey` is the conversation on the screen: while the tab is visible it is not a notice.
export default function AttentionProvider({ openKey = null, children }) {
  const { chats, hiddenChats, ptyPersisted, ptyAvailable, liveAvailable, loaded } = useProjectsSessions()
  const { status: runsStatus, runs } = useAttentionRuns()
  const seenAt = useSeenAt()
  const hidden = useTabHidden()
  const agents = useAgents()
  const { index, refetch } = useRetriedRegistry()
  const lookingAt = hidden ? null : openKey

  // `id|type` of a conversation -> the first moment seen for it. `updated_at` moves on with every event of a chat that
  // is still waiting, and would keep reordering the list.
  const sinceRef = useRef(new Map())

  const built = useMemo(() => {
    const projectRefs = new Set()
    const input = {
      chats, hiddenChats, ptyPersisted, runs, seenAt, agents,
      projectName: (projectRef) => {
        projectRefs.add(projectRef)
        return resolveProjectName(projectRef, index)
      },
    }
    // What is pending, the open conversation included: it keeps its moment while it is not shown.
    const previous = sinceRef.current
    const since = new Map()
    for (const item of buildAttentionItems(input)) {
      const key = `${item.id}|${item.type}`
      const first = previous.get(key) ?? item.since
      if (item.id.startsWith('chat:') && first !== null) since.set(key, first)
    }
    sinceRef.current = since
    const items = buildAttentionItems({ ...input, openKey: lookingAt })
      .map((item) => ({ ...item, since: since.get(`${item.id}|${item.type}`) ?? item.since }))
      .sort(compareAttentionItems)
    return { signature: JSON.stringify(items), projectRefs: [...projectRefs] }
  }, [chats, hiddenChats, ptyPersisted, runs, seenAt, agents, index, lookingAt])

  // A project created after the registry was read: one more read for each unknown key.
  const askedRef = useRef(new Set())
  useEffect(() => {
    if (!index) return
    const unknown = built.projectRefs.filter((projectRef) => {
      const { kind } = resolveKey(projectRef, index)
      return kind !== 'project' && kind !== 'workspace' && !askedRef.current.has(projectRef)
    })
    if (unknown.length === 0) return
    for (const projectRef of unknown) askedRef.current.add(projectRef)
    // The label of the key stands in if this read fails.
    refetch().catch(() => {})
  }, [built, index, refetch])

  // The same array while the content does not change, so the consumers are not redrawn on every tick.
  const items = useMemo(() => JSON.parse(built.signature), [built.signature])
  const chatsStatus = sourceStatus(loaded, liveAvailable)
  const terminalsStatus = sourceStatus(loaded, ptyAvailable)
  const value = useMemo(
    () => ({ items, sources: { chats: chatsStatus, terminals: terminalsStatus, runs: runsStatus } }),
    [items, chatsStatus, terminalsStatus, runsStatus],
  )

  return <AttentionContext.Provider value={value}>{children}</AttentionContext.Provider>
}
