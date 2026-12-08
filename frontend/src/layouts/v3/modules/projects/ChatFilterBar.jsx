const STATE_CHIPS = [
  { value: 'all', label: 'Todos' },
  { value: 'needs_you', label: 'Esperando você' },
  { value: 'running', label: 'Rodando' },
  { value: 'stopped', label: 'Parados' },
]
// Activity in the last N hours (the chat's last event: a message, a tool, a rename...). Terminal agents carry no time,
// so a recency chip leaves them out.
const RECENT_CHIPS = [
  { value: 'all', label: 'Qualquer hora' },
  { value: '12h', label: '12 h' },
  { value: '24h', label: '24 h' },
]

// The search box and the chips of a list of chats ("Todos os chats" and the Chats tab of a workspace share it).
// Controlled: the screen owns the values (the address on one, the view context on the other).
// text / onTextChange(text): the search box. state / onStateChange(value): 'all' | 'needs_you' | 'running' | 'stopped'.
// recent / onRecentChange(value): 'all' | '12h' | '24h'. counts: { all, needs_you, running, stopped } shown on the
// state chips. waitingChipRef: lets the screen move the focus to "Esperando você".
export default function ChatFilterBar({ text, onTextChange, state, onStateChange, recent = 'all', onRecentChange, counts, waitingChipRef }) {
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
      <div className="v3-allchats__chips" role="group" aria-label="Estado">
        {STATE_CHIPS.map((chip) => (
          <button
            key={chip.value}
            ref={chip.value === 'needs_you' ? waitingChipRef : undefined}
            type="button"
            className="v3-allchats__chip v3-type-body-sm"
            aria-pressed={state === chip.value}
            onClick={() => onStateChange(chip.value)}
          >
            {chip.label}{' '}
            <span className="v3-allchats__chip-count v3-type-mono-sm">{counts[chip.value]}</span>
          </button>
        ))}
      </div>
      <div className="v3-allchats__chips" role="group" aria-label="Atividade recente">
        {RECENT_CHIPS.map((chip) => (
          <button
            key={chip.value}
            type="button"
            className="v3-allchats__chip v3-type-body-sm"
            aria-pressed={recent === chip.value}
            onClick={() => onRecentChange(chip.value)}
          >
            {chip.label}
          </button>
        ))}
      </div>
    </div>
  )
}
