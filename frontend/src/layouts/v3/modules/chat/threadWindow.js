// Which part of a conversation the thread draws (card 423). The whole conversation is in the state; a long one is drawn
// from an anchor to its end, and "Carregar mensagens anteriores" moves the anchor back one page, with no network.
//
// The anchor is the id of the first item drawn, not "the last N": a slice that followed the end would take away from the
// top what someone is reading. Its values:
//   undefined   not set yet: the last page, whatever the end is
//   null        the beginning: everything is drawn, also what arrives later
//   an id       from that item on
export const PAGE_SIZE = 50

// What counts for a page: a bubble on screen. Notices and dividers come along with the messages around them, and an
// agent message with nothing to show draws nothing (AgentBubble).
function isBubble(item) {
  if (item.kind === 'user') return true
  if (item.kind !== 'agent') return false
  return Boolean(item.streaming) || (item.parts ?? []).some((part) => part.type === 'tool' || (part.type === 'text' && Boolean(part.text)))
}

// With no message above, there is nothing to offer: the notices up there are drawn too.
function orBeginning(messages, index) {
  return messages.slice(0, index).some(isBubble) ? index : 0
}

// Where the page that ends right before `end` starts.
export function pageStart(messages, end) {
  let start = end
  let bubbles = 0
  while (start > 0 && bubbles < PAGE_SIZE) {
    start -= 1
    if (isBubble(messages[start])) bubbles += 1
  }
  return orBeginning(messages, start)
}

function holdsPage(messages, index) {
  let bubbles = 0
  for (let at = index; at < messages.length && bubbles < PAGE_SIZE; at += 1) {
    if (isBubble(messages[at])) bubbles += 1
  }
  return bubbles === PAGE_SIZE
}

// The index of the first item drawn. An anchor that left the conversation, or that moved to its end (a message the
// server took back from a discard), is no place to start from: the last page is.
export function windowStart(messages, anchor) {
  if (anchor === null) return 0
  const index = anchor === undefined ? -1 : messages.findIndex((item) => item.id === anchor)
  return index >= 0 && holdsPage(messages, index) ? orBeginning(messages, index) : pageStart(messages, messages.length)
}

// Where each permission card goes. One that belongs to a message (its tool is there) sits right after it; one with no
// such message (a question, a plan, a sub-agent) goes to the end of the thread.
//   openedAt   index of the first item drawn when the conversation opened. A pending card whose message is above it is
//              at the end, and stays there until it is resolved also if that message is loaded: moving it would lose the
//              focus and the text being typed in it. One already resolved is with its message, drawn or not
export function placeCards(messages, cards, openedAt) {
  const byMessage = new Map()
  const trailing = []
  for (const card of cards) {
    const owner = card.toolUseId
      ? messages.findIndex((item) => item.kind === 'agent' && item.parts?.some((part) => part.type === 'tool' && part.toolUseId === card.toolUseId))
      : -1
    if (owner < 0 || (card.status === 'pending' && owner < openedAt)) trailing.push(card)
    else byMessage.set(messages[owner].id, [...(byMessage.get(messages[owner].id) ?? []), card])
  }
  return { byMessage, trailing }
}
