import { PROJECTS_HOME_PATH } from '../../modules.js'
import { internalLinkHandler } from '../projects/internalLink.js'

function ParentIcon() {
  return (
    <svg className="v3-chat-crumb__chevron" viewBox="0 0 20 20" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d="M12 4.5L6.5 10l5.5 5.5" />
    </svg>
  )
}

// "Workspaces / <workspace> / <chat>": the way out of a chat, in the language of the workspace screen
// (WorkspaceHeader). Real links (anchors with an href): a plain click stays in the app through `goTo`, a modified click
// is the browser's. Presentational; where each link leads is decided by resolveChatPlace.
//   place    ChatPlace { status, workspace, path }
//   goTo     navigate(path)
//   current  optional last item INSIDE the nav (the exit bars say "Conversa"). The header leaves it out: there
//            the chat's own h1 is the current item, so nothing is repeated or announced twice.
// The first item is always "Workspaces" and always leads to /projects. While the registry loads the middle slot
// is reserved (not a link, hidden from assistive technology) so the current item does not jump when the name
// arrives: with `place.pendingName` the slot is as wide as that text (the likely name), otherwise a fixed width; with a failed read, or a project outside every workspace, the slot is simply absent.
// `data-has-workspace` lets the stylesheet keep only the parent ("‹ workspace") in a narrow header; the
// chevron inside each link is drawn only there.
export default function ChatBreadcrumb({ place, goTo, current = null }) {
  const { workspace, status } = place
  return (
    <nav
      aria-label="Caminho"
      className="v3-chat-crumb v3-type-body-sm"
      data-place-status={status}
      data-has-workspace={workspace ? 'true' : undefined}
    >
      <a
        href={PROJECTS_HOME_PATH}
        className="v3-chat-crumb__link v3-chat-crumb__root"
        onClick={internalLinkHandler(goTo, PROJECTS_HOME_PATH)}
      >
        <ParentIcon />
        <span className="v3-chat-crumb__name">Workspaces</span>
      </a>
      {workspace ? (
        <>
          <span className="v3-chat-crumb__sep" aria-hidden="true">/</span>
          <a
            href={place.path}
            className="v3-chat-crumb__link v3-chat-crumb__workspace"
            onClick={internalLinkHandler(goTo, place.path)}
          >
            <ParentIcon />
            <span className="v3-chat-crumb__name">{workspace.name}</span>
          </a>
        </>
      ) : status === 'loading' ? (
        <>
          <span className="v3-chat-crumb__sep" aria-hidden="true">/</span>
          <span className="v3-chat-crumb__placeholder" aria-hidden="true" data-guess={place.pendingName ? 'true' : undefined}>
            {place.pendingName}
          </span>
        </>
      ) : null}
      {current ? (
        <>
          <span className="v3-chat-crumb__sep" aria-hidden="true">/</span>
          <span className="v3-chat-crumb__current" aria-current="page">{current}</span>
        </>
      ) : null}
    </nav>
  )
}
