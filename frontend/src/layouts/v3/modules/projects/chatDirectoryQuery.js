// The filters of the "Todos os chats" screen as they live in the address (`?q=&state=&live=`). Pure: no React.
// The address is the source of truth, so a reload, a shared link and the browser's Back button all restore the
// same list. Anything the app could not have written (an unknown state, a text too long) is ignored.
import { ALL_CHATS_PATH } from '../../modules.js'

export { ALL_CHATS_PATH }

// 'all' is the default of both and is never written to the address.
export const STATE_FILTERS = ['needs_you', 'running', 'stopped']
export const LIVE_FILTERS = ['active', 'saved']
const MAX_QUERY_LENGTH = 120

const oneOf = (allowed, value) => (allowed.includes(value) ? value : 'all')

// search: '?q=pix&state=needs_you' or '' -> { q, state: 'all' | STATE_FILTERS[n], live: 'all' | LIVE_FILTERS[n] }
export function parseChatDirectoryQuery(search) {
  const params = new URLSearchParams(search || '')
  return {
    q: (params.get('q') ?? '').trim().slice(0, MAX_QUERY_LENGTH).trim(),
    state: oneOf(STATE_FILTERS, params.get('state')),
    live: oneOf(LIVE_FILTERS, params.get('live')),
  }
}

// The inverse: '' or '?...' with the defaults left out, in a stable key order.
export function buildChatDirectorySearch({ q = '', state = 'all', live = 'all' } = {}) {
  const params = new URLSearchParams()
  const text = String(q).trim().slice(0, MAX_QUERY_LENGTH)
  if (text) params.set('q', text)
  if (STATE_FILTERS.includes(state)) params.set('state', state)
  if (LIVE_FILTERS.includes(live)) params.set('live', live)
  const search = params.toString()
  return search ? `?${search}` : ''
}

export const allChatsPath = (filters) => `${ALL_CHATS_PATH}${buildChatDirectorySearch(filters)}`
