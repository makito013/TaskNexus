import { clockTime, queueMeta } from '../chatLabels.js'

// The user's message (right-aligned). The text is ALWAYS a text node (white-space: pre-wrap in the
// CSS keeps the line breaks): nothing the user typed is ever interpreted as markup.
//   message: { text, status: 'sending' | 'sent' | 'failed' | 'queued' | 'discarded', discardReason, ts }
//   queuePosition: 1-based place of a 'queued' message in the queue (the group of the thread passes it)
//   flip: the list measures this bubble to slide it when it moves (`data-flip-id`; see MessageList)
//   itemId: marks the row of the thread (`data-item-id`; the list looks for rows by it)
//   onResend(text): "Enviar de novo" of a message the server refused or that was discarded
export default function UserBubble({ message, queuePosition = null, flip = false, itemId, onResend }) {
  const failed = message.status === 'failed'
  const waiting = message.status === 'queued'
  const discarded = message.status === 'discarded'
  const time = clockTime(message.ts)
  let meta = time ? `Você · ${time}` : 'Você'
  if (message.status === 'sending') meta = 'Você · Enviando…'
  if (waiting || discarded) meta = queueMeta(message, queuePosition)
  const modifier = waiting ? ' v3-chat-bubble--queued' : discarded ? ' v3-chat-bubble--discarded' : ''
  return (
    <article className="v3-chat-msg v3-chat-msg--user" role="article" aria-label="Mensagem de Você" data-item-id={itemId} data-flip-id={flip ? message.id : undefined}>
      <div className={`v3-chat-bubble v3-chat-bubble--user${modifier}`}>{message.text}</div>
      <div className="v3-chat-msg__meta v3-type-caption">
        {failed ? (
          <>
            <span className="v3-chat-msg__failed">Não enviada</span>
            {onResend ? (
              <button type="button" className="v3-chat-link-button" onClick={() => onResend(message.text)}>
                Enviar de novo
              </button>
            ) : null}
          </>
        ) : (
          <>
            <span>{meta}</span>
            {discarded && onResend ? (
              <button type="button" className="v3-chat-link-button" onClick={() => onResend(message.text)}>
                Enviar de novo
              </button>
            ) : null}
          </>
        )}
      </div>
    </article>
  )
}
