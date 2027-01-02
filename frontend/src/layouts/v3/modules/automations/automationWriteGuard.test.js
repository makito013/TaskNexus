// Guard of the writes of the module Automações. The api client of the module is imported ONLY by the hooks that own a
// call (the ones that write and the ones that read), and the ones that read never call a write of it (create, update,
// enable, delete, run, cancel, retry, switch, ack, triage, untriage). Every other file renders what it is handed and calls what it is handed. No component fetches,
// opens a socket, asks the browser, or touches web storage (only runsSeen.js and editorDraft.js may, for the "seen" mark and the draft of a device).
//
// The scanner is exported and a fixture battery proves it goes red (a source-reading test that never fails proves
// nothing). Comments are read out first, so a word in a comment never counts.
import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))

export const WRITERS = ['useAutomations.js', 'useRuns.js', 'useScheduleInfo.js']
export const READERS = ['useCapabilities.js', 'useCardOptions.js', 'useCommandPreview.js', 'useReadyCommands.js', 'useBoardColumns.js', 'useAgentOptions.js', 'useSchedulePreview.js', 'useAttentionRuns.js', 'useHeldQuestions.js']
// The time zone of the server is written by one hook only (PUT /api/automations/timezone).
const TIMEZONE_WRITER = 'useScheduleInfo.js'
// The board columns and the questions of a card come from the generic client, and only the hooks that read them may
// import it.
const BOARD_API_OWNERS = ['useBoardColumns.js', 'useHeldQuestions.js']
const API_OWNERS = [...WRITERS, ...READERS]
const STORAGE_OWNER = 'runsSeen.js'
const STORAGE_OWNERS = [STORAGE_OWNER, 'editorDraft.js']

const FORBIDDEN_IMPORTS = [
  'services/chatApi',
  'services/chatSocket',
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

// Violations of a (non-test) source file of modules/automations.
export function scanAutomationsSource(file, source) {
  const problems = []
  const code = stripComments(source)
  const name = path.basename(file)

  for (const specifier of importSpecifiers(code)) {
    if (endsWithModule(specifier, 'services/automationsApi') && !API_OWNERS.includes(name)) {
      problems.push('imports services/automationsApi, which only the hooks that own a call may use')
    }
    if (endsWithModule(specifier, 'services/api') && !BOARD_API_OWNERS.includes(name)) {
      problems.push('imports services/api, which only useBoardColumns.js and useHeldQuestions.js may use')
    }
    const banned = FORBIDDEN_IMPORTS.find((entry) => endsWithModule(specifier, entry))
    if (banned) problems.push(`imports ${banned}`)
  }

  if (READERS.includes(name) && /automationsApi\s*\.\s*(?:create|update|set|put|delete|run|cancel|retry|continue|switch|ack|triage|untriage)\w*/.test(code)) {
    problems.push('a reading hook calls a write')
  }
  if (name !== TIMEZONE_WRITER && /\bputTimezone\b/.test(code)) problems.push('writes the time zone outside useScheduleInfo.js')
  if (/\bfetch\s*\(/.test(code)) problems.push('calls fetch( directly')
  if (/\bXMLHttpRequest\b|\bWebSocket\b|\bEventSource\b/.test(code)) problems.push('opens its own connection')
  if (/(?<![\w$.])alert\s*\(|\bwindow\.alert\b/.test(code)) problems.push('uses alert(')
  if (/(?<![\w$.])confirm\s*\(|\bwindow\.confirm\b|(?<![\w$.])prompt\s*\(/.test(code)) problems.push('uses confirm( or prompt(')
  if (!STORAGE_OWNERS.includes(name) && /\b(?:localStorage|sessionStorage|indexedDB)\b/.test(code)) problems.push('uses web storage')
  if (/\bnew\s+Notification\b|\bAudioContext\b/.test(code)) problems.push('notifies or plays sound')
  if (/method\s*:\s*['"](?:POST|PUT|PATCH|DELETE)['"]/i.test(code)) problems.push('writes with its own HTTP method')
  if (/\{[^}]*\}\s*=\s*automationsApi\b/.test(code) || /\b(?:const|let|var)\s+\w+\s*=\s*automationsApi\s*(?:[;,\n)]|$)/.test(code)) {
    problems.push('destructures or aliases automationsApi')
  }
  // The text the agent receives comes from the server (the preview); a component never builds an API URL by hand.
  if (/['"`]\/api\/(?:automations|monitor)\b/.test(code)) problems.push('builds an API URL by hand')
  return problems
}

const isTestFile = (entry) => /\.test\.(js|jsx)$/.test(entry)

function listSources(dir) {
  const files = []
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry)
    if (statSync(full).isDirectory()) files.push(...listSources(full))
    else if (/\.(js|jsx)$/.test(entry) && !isTestFile(entry) && !/Fixtures?\.js$/.test(entry)) files.push(full)
  }
  return files
}

const SOURCE_FILES = listSources(HERE)

describe('write guard of modules/automations', () => {
  it('scans the real source files, the owners included (positive control)', () => {
    const names = SOURCE_FILES.map((file) => path.basename(file))
    expect(names).toEqual(expect.arrayContaining([...API_OWNERS, ...STORAGE_OWNERS, 'AutomationsScreen.jsx', 'AutomationEditor.jsx', 'RunNowDialog.jsx', 'RunsTab.jsx', 'RunsViewSwitch.jsx']))
  })

  it.each(SOURCE_FILES.map((file) => [path.relative(HERE, file), file]))('%s respects the owner rule', (_name, file) => {
    expect(scanAutomationsSource(file, readFileSync(file, 'utf8')), file).toEqual([])
  })

  it('the owners really use what only they may (the rule has something to guard)', () => {
    for (const writer of WRITERS) expect(readFileSync(path.join(HERE, writer), 'utf8')).toMatch(/services\/automationsApi\.js/)
    expect(readFileSync(path.join(HERE, 'useAutomations.js'), 'utf8')).toMatch(/createAutomation/)
    expect(readFileSync(path.join(HERE, 'useRuns.js'), 'utf8')).toMatch(/cancelRun/)
    expect(readFileSync(path.join(HERE, 'useRuns.js'), 'utf8')).toMatch(/retryNow[\s\S]*switchAgent[\s\S]*ackRun[\s\S]*triageRun[\s\S]*untriageRun/)
    for (const owner of STORAGE_OWNERS) expect(readFileSync(path.join(HERE, owner), 'utf8')).toMatch(/localStorage/)
  })
})

describe('scanAutomationsSource (fixtures prove the detector goes red)', () => {
  const scan = (source, file = 'RunRow.jsx') => scanAutomationsSource(file, source)

  it.each([
    ['the api client outside the owners', "import { automationsApi } from '../../../../services/automationsApi.js'", /automationsApi/],
    ['a dynamic import of the api', "const mod = await import('../../../../services/automationsApi.js')", /automationsApi/],
    ['a re-export of the api', "export { automationsApi } from '../../../../services/automationsApi.js'", /automationsApi/],
    ['the generic api client', "import { api } from '../../../../services/api.js'", /services\/api/],
    ['the generic api client in a reader that is not the board one', "import { api } from '../../../../services/api.js'\n// x", /services\/api/],
    ['the chat api', "import { chatApi } from '../../../../services/chatApi.js'", /chatApi/],
    ['the chat socket', "import { connect } from '../../../../services/chatSocket.js'", /chatSocket/],
    ['a direct fetch', "await fetch('/x', { method: 'POST' })", /fetch\(/],
    ['a socket', "new WebSocket('ws://x')", /own connection/],
    ['alert', "alert('Falhou')", /alert\(/],
    ['window.alert', "window.alert('Falhou')", /alert\(/],
    ['confirm', "if (confirm('Excluir?')) remove()", /confirm\(/],
    ['prompt', "const name = prompt('Nome')", /prompt\(/],
    ['web storage', "localStorage.setItem('x', '1')", /web storage/],
    ['session storage', "sessionStorage.getItem('x')", /web storage/],
    ['a Notification', "new Notification('x')", /notifies/],
    ['an HTTP verb of its own', "const init = { method: 'DELETE' }", /HTTP method/],
    ['an aliased client', "const client = automationsApi\nclient.x()", /aliases/],
    ['a destructured client', "const { runNow } = automationsApi", /destructures/],
    ['an API URL built by hand', "const url = `/api/automations/${id}/runs`", /URL by hand/],
  ])('goes red for %s', (_label, source, expected) => {
    const problems = scan(source)
    expect(problems.length).toBeGreaterThan(0)
    expect(problems.join('\n')).toMatch(expected)
  })

  it('lets the writing hooks call the writes and any owner import the api', () => {
    const source = "import { automationsApi } from '../../../../services/automationsApi.js'\nautomationsApi.createAutomation(x)\nautomationsApi.cancelRun(y)"
    for (const writer of WRITERS) expect(scan(source, writer)).toEqual([])
    expect(scan("import { automationsApi } from '../../../../services/automationsApi.js'\nautomationsApi.fetchCapabilities()", 'useCapabilities.js')).toEqual([])
    expect(scan(source, 'AutomationRow.jsx')).not.toEqual([])
  })

  it('a reading hook may not write', () => {
    const source = "import { automationsApi } from '../../../../services/automationsApi.js'\nautomationsApi.runNow(1)"
    expect(scan(source, 'useCardOptions.js')).not.toEqual([])
  })

  it.each([
    ['retryNow', "automationsApi.retryNow('a')"],
    ['switchAgent', "automationsApi.switchAgent('a', 'b')"],
    ['ackRun', "automationsApi.ackRun('a')"],
    ['triageRun', "automationsApi.triageRun('a', 'done')"],
    ['untriageRun', "automationsApi.untriageRun('a')"],
  ])('a reading hook may not call %s', (_name, call) => {
    const source = `import { automationsApi } from '../../../../services/automationsApi.js'\n${call}`
    expect(scan(source, 'useAgentOptions.js')).not.toEqual([])
    expect(scan(source, 'useRuns.js')).toEqual([])
    expect(scan(source, 'RunRow.jsx')).not.toEqual([])
  })

  it('the time zone is written by useScheduleInfo.js only', () => {
    const source = "import { automationsApi } from '../../../../services/automationsApi.js'\nautomationsApi.putTimezone('America/Sao_Paulo')"
    expect(scan(source, 'useScheduleInfo.js')).toEqual([])
    expect(scan(source, 'useSchedulePreview.js').join('\n')).toMatch(/time zone|a reading hook/)
    expect(scan(source, 'useAutomations.js').join('\n')).toMatch(/time zone outside/)
    expect(scan('props.putTimezone(name)', 'TimezoneBlock.jsx').join('\n')).toMatch(/time zone outside/)
    expect(scan("const info = await automationsApi.getScheduleInfo()", 'useScheduleInfo.js')).toEqual([])
  })

  it('the agent options reader reads and does not write', () => {
    const source = "import { automationsApi } from '../../../../services/automationsApi.js'\nautomationsApi.fetchAgentOptions(id)"
    expect(scan(source, 'useAgentOptions.js')).toEqual([])
  })

  it('only runsSeen.js may touch web storage', () => {
    expect(scan('window.localStorage.getItem(k)', 'runsSeen.js')).toEqual([])
    expect(scan('window.localStorage.getItem(k)', 'useRuns.js')).not.toEqual([])
    expect(scan('window.localStorage.getItem(k)', 'AutomationsScreen.jsx')).not.toEqual([])
  })

  it('the owners are still refused alert and fetch', () => {
    expect(scan("alert('x')", 'useAutomations.js')).not.toEqual([])
    expect(scan("fetch('/x')", 'useRuns.js')).not.toEqual([])
  })

  it('does not flag comments, other words or what a component may use', () => {
    const source = [
      "import { useAutomationsData } from './AutomationsContext.jsx'",
      '// alert(x), fetch(x), localStorage and runNow in a comment are ignored',
      'const confirmed = true',
      'const label = "calert"',
      'const { data } = useAutomationsData()',
      'toast.push({ text })',
    ].join('\n')
    expect(scan(source)).toEqual([])
  })
})
