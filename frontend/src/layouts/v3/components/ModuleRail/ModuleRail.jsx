import NoticesButton from '../NoticesButton/NoticesButton.jsx'
import Pet from '../Pet/Pet.jsx'
import { badgeText } from './railStatus.js'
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

function GearIcon() {
  return (
    <svg {...ICON_PROPS}>
      <circle cx="12" cy="12" r="3" />
      <circle cx="12" cy="12" r="7" />
      <path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.2 2.2M16.9 16.9l2.2 2.2M4.9 19.1l2.2-2.2M16.9 7.1l2.2-2.2" />
    </svg>
  )
}

const glyph = (children) => function Glyph() {
  return <svg {...ICON_PROPS}>{children}</svg>
}

// The glyphs of modules.js: `icon` (a module with no pet) and `menuIcon` (the plain menu).
const MODULE_ICONS = {
  gear: GearIcon,
  grid: glyph(
    <>
      <rect x="3" y="3" width="8" height="8" rx="1.5" />
      <rect x="13" y="3" width="8" height="5" rx="1.5" />
      <rect x="13" y="10" width="8" height="11" rx="1.5" />
      <rect x="3" y="13" width="8" height="8" rx="1.5" />
    </>,
  ),
  tasks: glyph(
    <>
      <rect x="3" y="3" width="18" height="18" rx="4" />
      <path d="m8 12 3 3 5-6" />
    </>,
  ),
  wallet: glyph(
    <>
      <path d="M4 7h15a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h12" />
      <path d="M16 13.5h1" />
    </>,
  ),
  folder: glyph(<path d="M3 7a2 2 0 0 1 2-2h4l2 3h8a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />),
  columns: glyph(
    <>
      <rect x="3" y="4" width="5" height="16" rx="1.5" />
      <rect x="10" y="4" width="5" height="10" rx="1.5" />
      <rect x="17" y="4" width="4" height="13" rx="1.5" />
    </>,
  ),
  bolt: glyph(<path d="M13 2 4.5 13.5H11L10 22l8.5-11.5H12z" />),
  file: glyph(
    <>
      <path d="M6 3h8l5 5v13H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z" />
      <path d="M14 3v5h5" />
    </>,
  ),
}

// The module navigation of the v3 shell. Modules without a screen stay clickable
// (they lead to the "coming soon" screen) and say so in text, never only by tint.
//   modules:  entries of modules.js
//   activeId: id of the open module, or null when none is open
//   showNotices: whether the "Avisos" button is here (on a phone the open chat has it in its header)
//   statusById:  { [moduleId]: railStatusOf(...) } (railStatus.js): the badge, the face and the spoken states
//   railStyle:   'robots' | 'plain' (icons and names, no robot)

// The pet of the module, or its glyph when it has none or the menu is plain (never both, never nothing).
function ModuleMark({ module, face, plain }) {
  if (module.pet && !plain) {
    return <Pet pet={module.pet} state={face ?? (module.ready ? 'idle' : 'sleeping')} size="nav" decorative />
  }
  const Icon = MODULE_ICONS[module.menuIcon ?? module.icon]
  return (
    <span className="v3-rail__glyph">
      {Icon ? <Icon /> : null}
    </span>
  )
}

export default function ModuleRail({
  modules, activeId, onSelect, showNotices = true, statusById = {}, railStyle = 'robots',
}) {
  return (
    <nav className="v3-rail" aria-label="Módulos">
      <span className="v3-rail__mark" aria-hidden="true">T</span>

      {modules.map((module) => {
        const active = module.id === activeId
        // A module without a screen has nothing to tell.
        const status = module.ready ? statusById[module.id] : undefined
        return (
          <button
            key={module.id}
            type="button"
            className={`v3-rail__item${active ? ' v3-rail__item--active' : ''}`}
            aria-label={[module.ariaLabel, ...(status?.texts ?? [])].join(', ')}
            aria-current={active ? 'page' : undefined}
            onClick={() => onSelect(module.id)}
          >
            <span className="v3-rail__figure" aria-hidden="true">
              <ModuleMark module={module} face={status?.face} plain={railStyle === 'plain'} />
              {status?.kind ? (
                <span className={`v3-rail__badge v3-rail__badge--${status.kind}`} aria-hidden="true">{badgeText(status)}</span>
              ) : null}
            </span>
            <span className="v3-rail__label" aria-hidden="true">{module.label}</span>
            {!module.ready && <span className="v3-rail__soon" aria-hidden="true">Em breve</span>}
          </button>
        )
      })}

      <div className="v3-rail__foot">
        {showNotices && <NoticesButton labelled />}
      </div>
    </nav>
  )
}
