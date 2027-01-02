import Button from '../Button/Button.jsx'

// One notice next to the robot. It is not a live region: the shell already said it. A click on the body closes it, as
// the button does; `onSee`, `onIgnore`, `onAction` and `onSeeAll` are the ways to act.
export default function AssistantBubble({ bubble, onClose, onSee, onIgnore, onAction, onSeeAll }) {
  const { kind, label, text, name, total } = bubble
  // The bubble of the cards leads to one card only when it is about one.
  const manyCards = kind === 'cards' && bubble.members.length > 1
  const isItem = kind === 'request' || kind === 'problem' || kind === 'done' || (kind === 'cards' && !manyCards)
  const gathered = kind === 'group' || manyCards
  const several = gathered || total > 1
  // "Working" is only told: there is nothing to dismiss.
  const ignorable = kind !== 'brief'

  return (
    <section className="v3-assistant-bubble" aria-label="Aviso do assistente" onClick={onClose}>
      <div className="v3-assistant-bubble__top v3-type-caption">
        <span className="v3-assistant-bubble__origin">{label}</span>
        {total > 1 && <span>1 de {total}</span>}
        <button type="button" className="v3-assistant-bubble__close" aria-label="Fechar aviso">
          <svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true" focusable="false">
            <path d="M5 5l10 10M15 5L5 15" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
          </svg>
        </button>
      </div>
      <p className="v3-assistant-bubble__text">{text}</p>
      {(ignorable || several || bubble.actions?.length > 0) && (
        <div className="v3-assistant-bubble__actions" onClick={(event) => event.stopPropagation()}>
          {isItem && <Button variant="primary" aria-label={`Ver: ${name}`} onClick={onSee}>Ver</Button>}
          {bubble.actions?.map((action) => (
            <Button key={action.label} variant="primary" onClick={() => onAction(action)}>{action.label}</Button>
          ))}
          {ignorable && <Button aria-label={name ? `Ignorar: ${name}` : undefined} onClick={onIgnore}>Ignorar</Button>}
          {several && <Button variant={gathered ? 'primary' : 'text'} onClick={onSeeAll}>Ver todos</Button>}
        </div>
      )}
    </section>
  )
}
