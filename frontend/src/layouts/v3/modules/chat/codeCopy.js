// What the copy buttons of the agent's messages copy, and the header of the code blocks.
//
// decorateCodeBlocks(html) takes the HTML of renderChatMarkdown, which is ALREADY sanitised (no <button>, no data-*
// and no class of the text survives there, so the model cannot forge these controls), and returns it with every
// <pre> inside a wrapper that has a header: the language and a "Copiar" button. It is done on the string, before the
// thread is painted, so the height of the header is there when the list scrolls to the end. Same technique as
// decorateFileLinks: an inert document from DOMParser, createElement/textContent, and `body.innerHTML` only READ.

export const COPY_FEEDBACK_MS = 2000
export const COPIED_LABEL = 'Copiado'
export const COPY_FAILED_LABEL = 'Não consegui copiar'

const CODE_LABEL = 'Copiar'
const SKIPPED_ANCESTORS = 'a, pre, summary'

// A pasted command must not run by itself: no line break at the end, however many blank lines the block ends with.
export const withoutTrailingBreaks = (text) => text.replace(/(?:\r?\n[ \t]*)+$/, '')

// The reply as the agent wrote it (markdown): the text parts in order, one blank line between them.
export function replyTextOf(parts) {
  return (parts ?? [])
    .filter((part) => part.type === 'text' && part.text?.trim())
    .map((part) => part.text.replace(/^(?:[ \t]*\r?\n)+/, '').trimEnd())
    .join('\n\n')
}

function element(doc, tag, className, text) {
  const node = doc.createElement(tag)
  node.setAttribute('class', className)
  if (text !== undefined) node.textContent = text
  return node
}

function wrapBlock(doc, pre) {
  const language = /(?:^|\s)language-([\w+#-]+)/.exec(pre.querySelector(':scope > code')?.className ?? '')?.[1]
  const name = language ? `Copiar código (${language})` : 'Copiar código'
  const button = element(doc, 'button', 'v3-chat-copy', CODE_LABEL)
  button.setAttribute('type', 'button')
  // The value is the idle accessible name, restored after the feedback.
  button.setAttribute('data-copy-code', name)
  button.setAttribute('aria-label', name)
  const head = element(doc, 'div', 'v3-chat-codeblock__head')
  head.append(element(doc, 'span', 'v3-chat-codeblock__label', language ?? 'texto'), button)
  const wrapper = element(doc, 'div', 'v3-chat-codeblock')
  pre.replaceWith(wrapper)
  wrapper.append(head, pre)
}

export function decorateCodeBlocks(html) {
  if (!html.includes('<pre')) return html
  const doc = new DOMParser().parseFromString(html, 'text/html')
  const blocks = [...doc.body.querySelectorAll('pre')].filter(
    (pre) => !pre.parentElement.closest(SKIPPED_ANCESTORS) && withoutTrailingBreaks(pre.textContent) !== '',
  )
  for (const pre of blocks) wrapBlock(doc, pre)
  return doc.body.innerHTML
}

// Puts the feedback on a code button (visible text and accessible name), then restores it.
//   timers: Map button -> pending restore, owned by the caller (which clears it on unmount)
export function showCodeCopyResult(button, ok, timers) {
  const feedback = ok ? COPIED_LABEL : COPY_FAILED_LABEL
  button.textContent = feedback
  button.setAttribute('aria-label', feedback)
  clearTimeout(timers.get(button))
  timers.set(button, setTimeout(() => {
    timers.delete(button)
    button.textContent = CODE_LABEL
    button.setAttribute('aria-label', button.getAttribute('data-copy-code'))
  }, COPY_FEEDBACK_MS))
}
