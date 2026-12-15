import Chip from '../../components/Chip/Chip.jsx'
import { originLabel } from './slashCommands.js'

const CHAT_ID_PREFIX = 'chat-slash'
const CHAT_CLASS_PREFIX = 'v3-chat-slash'
const CHAT_ERROR_TEXT = 'Não foi possível carregar os comandos. Você ainda pode enviar a mensagem como texto.'

// The ids of a menu: `<prefix>-list` and `<prefix>-opt-N`. The chat keeps `chat-slash-*`; the automation editor has
// one prefix per field, so two menus on one screen never share an id.
export const slashListId = (prefix = CHAT_ID_PREFIX) => `${prefix}-list`
export const slashOptionIdOf = (prefix, index) => `${prefix}-opt-${index}`
export const SLASH_LIST_ID = slashListId()
export const slashOptionId = (index) => slashOptionIdOf(CHAT_ID_PREFIX, index)

function CardIcon({ classPrefix }) {
  return (
    <svg viewBox="0 0 20 20" width="14" height="14" aria-hidden="true" focusable="false" className={`${classPrefix}__card-icon`}>
      <rect x="3.5" y="4.5" width="13" height="11" rx="2.5" fill="none" stroke="currentColor" strokeWidth="1.6" />
      <path d="M3.5 8.5h13" stroke="currentColor" strokeWidth="1.6" />
    </svg>
  )
}

function Option({ item, index, active, onChoose, idPrefix, classPrefix, srOnlyClass }) {
  return (
    <div
      id={slashOptionIdOf(idPrefix, index)}
      role="option"
      aria-selected={active}
      className={`${classPrefix}__option${active ? ` ${classPrefix}__option--active` : ''}`}
      // The textarea keeps the focus: pressing an option must not take it.
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => onChoose(index)}
    >
      <span className={`${classPrefix}__name v3-type-mono-sm`}>/{item.name}</span>
      {item.handling === 'ui' ? (
        <span className={`${classPrefix}__ui`} title="abre um cartão">
          <CardIcon classPrefix={classPrefix} />
          <span className={srOnlyClass}>abre um cartão</span>
        </span>
      ) : null}
      <span className={`${classPrefix}__desc v3-type-body-sm`}>{item.description}</span>
      {item.argumentHint ? <span className={`${classPrefix}__arg v3-type-mono-sm`}>{item.argumentHint}</span> : null}
      <Chip tone="badge" className={`${classPrefix}__origin`}>{originLabel(item)}</Chip>
    </div>
  )
}

// The "/" menu (Designer 7.2): NOT modal, the focus stays in the textarea, which points at the
// active row through aria-activedescendant. With an empty search the rows are grouped by origin;
// with text they are one list by relevance. It only renders; the composer owns the keys.
//   status   idle | loading | ready | error     match  { flat, groups }     query  what follows the "/"
//   activeIndex  position in match.flat         onChoose(index)
//   idPrefix / classPrefix / srOnlyClass / errorText: the chat's by default; the automation editor passes its own
//   (lot 3.5, Designer F2.1), so the chat's stylesheet never styles the editor's menu.
export default function SlashMenu({
  status, match, query, activeIndex, onChoose,
  idPrefix = CHAT_ID_PREFIX, classPrefix = CHAT_CLASS_PREFIX, srOnlyClass = 'v3-chat-sr-only', errorText = CHAT_ERROR_TEXT,
}) {
  if (status === 'idle' || status === 'loading') {
    return (
      <div className={classPrefix} role="status" aria-busy="true">
        <p className={`${classPrefix}__state v3-type-body-sm`}>Carregando comandos…</p>
      </div>
    )
  }
  if (status === 'error') {
    return (
      <div className={classPrefix} role="status">
        <p className={`${classPrefix}__state v3-type-body-sm`}>{errorText}</p>
      </div>
    )
  }
  if (match.flat.length === 0) {
    return (
      <div className={classPrefix} role="status">
        <p className={`${classPrefix}__state v3-type-body-sm`}>{`Nenhum comando encontrado para “/${query}”.`}</p>
      </div>
    )
  }

  let cursor = 0
  const render = (item) => {
    const index = cursor
    cursor += 1
    return (
      <Option
        key={item.name} item={item} index={index} active={index === activeIndex} onChoose={onChoose}
        idPrefix={idPrefix} classPrefix={classPrefix} srOnlyClass={srOnlyClass}
      />
    )
  }
  return (
    <div className={classPrefix}>
      <div id={slashListId(idPrefix)} role="listbox" aria-label="Comandos" className={`${classPrefix}__list`}>
        {match.groups
          ? match.groups.map((group) => (
            <div key={group.key} role="group" aria-label={group.label} className={`${classPrefix}__group`}>
              <span className={`${classPrefix}__eyebrow v3-type-eyebrow`} aria-hidden="true">{group.label}</span>
              {group.items.map(render)}
            </div>
          ))
          : match.flat.map(render)}
      </div>
    </div>
  )
}
