import { useEffect, useRef } from 'react'
import Panel from '../../components/Panel/Panel.jsx'
import { useAnnounce } from '../../components/StatusAnnouncer/StatusAnnouncer.jsx'
import { internalLinkHandler } from '../projects/internalLink.js'
import AssistantSettings from './AssistantSettings.jsx'
import BackupSettings from './BackupSettings.jsx'
import BoardSettings from './BoardSettings.jsx'
import GeneralSettings from './GeneralSettings.jsx'
import NotificationSettings from './NotificationSettings.jsx'
import './Settings.css'

// The menu, in order. The first one is what /settings opens. A new category is one more item here.
const CATEGORIES = [
  { id: 'general', label: 'Geral', Component: GeneralSettings },
  { id: 'assistant', label: 'Assistente', Component: AssistantSettings },
  { id: 'notifications', label: 'Notificações', Component: NotificationSettings },
  { id: 'board', label: 'Board', Component: BoardSettings },
  { id: 'backup', label: 'Backup', Component: BackupSettings },
]

const pathOf = (id) => `/settings?section=${id}`

// A missing or unknown category is the first one, with no redirect.
function categoryFor(search) {
  const id = new URLSearchParams(search).get('section')
  return CATEGORIES.find((category) => category.id === id) ?? CATEGORIES[0]
}

// The V3 settings screen: the menu of categories and the panel of the open one, which lives in the address (`?section=`).
// Only that panel is mounted: changing category is the same as leaving the screen for what was not saved in it.
//   search, navigate: of the shell (the query string and the guarded navigation)
//   theme, setTheme, themeUnsaved: of the shell (useV3Theme), for the panel "Geral"
export default function SettingsScreen({ search = '', navigate, theme, setTheme, themeUnsaved = false }) {
  const announce = useAnnounce()
  const current = categoryFor(search)
  const currentLinkRef = useRef(null)

  // The browser's back/forward takes the panel away with the focus in it. Not a layout effect: an open dialog of the
  // panel only closes in the cleanup of its own effect, which runs before this one.
  const shownIdRef = useRef(current.id)
  useEffect(() => {
    if (shownIdRef.current === current.id) return
    shownIdRef.current = current.id
    if (document.activeElement === document.body) currentLinkRef.current?.focus()
  }, [current.id])

  // The open category goes through here too: without a handler the click on it would reload the page.
  const openCategory = (category) => {
    if (category.id === current.id) return
    announce(category.label)
    navigate(pathOf(category.id))
  }

  const panelProps = current.id === 'general' ? { theme, setTheme, themeUnsaved } : null

  return (
    <div className="v3-screen">
      <h1 tabIndex={-1} className="v3-type-title-lg v3-screen__title">Configurações</h1>
      <div className="v3-settings__layout">
        <Panel as="nav" className="v3-settings__menu" aria-label="Categorias de configurações">
          <ul className="v3-settings__menu-list">
            {CATEGORIES.map((category) => {
              const isCurrent = category.id === current.id
              return (
                <li key={category.id}>
                  <a
                    ref={isCurrent ? currentLinkRef : undefined}
                    href={pathOf(category.id)}
                    className="v3-settings__menu-link v3-type-body-sm"
                    aria-current={isCurrent ? 'page' : undefined}
                    onClick={internalLinkHandler(() => openCategory(category), pathOf(category.id))}
                  >
                    {category.label}
                  </a>
                </li>
              )
            })}
          </ul>
        </Panel>
        <current.Component {...panelProps} />
      </div>
    </div>
  )
}
