import Button from '../../components/Button/Button.jsx'

// The top of the thread of a long conversation: the button that draws the messages before the ones on screen, and, once
// they are all there, the line that says so. The messages are already in memory, so there is no loading nor error.
//   more       there are messages above the ones drawn
//   complete   the reader loaded up to the first one (a conversation that always fitted says nothing)
export default function OlderMessages({ more, complete, onLoad }) {
  if (!more && !complete) return null
  return (
    <div className="v3-chat-older">
      {more
        ? <Button className="v3-chat-older__button" onClick={onLoad}>Carregar mensagens anteriores</Button>
        : <p className="v3-chat-older__start v3-type-caption">Início da conversa</p>}
    </div>
  )
}
