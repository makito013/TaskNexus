import { queueDiscardedText } from '../chatLabels.js'
import MarkdownBody from '../MarkdownBody.jsx'
import UsageRow from '../UsageReport.jsx'

const COMMAND_OUTPUT_LABEL = 'Saída do comando'

// Non-message rows of the thread: dividers, system notices and the bubble of a turn that failed.
// Everything is plain text except the multi-line output of a command (/context, /cost, ...): it is markdown
// with headings and tables, so it gets its own collapsible block instead of a one-line divider. The SDK sends
// that output either as a `<synthetic>` assistant message (/context does) or as `<local-command-stdout>`.
// A `thinking` block never reaches the thread, so nothing here shows it.
const COMMAND_OUTPUT_KINDS = new Set(['synthetic', 'local_command'])

function isCommandOutputBlock(item) {
  return item.kind === 'notice' && COMMAND_OUTPUT_KINDS.has(item.noticeKind) && /\n/.test(item.text ?? '')
}

function CommandOutput({ text }) {
  return (
    <details className="v3-chat-command-output" open role="group" aria-label={COMMAND_OUTPUT_LABEL}>
      <summary className="v3-chat-command-output__summary v3-type-caption">{COMMAND_OUTPUT_LABEL}</summary>
      {/* Focusable: a long output scrolls inside the block, and the keyboard must be able to scroll it too. */}
      <div className="v3-chat-command-output__body" tabIndex={0}>
        <MarkdownBody text={text} rawHtmlAsText />
      </div>
    </details>
  )
}

function dividerText(item) {
  switch (item.variant) {
    case 'interrupted':
      return 'Turno interrompido.'
    case 'model':
      return item.model ? `Modelo trocado para ${item.model}.` : 'Modelo trocado.'
    case 'reset':
    case 'new_conversation':
      return 'Conversa nova iniciada.'
    case 'history_imported':
      return 'Histórico importado do terminal'
    case 'queue_discarded':
      return queueDiscardedText(item)
    case 'usage_limit':
      return 'Limite de uso atingido.'
    default:
      return ''
  }
}

export default function SystemRow({ item }) {
  if (item.kind === 'error') {
    return (
      <div className="v3-chat-error" role="group" aria-label="Erro no turno">
        <p className="v3-chat-error__text">{item.text}</p>
        {item.detail ? (
          <details className="v3-chat-error__detail">
            <summary>Detalhe técnico</summary>
            <pre className="v3-type-mono-sm">{item.detail}</pre>
          </details>
        ) : null}
      </div>
    )
  }
  if (item.kind === 'usage') return <UsageRow item={item} />
  if (isCommandOutputBlock(item)) return <CommandOutput text={item.text} />
  const text = item.kind === 'notice' ? item.text : dividerText(item)
  if (!text) return null
  // The discard of the queue is news the user acts on (their words went back to the thread): it is announced.
  if (item.variant === 'queue_discarded') {
    return (
      <div className="v3-chat-divider v3-type-caption" role="status">
        <span className="v3-chat-divider__text">{text}</span>
      </div>
    )
  }
  return (
    <div className="v3-chat-divider v3-type-caption" role="separator" aria-label={text}>
      <span className="v3-chat-divider__text">{text}</span>
    </div>
  )
}
