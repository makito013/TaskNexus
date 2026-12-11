// Guard of the writes of the monitor (phase F). The monitor REST client is imported ONLY by its two hooks: useActivity.js
// reads (and may never call a write), useMonitorLayout.js is the one writer of a layout (putLayout). The panels of a chat
// read through useChatPanelFeed.js (guarded by chatWriteGuard.test.js: it reads the chat socket and never sends on it);
// a terminal panel reaches its socket through TerminalFrame with the address TerminalPanel.jsx builds. No other file
// fetches, opens a connection, builds an API address by hand or touches web storage (only monitorPrefs.js may, for the
// "Painéis por linha" of a device).
//
// The scanner is exported and a fixture battery proves it goes red (a source-reading test that never fails proves
// nothing). Comments are read out first, so a word in a comment never counts.
import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))

export const LAYOUT_WRITER = 'useMonitorLayout.js'
export const ACTIVITY_READER = 'useActivity.js'
const API_OWNERS = [LAYOUT_WRITER, ACTIVITY_READER]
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

  if (name !== LAYOUT_WRITER && /monitorApi\s*\.\s*put\w*/.test(code)) problems.push(`writes a layout outside ${LAYOUT_WRITER}`)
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
    ]))
  })

  it.each(SOURCE_FILES.map((file) => [path.relative(HERE, file), file]))('%s respects the owner rule', (_name, file) => {
    expect(scanMonitorSource(file, readFileSync(file, 'utf8')), file).toEqual([])
  })

  it('the owners really use what only they may (the rule has something to guard)', () => {
    expect(readFileSync(path.join(HERE, LAYOUT_WRITER), 'utf8')).toMatch(/monitorApi\.putLayout/)
    expect(readFileSync(path.join(HERE, ACTIVITY_READER), 'utf8')).toMatch(/monitorApi\.fetchActivity/)
    expect(readFileSync(path.join(HERE, STORAGE_OWNER), 'utf8')).toMatch(/localStorage/)
    expect(readFileSync(path.join(HERE, TERMINAL_SOCKET_OWNER), 'utf8')).toMatch(/\/ws\/automation-terminal\//)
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
    ['a write of a layout in a component', 'monitorApi.putLayout(id, [])', /writes a layout/],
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

  it('the reading hook may read and never write; the layout hook may write', () => {
    const imports = "import { monitorApi } from '../../../../services/monitorApi.js'\n"
    expect(scan(`${imports}monitorApi.fetchActivity({})`, ACTIVITY_READER)).toEqual([])
    expect(scan(`${imports}monitorApi.putLayout(id, [])`, ACTIVITY_READER).join()).toMatch(/writes a layout/)
    expect(scan(`${imports}monitorApi.fetchLayout(id)\nmonitorApi.putLayout(id, [])`, LAYOUT_WRITER)).toEqual([])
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
