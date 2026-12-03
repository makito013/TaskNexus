import { ALL_CHATS_PATH, PROJECTS_HOME_PATH } from '../../modules.js'
import { internalLinkHandler } from './internalLink.js'

// The two views of Projetos: "Workspaces" (the home) and "Todos os chats". Real links, so "open in a new tab"
// works; a plain click navigates inside the app through `goTo`. `current` is 'home' or 'all'.
export default function AllChatsNav({ current, goTo }) {
  const item = (id, path, label) => (
    <a
      href={path}
      className="v3-allchats-nav__item v3-type-body-sm"
      aria-current={current === id ? 'page' : undefined}
      onClick={internalLinkHandler(goTo, path)}
    >
      {label}
    </a>
  )
  return (
    <nav className="v3-allchats-nav" aria-label="Projetos">
      {item('home', PROJECTS_HOME_PATH, 'Workspaces')}
      {item('all', ALL_CHATS_PATH, 'Todos os chats')}
    </nav>
  )
}
