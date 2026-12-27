// The rules of the badges of the module rail. Pure: no React, no storage, no network.

// A failure is unseen when it is newer than the mark of its run. `seen`: { [runId]: at } (railSeen.js).
export const unseenErrors = (problems, seen) => problems.filter(({ runId, at }) => at > (seen[runId] ?? -1))

// What the agents created after the newest artifact already seen. `seenAt` null: no baseline yet, nothing is new.
// `updated_at` never counts: publishing again or editing is not a new artifact.
export function unseenArtifacts(artifacts, seenAt) {
  if (seenAt === null) return []
  return artifacts.filter((artifact) => artifact.created_by === 'agent' && artifact.created_at > seenAt)
}

// The instant of the server, never the one of this device: the two clocks may disagree.
export const newestArtifactAt = (artifacts) => artifacts.reduce((newest, artifact) => Math.max(newest, artifact.created_at ?? 0), 0)

// In the order of precedence, which is also the order the states are spoken.
const KINDS = [
  { kind: 'error', key: 'errors', face: 'error', one: 'erro', many: 'erros', symbol: '!' },
  { kind: 'question', key: 'requests', face: 'doubt', one: 'pergunta', many: 'perguntas', symbol: '?' },
  { kind: 'news', key: 'news', face: 'happy', one: 'novidade', many: 'novidades', symbol: '' },
]

// What one item of the rail shows: the first state that is not zero, with every one of them in `texts`.
export function railStatusOf({ errors = 0, requests = 0, news = 0 }) {
  const counts = { errors, requests, news }
  const present = KINDS.filter(({ key }) => counts[key] > 0)
  const [first] = present
  return {
    kind: first?.kind ?? null,
    count: first ? counts[first.key] : 0,
    face: first?.face ?? null,
    texts: present.map(({ key, one, many }) => `${counts[key]} ${counts[key] === 1 ? one : many}`),
  }
}

// One error or question is its symbol alone; more carry the count. News is always its number.
export function badgeText({ kind, count }) {
  const { symbol } = KINDS.find((entry) => entry.kind === kind)
  if (symbol && count === 1) return symbol
  return `${symbol}${count > 99 ? '99+' : count}`
}
