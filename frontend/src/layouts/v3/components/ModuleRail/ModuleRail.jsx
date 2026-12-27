import NoticesButton from '../NoticesButton/NoticesButton.jsx'
import Pet from '../Pet/Pet.jsx'
import './ModuleRail.css'

const ICON_PROPS = {
  viewBox: '0 0 24 24',
  width: 22,
  height: 22,
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.75,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
  'aria-hidden': 'true',
}

function BackIcon() {
  return (
    <svg {...ICON_PROPS} width={18} height={18}>
      <path d="M9 14 4 9l5-5" />
      <path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11" />
    </svg>
  )
}

function BoltIcon() {
  return (
    <svg {...ICON_PROPS}>
      <path d="M13 2 4.5 13.5H11L10 22l8.5-11.5H12z" />
    </svg>
  )
}

function GearIcon() {
  return (
    <svg {...ICON_PROPS}>
      <circle cx="12" cy="12" r="3" />
      <circle cx="12" cy="12" r="7" />
      <path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.2 2.2M16.9 16.9l2.2 2.2M4.9 19.1l2.2-2.2M16.9 7.1l2.2-2.2" />
    </svg>
  )
}

// The glyphs of the modules that have no pet (modules.js `icon`).
const MODULE_ICONS = { bolt: BoltIcon, gear: GearIcon }

// The module navigation of the v3 shell. Modules without a screen stay clickable
// (they lead to the "coming soon" screen) and say so in text, never only by tint.
//   modules:  entries of modules.js
//   activeId: id of the open module, or null when none is open
//   showNotices: whether the "Avisos" button is here (on a phone the open chat has it in its header)
//   onSwitchToV2: the transitional switch back to the V2 (from the boot); the
//                 button exists only while the boot provides it
// The pet of the module, or its glyph when it has none (never both, never nothing).
function ModuleMark({ module }) {
  if (module.pet) return <Pet pet={module.pet} state={module.ready ? 'idle' : 'sleeping'} size="nav" decorative />
  const Icon = MODULE_ICONS[module.icon]
  return (
    <span className="v3-rail__glyph">
      {Icon ? <Icon /> : null}
    </span>
  )
}

export default function ModuleRail({ modules, activeId, onSelect, showNotices = true, onSwitchToV2 }) {
  return (
    <nav className="v3-rail" aria-label="Módulos">
      <span className="v3-rail__mark" aria-hidden="true">T</span>

      {modules.map((module) => {
        const active = module.id === activeId
        return (
          <button
            key={module.id}
            type="button"
            className={`v3-rail__item${active ? ' v3-rail__item--active' : ''}`}
            aria-label={module.ariaLabel}
            aria-current={active ? 'page' : undefined}
            onClick={() => onSelect(module.id)}
          >
            <ModuleMark module={module} />
            <span className="v3-rail__label" aria-hidden="true">{module.label}</span>
            {!module.ready && <span className="v3-rail__soon" aria-hidden="true">Em breve</span>}
          </button>
        )
      })}

      <div className="v3-rail__foot">
        {showNotices && <NoticesButton labelled />}
        {onSwitchToV2 && (
          <button
            type="button"
            className="v3-rail__switch"
            title="Abre a versão anterior do TaskNexus nesta aba"
            onClick={onSwitchToV2}
          >
            <BackIcon />
            <span>Voltar para a V2</span>
          </button>
        )}
      </div>
    </nav>
  )
}
