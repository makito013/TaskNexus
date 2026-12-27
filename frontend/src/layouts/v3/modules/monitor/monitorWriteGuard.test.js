// Guard of the writes of the monitor (phase F, allow list of phase 4, C26.3). Inside this module the monitor REST client
// is imported ONLY by its two hooks (the Dashboard has a guard of its own, dashboardWriteGuard.test.js):
// useActivity.js reads the activity (monitorApi.fetchActivity, the one member any other file may call), and
// useMonitorLayout.js is the one caller of the grid routes. The panels of a chat read through useChatPanelFeed.js
// (guarded by chatWriteGuard.test.js: it reads the chat socket and never sends on it); a terminal panel reaches its
// socket through TerminalFrame with the address TerminalPanel.jsx builds. No other file fetches, opens a connection,
// builds an API address by hand or touches web storage (only monitorPrefs.js may, for the preferences of a device). No
// file of the module renders HTML from a string (a grid name is text, never markup).
//
// The scanner is exported and a fixture battery proves it goes red (a source-reading test that never fails proves
// nothing). Comments are read out first, so a word in a comment never counts.
import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const SRC = path.resolve(HERE, '../../../..')

export const LAYOUT_WRITER = 'useMonitorLayout.js'
export const ACTIVITY_READER = 'useActivity.js'
const API_OWNERS = [LAYOUT_WRITER, ACTIVITY_READER]
// The member of monitorApi each owner other than the writer may call.
const ALLOWED_CALLS = { [ACTIVITY_READER]: ['fetchActivity'] }
const GRID_ROUTES = ['fetchGrids', 'createGrid', 'renameGrid', 'deleteGrid', 'pinGrid', 'unpinGrid', 'moveGrid']
const CHAT_FEED = 'useChatPanelFeed.js'
const STORAGE_OWNER = 'monitorPrefs.js'
const TERMINAL_SOCKET_OWNER = 'TerminalPanel.jsx'

const FORBIDDEN_IMPORTS = [
  'services/api',
  'services/automationsApi',
  'services/notifier',
  'services/pushSubscription',
  'hooks/useTasks',
  'hooks/useCards',
]

function stripComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
}

function importSpecifiers(code) {
  const found = []
  for (const match of code.matchAll(/(?:^|[\s;])(?:import|export)\s+(?:[^'"()]*?\s+from\s+)?['"]([^'"]+)['"]/g)) found.push(match[1])
  for (const match of code.matchAll(/\bimport\(\s*['"]([^'"]+)['"]\s*\)/g)) found.push(match[1])
  return found
}

const endsWithModule = (specifier, entry) => specifier.endsWith(entry) || specifier.includes(`${entry}.`)

// Violations of a (non-test) source file of modules/monitor.
export function scanMonitorSource(file, source) {
  const problems = []
  const code = stripComments(source)
  const name = path.basename(file)

  for (const specifier of importSpecifiers(code)) {
    if (endsWithModule(specifier, 'services/monitorApi') && !API_OWNERS.includes(name)) {
      problems.push('imports services/monitorApi, which only useActivity.js and useMonitorLayout.js may use')
    }
    if ((endsWithModule(specifier, 'services/chatApi') || endsWithModule(specifier, 'services/chatSocket')) && name !== CHAT_FEED) {
      problems.push(`imports the chat client, which only ${CHAT_FEED} may use`)
    }
    const banned = FORBIDDEN_IMPORTS.find((entry) => endsWithModule(specifier, entry))
    if (banned) problems.push(`imports ${banned}`)
  }

  if (name !== LAYOUT_WRITER) {
    const allowed = ALLOWED_CALLS[name] ?? []
    // Not preceded by "/" or ".": the import path `…/services/monitorApi.js` is not a call.
    for (const [, member] of code.matchAll(/(?<![\w$./])monitorApi\s*(?:\?\.|\.)\s*(\w+)/g)) {
      if (!allowed.includes(member)) problems.push(`calls monitorApi.${member} outside ${LAYOUT_WRITER}`)
    }
    if (/(?<![\w$./])monitorApi\s*(?:\?\.\s*)?\[/.test(code)) problems.push(`reaches monitorApi by a computed member outside ${LAYOUT_WRITER}`)
  }
  if (/\bdangerouslySetInnerHTML\b/.test(code)) problems.push('renders HTML with dangerouslySetInnerHTML')
  if (/\binnerHTML\b|\bouterHTML\b|\binsertAdjacentHTML\b/.test(code)) problems.push('writes HTML with innerHTML')
  if (/\bfetch\s*\(/.test(code)) problems.push('calls fetch( directly')
  if (/\bXMLHttpRequest\b|\bWebSocket\b|\bEventSource\b/.test(code)) problems.push('opens its own connection')
  if (/(?<![\w$.])alert\s*\(|\bwindow\.alert\b/.test(code)) problems.push('uses alert(')
  if (/(?<![\w$.])confirm\s*\(|\bwindow\.confirm\b|(?<![\w$.])prompt\s*\(/.test(code)) problems.push('uses confirm( or prompt(')
  if (name !== STORAGE_OWNER && /\b(?:localStorage|sessionStorage|indexedDB)\b/.test(code)) problems.push('uses web storage')
  if (/method\s*:\s*['"](?:POST|PUT|PATCH|DELETE)['"]/i.test(code)) problems.push('writes with its own HTTP method')
  if (/\{[^}]*\}\s*=\s*monitorApi\b/.test(code) || /\b(?:const|let|var)\s+\w+\s*=\s*monitorApi\s*(?:[;,\n)]|$)/.test(code)) {
    problems.push('destructures or aliases monitorApi')
  }
  if (/['"`]\/api\//.test(code)) problems.push('builds an API URL by hand')
  if (name !== TERMINAL_SOCKET_OWNER && /\/ws\//.test(code)) problems.push(`builds a socket address outside ${TERMINAL_SOCKET_OWNER}`)
  return problems
}

const isTestFile = (entry) => /\.test\.(js|jsx)$/.test(entry)

function listSources(dir) {
  const files = []
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry)
    if (statSync(full).isDirectory()) files.push(...listSources(full))
    else if (/\.(js|jsx)$/.test(entry) && !isTestFile(entry)) files.push(full)
  }
  return files
}

const SOURCE_FILES = listSources(HERE)

describe('write guard of modules/monitor', () => {
  it('scans the real source files, the owners included (positive control)', () => {
    const names = SOURCE_FILES.map((file) => path.basename(file))
    expect(names).toEqual(expect.arrayContaining([
      ...API_OWNERS, CHAT_FEED, STORAGE_OWNER, TERMINAL_SOCKET_OWNER, 'MonitorScreen.jsx', 'LiveGrid.jsx', 'ActivityList.jsx', 'ChatPanel.jsx',
      'GridTabs.jsx', 'GridManageBar.jsx', 'GridNameDialog.jsx', 'GridNotice.jsx', 'GridSheet.jsx',
    ]))
  })

  it.each(SOURCE_FILES.map((file) => [path.relative(HERE, file), file]))('%s respects the owner rule', (_name, file) => {
    expect(scanMonitorSource(file, readFileSync(file, 'utf8')), file).toEqual([])
  })

  it('the owners really use what only they may (the rule has something to guard)', () => {
    const writer = readFileSync(path.join(HERE, LAYOUT_WRITER), 'utf8')
    for (const route of GRID_ROUTES) expect(writer).toMatch(new RegExp(`monitorApi\\.${route}\\(`))
    expect(readFileSync(path.join(HERE, ACTIVITY_READER), 'utf8')).toMatch(/monitorApi\.fetchActivity/)
    expect(readFileSync(path.join(HERE, STORAGE_OWNER), 'utf8')).toMatch(/localStorage/)
    expect(readFileSync(path.join(HERE, TERMINAL_SOCKET_OWNER), 'utf8')).toMatch(/\/ws\/automation-terminal\//)
  })

  it('the whole-list routes of phase 3 left the front: no source file of src calls them', () => {
    const offenders = listSources(SRC)
      .filter((file) => /fetchLayout\(|putLayout\(/.test(readFileSync(file, 'utf8')))
      .map((file) => path.relative(SRC, file))
    expect(offenders).toEqual([])
  })
})

describe('scanMonitorSource (fixtures prove the detector goes red)', () => {
  const scan = (source, file = 'LiveGrid.jsx') => scanMonitorSource(file, source)

  it.each([
    ['the monitor client in a component', "import { monitorApi } from '../../../../services/monitorApi.js'", /monitorApi/],
    ['a dynamic import of the monitor client', "const mod = await import('../../../../services/monitorApi.js')", /monitorApi/],
    ['the chat api in a component', "import { chatApi } from '../../../../services/chatApi.js'", /chat client/],
    ['the chat socket in a component', "import { connect } from '../../../../services/chatSocket.js'", /chat client/],
    ['the generic api client', "import { api } from '../../../../services/api.js'", /services\/api/],
    ['the automations client', "import { automationsApi } from '../../../../services/automationsApi.js'", /automationsApi/],
    ['a write of a layout in a component', 'monitorApi.putLayout(id, [])', /calls monitorApi\.putLayout outside useMonitorLayout\.js/],
    ['a grid created in a component', "monitorApi.createGrid({ source, name: 'Grade 2' })", /calls monitorApi\.createGrid outside/],
    ['a grid deleted in a component', 'monitorApi.deleteGrid(id, revision)', /calls monitorApi\.deleteGrid outside/],
    ['a pin in a component', 'monitorApi.pinGrid(id, panels)', /calls monitorApi\.pinGrid outside/],
    ['a move in a component', "monitorApi.moveGrid(id, 'later')", /calls monitorApi\.moveGrid outside/],
    ['even the activity read in a component', 'monitorApi.fetchActivity({ source })', /calls monitorApi\.fetchActivity outside/],
    ['an optional call', 'monitorApi?.unpinGrid(id, [key])', /calls monitorApi\.unpinGrid outside/],
    ['a computed member', "monitorApi['renameGrid'](id, name)", /computed member/],
    ['dangerouslySetInnerHTML', '<div dangerouslySetInnerHTML={{__html: name}} />', /dangerouslySetInnerHTML/],
    ['innerHTML', 'el.innerHTML = name', /innerHTML/],
    ['insertAdjacentHTML', "el.insertAdjacentHTML('beforeend', name)", /innerHTML/],
    ['a direct fetch', "await fetch('/x', { method: 'PUT' })", /fetch\(/],
    ['a socket', "new WebSocket('ws://x')", /own connection/],
    ['alert', "alert('Falhou')", /alert\(/],
    ['confirm', "if (confirm('Soltar?')) unpin()", /confirm\(/],
    ['web storage', "localStorage.setItem('x', '1')", /web storage/],
    ['an HTTP verb of its own', "const init = { method: 'PUT' }", /HTTP method/],
    ['a destructured client', 'const { putLayout } = monitorApi', /destructures/],
    ['an API URL built by hand', 'const url = `/api/monitor/layouts/${id}`', /URL by hand/],
    ['a socket address outside the terminal panel', 'const url = `/ws/chat/${key}`', /socket address/],
  ])('goes red for %s', (_label, source, expected) => {
    const problems = scan(source)
    expect(problems.length).toBeGreaterThan(0)
    expect(problems.join('\n')).toMatch(expected)
  })

  it('the reading hook may only read the activity; the layout hook may call every grid route', () => {
    const imports = "import { monitorApi } from '../../../../services/monitorApi.js'\n"
    expect(scan(`${imports}monitorApi.fetchActivity({})`, ACTIVITY_READER)).toEqual([])
    expect(scan(`${imports}monitorApi.fetchGrids({ source })`, ACTIVITY_READER).join()).toMatch(/calls monitorApi\.fetchGrids outside useMonitorLayout\.js/)
    expect(scan(`${imports}monitorApi.pinGrid(id, [])`, ACTIVITY_READER).join()).toMatch(/calls monitorApi\.pinGrid outside/)
    expect(scan(`${imports}${GRID_ROUTES.map((route) => `monitorApi.${route}(id)`).join('\n')}`, LAYOUT_WRITER)).toEqual([])
    expect(scan(`${imports}el.innerHTML = name`, LAYOUT_WRITER).join()).toMatch(/innerHTML/)
  })

  it('only monitorPrefs.js may touch web storage, and only TerminalPanel.jsx may name a socket path', () => {
    expect(scan('window.localStorage.getItem(k)', STORAGE_OWNER)).toEqual([])
    expect(scan('window.localStorage.getItem(k)', 'MonitorScreen.jsx')).not.toEqual([])
    expect(scan('const p = `/ws/automation-terminal/${id}`', TERMINAL_SOCKET_OWNER)).toEqual([])
    expect(scan('const p = `/ws/automation-terminal/${id}`', 'ChatPanel.jsx')).not.toEqual([])
  })

  it('does not flag comments or what a component may use', () => {
    const source = [
      "import { useActivity } from './useActivity.js'",
      '// fetch(x), localStorage, monitorApi.putLayout and /api/monitor in a comment are ignored',
      'const confirmed = true',
      'const { rows } = useActivity({ source })',
    ].join('\n')
    expect(scan(source)).toEqual([])
  })
})
