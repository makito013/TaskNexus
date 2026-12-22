import { PET_NAMES } from './components/Pet/petShapes.js'
import { isSafeSessionKey } from '../../services/sessionKey.js'

export { PET_NAMES }

// The only route table of the v3 shell. Order is the order of the module rail.
//   ready:           the module has a real screen (the others render ComingSoon)
//   islandMessage:   static phrase of the island while the module has no live data
//   comingSoonCopy:  text of the ComingSoon panel (pet voice), only for !ready modules
//   pet:             the module's own pet, or null (Automações, Ajustes). `icon` is then the rail glyph and `islandPet`
//                    the pet that speaks on the island; use petOf(module) for "the pet to draw".
export const AUTOMATIONS_PATH = '/automations'

export const MODULES = [
  {
    id: 'home',
    pet: 'bit',
    path: '/home',
    label: 'Início',
    ariaLabel: 'Início, em breve',
    ready: false,
    islandMessage: 'Ainda não abri o Início. Volto logo.',
    comingSoonCopy:
      'Ainda estou me arrumando. Quando eu acordar, resumo o seu dia e chamo o colega certo.',
  },
  {
    id: 'tasks',
    pet: 'tiq',
    path: '/tasks',
    label: 'Tarefas',
    ariaLabel: 'Tarefas',
    ready: true,
    islandMessage: 'Pronto pra cuidar das suas tarefas.',
    comingSoonCopy: null,
  },
  {
    id: 'finance',
    pet: 'fin',
    path: '/finance',
    label: 'Finanças',
    ariaLabel: 'Finanças, em breve',
    ready: false,
    islandMessage: 'Ainda não cheguei por aqui.',
    comingSoonCopy:
      'Ainda não cheguei. Quando eu acordar, falo de dinheiro com calma e peço sua aprovação antes de mexer em algo.',
  },
  {
    id: 'projects',
    pet: 'kan',
    path: '/projects',
    label: 'Projetos',
    ariaLabel: 'Projetos e agentes',
    ready: true,
    islandMessage: 'Estou olhando as mesas dos agentes. Um instante.',
    comingSoonCopy: null,
  },
  {
    id: 'board',
    pet: 'navi',
    path: '/board',
    label: 'Board',
    ariaLabel: 'Board',
    ready: true,
    islandMessage: 'Pronto pra cuidar do seu board.',
    comingSoonCopy: null,
  },
  {
    // The first module with no pet of its own (interim, see design/automacoes-lacunas.md): the rail shows `icon`, the
    // island is spoken by `islandPet`.
    id: 'automations',
    pet: null,
    icon: 'bolt',
    islandPet: 'kan',
    path: AUTOMATIONS_PATH,
    label: 'Automações',
    ariaLabel: 'Automações',
    ready: true,
    islandMessage: 'Cuido das suas automações. Escolha uma para rodar.',
    comingSoonCopy: null,
  },
  {
    id: 'artifacts',
    pet: 'arti',
    path: '/artifacts',
    label: 'Artefatos',
    ariaLabel: 'Artefatos',
    ready: true,
    islandMessage: 'Pronto pra cuidar dos seus artefatos.',
    comingSoonCopy: null,
  },
  {
    // No pet of its own either. The rail label is the short "Ajustes": "Configurações" does not fit the 72px item.
    id: 'settings',
    pet: null,
    icon: 'gear',
    islandPet: 'bit',
    path: '/settings',
    label: 'Ajustes',
    ariaLabel: 'Ajustes, configurações',
    ready: true,
    islandMessage: 'Aqui você ajusta o TaskNexus do seu jeito.',
    comingSoonCopy: null,
  },
]

export const DEFAULT_MODULE_ID = 'tasks'

export const BOARD_PATH = '/board'
// There is one board today. The segment after "/board/" is reserved for the board id.
export const DEFAULT_BOARD_ID = 'default'
// The module of the files the agents generate. The segment after "/artifacts/" is reserved: there is no sub-route.
export const ARTIFACTS_PATH = '/artifacts'
// Addresses that moved: the shell replaces them (the query string is dropped: "Todos os chats" and its filters are now
// "Todos" of Projetos, whose filters live in the view context).
export const LEGACY_REDIRECTS = { '/browser': BOARD_PATH, '/projects/chats': '/projects' }

const withoutTrailingSlash = (pathname) => (pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname)

// The address of a copy of an automation (card 410). One that is no route (a malformed id) goes to the list.
const COPY_ADDRESS = /^\/automations\/[^/]+\/clone(\/|$)/

export function legacyRedirectFor(pathname) {
  const normalized = withoutTrailingSlash(pathname)
  if (COPY_ADDRESS.test(normalized) && !routeForPath(normalized)) return AUTOMATIONS_PATH
  return LEGACY_REDIRECTS[normalized] ?? null
}

// The pet that speaks for a module on the island: its own, or the borrowed one of a module with no pet.
export function petOf(module) {
  return module.islandPet ?? module.pet
}

export function moduleById(id) {
  return MODULES.find((module) => module.id === id) || null
}

// Module that owns a pathname (a trailing slash is ignored), or null.
export function moduleForPath(pathname) {
  const normalized = withoutTrailingSlash(pathname)
  return MODULES.find((module) => module.path === normalized) || null
}

const CHAT_PREFIX = '/projects/chat/'
const WORKSPACE_PREFIX = '/projects/w/'
export const PROJECTS_HOME_PATH = '/projects'
export const UNASSIGNED_PATH = '/projects/unassigned'
// Scope value of "outside every workspace" (registryIndex.js NO_WORKSPACE_VALUE), spelled here so that the
// route table does not import the Projetos module.
const NO_WORKSPACE_KEY = '__none'
const MAX_WORKSPACE_KEY_LENGTH = 512

// Path of the screen scoped to a project. The key is encoded as ONE segment; '' is "Todos" (every project),
// which is the module's own path.
export function workspacePath(workspaceKey) {
  if (workspaceKey === '') return PROJECTS_HOME_PATH
  return workspaceKey === NO_WORKSPACE_KEY ? UNASSIGNED_PATH : `${WORKSPACE_PREFIX}${encodeURIComponent(workspaceKey)}`
}

// A workspace key the app could never have made is no route (nothing is requested for it): empty, too long,
// or holding a separator, `?`, `#` or a control character, or exactly `.` / `..` (the key is ONE segment, so
// `Projetos..antigos` is a legitimate name; same rule as isSafeSessionKey).
export function isSafeWorkspaceKey(key) {
  return key.length > 0
    && key.length <= MAX_WORKSPACE_KEY_LENGTH
    && !/[/\\?#]/.test(key)
    && key !== '.'
    && key !== '..'
    && !/[\u0000-\u001f\u007f]/.test(key)
}

// The monitor of the chats of ONE project (phase F of the automations): `/projects/monitor/<encoded workspace key>`.
// The bare `/projects/monitor` is the monitor with no project chosen yet (workspaceKey '').
export const PROJECTS_MONITOR_PATH = '/projects/monitor'

export function projectsMonitorPath(workspaceKey) {
  return workspaceKey ? `${PROJECTS_MONITOR_PATH}/${encodeURIComponent(workspaceKey)}` : PROJECTS_MONITOR_PATH
}

function projectsMonitorRoute(normalized) {
  const base = { moduleId: 'projects', view: 'monitor', sessionKey: null }
  if (normalized === PROJECTS_MONITOR_PATH) return { ...base, workspaceKey: '' }
  let workspaceKey
  try {
    workspaceKey = decodeURIComponent(normalized.slice(PROJECTS_MONITOR_PATH.length + 1))
  } catch {
    return null
  }
  return isSafeWorkspaceKey(workspaceKey) && workspaceKey !== NO_WORKSPACE_KEY ? { ...base, workspaceKey } : null
}

const AUTOMATION_TABS = { '': 'list', runs: 'runs', activity: 'activity' }
const AUTOMATION_ID = /^[1-9]\d{0,15}$/

// The rest of a path after "/automations/". Anything that is not a tab, "new", a plain integer id or "<id>/clone" is no route.
function automationsRoute(rest) {
  const base = { moduleId: 'automations', view: 'automations', sessionKey: null }
  if (Object.hasOwn(AUTOMATION_TABS, rest)) return { ...base, tab: AUTOMATION_TABS[rest], automationId: null }
  if (rest === 'new') return { ...base, tab: 'editor', automationId: null }
  if (AUTOMATION_ID.test(rest)) return { ...base, tab: 'editor', automationId: Number(rest) }
  const [sourceId, action, ...extra] = rest.split('/')
  if (action === 'clone' && extra.length === 0 && AUTOMATION_ID.test(sourceId)) {
    return { ...base, tab: 'editor', automationId: null, cloneFromId: Number(sourceId) }
  }
  return null
}

// Route of a pathname: { moduleId, view: 'screen' | 'board' | 'artifacts' | 'chat' | 'workspace', sessionKey, workspaceKey?,
// boardId? } or null.
//   /board                                            -> the Board (the one board there is)
//   /artifacts                                        -> the Artefatos module
//   /projects/chat/<encodeURIComponent(session_key)>  -> the chat of that session (module `projects`);
//                                                        the key is decoded once; an empty or
//                                                        malformed key is no route
//   /projects/w/<encodeURIComponent(workspace key)>   -> the screen of that workspace (level 2 of Projetos)
//   /projects                                         -> "Todos": the same screen with every project (workspaceKey '')
//   /projects/unassigned                              -> the same screen scoped to "outside every workspace"
//   /automations                                      -> Automações, tab "Automações" (view 'automations', tab 'list')
//   /automations/runs | /automations/activity         -> the tab "Execuções" / "Fila de atividade"
//   /automations/new                                  -> the editor of a new automation
//   /automations/<id>                                 -> the editor of automation <id> (a positive integer)
//   /automations/<id>/clone                           -> the editor of a new automation copied from <id> (`cloneFromId`)
//   /projects/monitor[/<encodeURIComponent(key)>]     -> the monitor of the chats of that project (view 'monitor';
//                                                        workspaceKey '' when none was chosen)
//   anything else                                     -> moduleForPath (a module's own screen)
export function routeForPath(pathname) {
  const normalized = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname
  if (normalized.startsWith(CHAT_PREFIX) || normalized === CHAT_PREFIX.slice(0, -1)) {
    const encoded = normalized.slice(CHAT_PREFIX.length)
    let sessionKey
    try {
      sessionKey = decodeURIComponent(encoded)
    } catch {
      return null
    }
    // A key the app could never have made (a `..` segment, `?`, `#`...) is no route: nothing is requested for it.
    return isSafeSessionKey(sessionKey) ? { moduleId: 'projects', view: 'chat', sessionKey } : null
  }
  if (normalized === BOARD_PATH) {
    return { moduleId: 'board', view: 'board', sessionKey: null, boardId: DEFAULT_BOARD_ID }
  }
  if (normalized === ARTIFACTS_PATH) {
    return { moduleId: 'artifacts', view: 'artifacts', sessionKey: null }
  }
  if (normalized === AUTOMATIONS_PATH || normalized.startsWith(`${AUTOMATIONS_PATH}/`)) {
    return automationsRoute(normalized.slice(AUTOMATIONS_PATH.length + 1))
  }
  if (normalized === PROJECTS_MONITOR_PATH || normalized.startsWith(`${PROJECTS_MONITOR_PATH}/`)) {
    return projectsMonitorRoute(normalized)
  }
  if (normalized === PROJECTS_HOME_PATH) {
    return { moduleId: 'projects', view: 'workspace', sessionKey: null, workspaceKey: '' }
  }
  if (normalized === UNASSIGNED_PATH) {
    return { moduleId: 'projects', view: 'workspace', sessionKey: null, workspaceKey: NO_WORKSPACE_KEY }
  }
  if (normalized.startsWith(WORKSPACE_PREFIX)) {
    let workspaceKey
    try {
      workspaceKey = decodeURIComponent(normalized.slice(WORKSPACE_PREFIX.length))
    } catch {
      return null
    }
    return isSafeWorkspaceKey(workspaceKey)
      ? { moduleId: 'projects', view: 'workspace', sessionKey: null, workspaceKey }
      : null
  }
  const module = moduleForPath(pathname)
  return module ? { moduleId: module.id, view: 'screen', sessionKey: null } : null
}

// The session key a push notification asks for: the service worker opens `/?session=<key>` (shared with
// the V2, it does not change). Only the root path carries it; anything else (or an empty value) is null.
export function pushSessionKey(pathname, search) {
  if (pathname !== '/') return null
  const key = new URLSearchParams(search || '').get('session')
  return isSafeSessionKey(key) ? key : null
}

// Every module but the active one, in rail order.
export function colleaguesOf(moduleId) {
  return MODULES.filter((module) => module.id !== moduleId)
}
