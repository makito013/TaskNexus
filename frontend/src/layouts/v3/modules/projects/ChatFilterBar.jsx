const STATE_CHIPS = [
  { value: 'all', label: 'Todos' },
  { value: 'needs_you', label: 'Esperando você' },
  { value: 'running', label: 'Rodando' },
  { value: 'stopped', label: 'Parados' },
]
const LIVE_CHIPS = [
  { value: 'all', label: 'Todas' },
  { value: 'active', label: 'Ativas' },
  { value: 'saved', label: 'Salvas' },
]

// The search box and the chips of a list of chats ("Todos os chats" and the Chats tab of a workspace share it).
// Controlled: the screen owns the values (the address on one, the view context on the other).
// text / onTextChange(text): the search box. state / onStateChange(value): 'all' | 'needs_you' | 'running' | 'stopped'.
// live / onLiveChange(value): 'all' | 'active' | 'saved'. counts: { all, needs_you, running, stopped } shown on the
// state chips. waitingChipRef: lets the screen move the focus to "Esperando você".
export default function ChatFilterBar({ text, onTextChange, state, onStateChange, live, onLiveChange, counts, waitingChipRef }) {
  return (
    <div className="v3-allchats__toolbar" role="search">
      <input
        type="search"
        className="v3-input v3-allchats__search"
        placeholder="Buscar chat, agente ou projeto"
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
      <div className="v3-allchats__chips" role="group" aria-label="Ativas ou salvas">
        {LIVE_CHIPS.map((chip) => (
          <button
            key={chip.value}
            type="button"
            className="v3-allchats__chip v3-type-body-sm"
            aria-pressed={live === chip.value}
            onClick={() => onLiveChange(chip.value)}
          >
            {chip.label}
          </button>
        ))}
      </div>
    </div>
  )
}
