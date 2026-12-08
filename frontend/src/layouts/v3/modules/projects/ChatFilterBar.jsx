// Each chip is a toggle: a press turns its filter on, a second press turns it off (back to 'all'). There is no "Todos"
// chip: no chip pressed is "every chat".
const STATE_CHIPS = [
  { value: 'needs_you', label: 'Esperando você' },
  { value: 'running', label: 'Rodando' },
  { value: 'stopped', label: 'Parados' },
]
// "Recente": the chats with activity (their last event: a message, a tool, a rename...) in this window. Terminal agents
// carry no time, so it leaves them out.
export const RECENT_CHIP_WINDOW = '12h'

// The search box and the chips of a list of chats (Projetos and the chats panel share it).
// Controlled: the screen owns the values (the view context).
// text / onTextChange(text): the search box. state / onStateChange(value): 'all' | 'needs_you' | 'running' | 'stopped'.
// recent / onRecentChange(value): 'all' | '12h' | '24h' ("Recente" toggles between 'all' and RECENT_CHIP_WINDOW).
// counts: { all, needs_you, running, stopped } shown on the state chips. waitingChipRef: lets the screen move the focus to
// "Esperando você".
export default function ChatFilterBar({ text, onTextChange, state, onStateChange, recent = 'all', onRecentChange, counts, waitingChipRef }) {
  const recentOn = recent !== 'all'
  return (
    <div className="v3-allchats__toolbar" role="search">
      <input
        type="search"
        className="v3-input v3-allchats__search"
        placeholder="Buscar chat, agente ou pasta"
        aria-label="Buscar chat"
        autoComplete="off"
        value={text}
        onChange={(event) => onTextChange(event.target.value)}
      />
      <div className="v3-allchats__chips" role="group" aria-label="Filtros">
        {STATE_CHIPS.map((chip) => (
          <button
            key={chip.value}
            ref={chip.value === 'needs_you' ? waitingChipRef : undefined}
            type="button"
            className="v3-allchats__chip v3-type-body-sm"
            aria-pressed={state === chip.value}
            onClick={() => onStateChange(state === chip.value ? 'all' : chip.value)}
          >
            {chip.label}{' '}
            <span className="v3-allchats__chip-count v3-type-mono-sm">{counts[chip.value]}</span>
          </button>
        ))}
        <button
          type="button"
          className="v3-allchats__chip v3-type-body-sm"
          aria-pressed={recentOn}
          onClick={() => onRecentChange(recentOn ? 'all' : RECENT_CHIP_WINDOW)}
        >
          Recente
        </button>
      </div>
    </div>
  )
}
