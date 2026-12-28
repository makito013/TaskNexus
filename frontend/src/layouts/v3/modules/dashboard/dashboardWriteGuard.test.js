// Guard of the writes of the Dashboard. useDashboardLayout.js is the one file of this module that touches the client of
// the grids, and only the routes of the Dashboard (ALLOWED_ROUTES). No other file fetches, opens a connection, builds an API address,
// touches web storage or renders HTML from a string (the name of a widget is text, never markup).
//
// The scanner has a battery of cases that prove it goes red. Comments are read out first.
import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const SRC = path.resolve(HERE, '../../../..')

const LAYOUT_OWNER = 'useDashboardLayout.js'
const ALLOWED_ROUTES = ['fetchGrids', 'createGrid', 'deleteGrid', 'moveGrid', 'pinGrid', 'unpinGrid', 'swapGrid', 'updateGrid', 'fetchSavedGrids', 'importSavedGrids', 'discardSavedGrids']
// Every file of the app that may import the client.
const CLIENT_IMPORTERS = [
  'layouts/v3/modules/dashboard/useDashboardLayout.js',
  'layouts/v3/modules/monitor/useActivity.js',
]

const FORBIDDEN_IMPORTS = [
  'services/api',
  'services/automationsApi',
  'services/chatApi',
  'services/chatSocket',
  'services/notifier',
  'services/pushSubscription',
]

const FORBIDDEN_CODE = [
  [/\bdangerouslySetInnerHTML\b|\binnerHTML\b|\bouterHTML\b|\binsertAdjacentHTML\b/, 'writes HTML from a string'],
  [/\bfetch\s*\(/, 'calls fetch( directly'],
  [/\bXMLHttpRequest\b|\bWebSocket\b|\bEventSource\b/, 'opens its own connection'],
  [/(?<![\w$.])(?:alert|confirm|prompt)\s*\(|\bwindow\.(?:alert|confirm|prompt)\b/, 'uses alert(, confirm( or prompt('],
  [/\b(?:localStorage|sessionStorage|indexedDB)\b/, 'uses web storage'],
  [/method\s*:\s*['"](?:POST|PUT|PATCH|DELETE)['"]/i, 'writes with its own HTTP method'],
  [/['"`]\/(?:api|ws)\//, 'builds a server address by hand'],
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

const isModule = (specifier, entry) => specifier.endsWith(entry) || specifier.includes(`${entry}.`)
const importsClient = (source) => importSpecifiers(stripComments(source)).some((specifier) => isModule(specifier, 'services/monitorApi'))

// Violations of a (non-test) source file of modules/dashboard.
function scanDashboardSource(file, source) {
  const problems = []
  const code = stripComments(source)
  const isOwner = path.basename(file) === LAYOUT_OWNER

  if (importsClient(source) && !isOwner) problems.push(`imports services/monitorApi, which only ${LAYOUT_OWNER} may use`)
  for (const specifier of importSpecifiers(code)) {
    const banned = FORBIDDEN_IMPORTS.find((entry) => isModule(specifier, entry))
    if (banned) problems.push(`imports ${banned}`)
  }

  // What is left of the client once the import and the allowed calls are out: a computed member, an alias, a
  // destructuring, another route, the client handed to someone else.
  const allowedCall = isOwner ? new RegExp(`(?<![\\w$.])monitorApi\\.(?:${ALLOWED_ROUTES.join('|')})\\(`, 'g') : /(?!)/g
  const rest = code.replace(/import\s*\{\s*monitorApi\s*\}\s*from\s*['"][^'"]+['"]/g, '').replace(allowedCall, '')
  for (const [use] of rest.matchAll(/(?<![\w$./])monitorApi\b.{0,20}/g)) problems.push(`uses the client in another way: ${use}`)
  if (/import\s*\{[^}]*\bmonitorApi\s+as\b/.test(code)) problems.push('imports the client under another name')
  if (/import\s*\*/.test(code) && importsClient(source)) problems.push('imports the client under another name')

  for (const [pattern, problem] of FORBIDDEN_CODE) if (pattern.test(code)) problems.push(problem)
  return problems
}

function listSources(dir) {
  const files = []
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry)
    if (statSync(full).isDirectory()) files.push(...listSources(full))
    else if (/\.(js|jsx)$/.test(entry) && !/\.test\.(js|jsx)$/.test(entry)) files.push(full)
  }
  return files
}

const SOURCE_FILES = listSources(HERE)

describe('write guard of modules/dashboard', () => {
  it('scans the real source files (positive control)', () => {
    expect(SOURCE_FILES.map((file) => path.basename(file))).toEqual(expect.arrayContaining([
      LAYOUT_OWNER, 'DashboardProvider.jsx', 'DashboardScreen.jsx', 'DashboardWidget.jsx', 'WaitingWidget.jsx', 'WidgetMenu.jsx',
      'AddWidgetDialog.jsx',
    ]))
  })

  it.each(SOURCE_FILES.map((file) => [path.relative(HERE, file), file]))('%s respects the owner rule', (_name, file) => {
    expect(scanDashboardSource(file, readFileSync(file, 'utf8')), file).toEqual([])
  })

  it('the owner really calls its routes (the rule has something to guard)', () => {
    const owner = readFileSync(path.join(HERE, LAYOUT_OWNER), 'utf8')
    for (const route of ALLOWED_ROUTES) expect(owner).toContain(`monitorApi.${route}(`)
  })

  it('only the two hooks of the app import the client of the monitor', () => {
    const importers = listSources(SRC)
      .filter((file) => importsClient(readFileSync(file, 'utf8')))
      .map((file) => path.relative(SRC, file).split(path.sep).join('/'))
    expect(importers.sort()).toEqual(CLIENT_IMPORTERS)
  })
})

describe('scanDashboardSource (the cases prove it goes red)', () => {
  const IMPORT = "import { monitorApi } from '../../../../services/monitorApi.js'\n"

  it.each([
    ['the client in a component', IMPORT, /only useDashboardLayout\.js/],
    ['a dynamic import of the client', "const mod = await import('../../../../services/monitorApi.js')", /only useDashboardLayout\.js/],
    ['a call in a component', 'monitorApi.fetchGrids({ source })', /in another way/],
    ['the generic api client', "import { api } from '../../../../services/api.js'", /services\/api/],
    ['the chat client', "import { chatApi } from '../../../../services/chatApi.js'", /services\/chatApi/],
    ['dangerouslySetInnerHTML', '<div dangerouslySetInnerHTML={{ __html: name }} />', /HTML/],
    ['innerHTML', 'node.innerHTML = name', /HTML/],
    ['a direct fetch', "await fetch('/x')", /fetch\(/],
    ['a socket', "new WebSocket('ws://x')", /own connection/],
    ['alert', "alert('Falhou')", /alert\(/],
    ['confirm', "if (window.confirm('Tirar?')) remove()", /confirm\(/],
    ['web storage', "localStorage.setItem('x', '1')", /web storage/],
    ['an HTTP verb', "const init = { method: 'DELETE' }", /HTTP method/],
    ['an address by hand', 'const url = `/api/monitor/grids/${id}`', /address by hand/],
  ])('goes red for %s', (_label, source, expected) => {
    expect(scanDashboardSource('DashboardScreen.jsx', source).join('\n')).toMatch(expected)
  })

  it.each([
    ['a route of the monitor', 'monitorApi.putLayout(id, [])'],
    ['the activity', 'monitorApi.fetchActivity({})'],
    ['a computed member', "monitorApi['createGrid']({})"],
    ['an optional call', 'monitorApi?.createGrid({})'],
    ['a destructuring', 'const { createGrid } = monitorApi'],
    ['an alias', 'const client = monitorApi'],
    ['the client handed over', 'write(monitorApi)'],
  ])('goes red for %s even in the owner', (_label, source) => {
    expect(scanDashboardSource(LAYOUT_OWNER, IMPORT + source).join('\n')).toMatch(/in another way/)
  })

  it.each([
    ["import { monitorApi as client } from '../../../../services/monitorApi.js'"],
    ["import * as client from '../../../../services/monitorApi.js'"],
  ])('goes red for another name: %s', (source) => {
    expect(scanDashboardSource(LAYOUT_OWNER, source).join('\n')).toMatch(/another name/)
  })

  it('the owner may call its routes, and a comment never counts', () => {
    const calls = ALLOWED_ROUTES.map((route) => `await monitorApi.${route}(id)`).join('\n')
    expect(scanDashboardSource(LAYOUT_OWNER, IMPORT + calls)).toEqual([])
    expect(scanDashboardSource('DashboardScreen.jsx', '// fetch(x), localStorage and monitorApi.pinGrid\nconst fetched = true')).toEqual([])
  })
})
