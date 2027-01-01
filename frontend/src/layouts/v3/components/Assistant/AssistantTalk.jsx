import Button from '../Button/Button.jsx'
import { cardsText } from './assistantNotices.js'

function Message({ label, text, children }) {
  return (
    <li className="v3-assistant-talk__message">
      {label && <p className="v3-assistant-talk__label v3-type-caption">{label}</p>}
      <p>{text}</p>
      {children}
    </li>
  )
}

function ItemMessage({ notice, onGo, onIgnore }) {
  const { label, name, text } = notice
  return (
    <Message label={`${label} · ${notice.title}`} text={text}>
      <div className="v3-assistant-talk__actions">
        <Button aria-label={`Ir para lá: ${name}`} onClick={() => onGo(notice)}>Ir para lá</Button>
        {onIgnore && !notice.ignored && (
          <Button variant="text" aria-label={`Ignorar: ${name}`} onClick={() => onIgnore([notice])}>Ignorar</Button>
        )}
      </div>
    </Message>
  )
}

// The conversation, without AI: how the open screen is, who waits for the person, and the way there. Nothing is
// answered or approved here.
//   name:    how the window is called
//   askable: whether it has the field for a question (only the conversation with the robot)
//   screen: { label, text, actions } of the open module
export default function AssistantTalk({ name, askable, logRef, screen, requests, cards, others, lines, onGo, onIgnore, onAction }) {
  const finished = others.filter((notice) => notice.kind === 'done')
  const item = (notice) => <ItemMessage key={notice.key} notice={notice} onGo={onGo} onIgnore={onIgnore} />

  return (
    <section className="v3-assistant-talk" role="dialog" aria-label={name}>
      <ul ref={logRef} className="v3-assistant-talk__log" tabIndex={-1} aria-label="Avisos">
        <Message label={screen.label} text={screen.text}>
          {screen.actions.length > 0 && (
            <div className="v3-assistant-talk__actions">
              {screen.actions.map((action) => <Button key={action.label} onClick={() => onAction(action)}>{action.label}</Button>)}
            </div>
          )}
        </Message>
        {lines.intro && <Message text={lines.intro} />}
        {requests.map(item)}
        {cards.length > 0 && (
          <Message text={cardsText(cards.length)}>
            {/* One for all of them: what is kept is the newest question ignored. */}
            {cards.some((card) => !card.ignored) && (
              <div className="v3-assistant-talk__actions">
                <Button variant="text" aria-label="Ignorar os avisos de cards" onClick={() => onIgnore(cards)}>Ignorar</Button>
              </div>
            )}
          </Message>
        )}
        {cards.map((card) => <ItemMessage key={card.key} notice={card} onGo={onGo} />)}
        {lines.heading && <Message text={lines.heading} />}
        {others.map(item)}
        {finished.length > 0 && (
          <li>
            <Button variant="text" onClick={() => onIgnore(finished)}>Ignorar avisos que já terminaram</Button>
          </li>
        )}
        {lines.warning && <Message text={lines.warning} />}
      </ul>
      {askable && (
        <div className="v3-assistant-talk__ask">
          <input className="v3-assistant-talk__input" disabled placeholder="Pergunte algo…" aria-label="Pergunte algo, em breve" />
          <span className="v3-assistant-talk__label v3-type-caption">em breve</span>
        </div>
      )}
    </section>
  )
}
