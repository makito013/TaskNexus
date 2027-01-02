// Every code the server can refuse a request with has a text in every language, with the params the server sends. The lists
// are read from the Python sources: a new code there fails here until somebody writes it.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { REQUIRED_LANGUAGES } from '../languages.js'
import { codeKeys } from './catalogRules.js'
import { SRC_DIR } from './sources.js'

const files = import.meta.glob('../locales/*/server*.json', { eager: true, import: 'default' })
const textsOf = (language, namespace) => files[`../locales/${language}/${namespace}.json`]
const python = (file) => readFileSync(path.join(SRC_DIR, '../../backend/app', file), 'utf8').replaceAll('\r\n', '\n')

const quoted = (text) => [...text.matchAll(/"([^"]+)"/g)].map((match) => match[1])

// What is between the brackets of `NAME = (…)` or `NAME: type = {…}` at the top of a module, without the comments. The value
// ends at a bracket that starts a line, or at the end of its own line.
function listOf(source, name) {
  const [, oneLine, lines] = new RegExp(`^${name}(?:: [^\\n]+?)? = [({](?:([^\\n]+)[)}]$|\\n([\\s\\S]*?)\\n[)}]$)`, 'm').exec(source)
  return (oneLine ?? lines).replace(/#.*$/gm, '')
}

const codesOf = (source, name) => quoted(listOf(source, name))

// `"code": ("param", …),` -> { code: ['param', …] }
const paramsOf = (source, name) => Object.fromEntries(
  [...listOf(source, name).matchAll(/"([^"]+)": \(([^)]*)\)/g)].map(([, code, params]) => [code, quoted(params)]),
)

const api = python('api_errors.py')
const ERROR_PARAMS = paramsOf(api, 'ERROR_PARAMS')
const FOLDER_PROBLEM_PARAMS = paramsOf(api, 'FOLDER_PROBLEM_PARAMS')
// These errors send no params.
const OTHER_CODES = [
  ...codesOf(python('chat/errors.py'), 'REQUEST_CODES'),
  ...codesOf(python('automation/errors.py'), 'REQUEST_CODES'),
  ...codesOf(python('card_file_retention.py'), 'BOARD_FILES_CODES'),
]
const CODES = { ...Object.fromEntries(OTHER_CODES.map((code) => [code, []])), ...ERROR_PARAMS }

// The codes that have a text: a plural counts once.
const textsByCode = (group) => [...codeKeys({ group })].map((key) => key.slice('group:'.length))

// The variables of the texts that the server does not send: they would show as "{{name}}".
function unknownVariables(texts, params) {
  return Object.entries(texts).flatMap(([key, text]) => {
    const sent = params[key] ?? params[key.replace(/_(zero|one|other)$/, '')] ?? []
    return [...text.matchAll(/\{\{([^}]+)\}\}/g)].filter(([, name]) => !sent.includes(name)).map(([, name]) => `${key} ${name}`)
  })
}

it('reads the lists of the backend whole', () => {
  expect(ERROR_PARAMS).toMatchObject({ invalid_input: ['field'], card_attachment_limit: ['card_id', 'max'], agent_chat_no_output: ['command'] })
  expect(Object.keys(FOLDER_PROBLEM_PARAMS)).toEqual(expect.arrayContaining(['empty', 'workspace_mismatch']))
  expect(OTHER_CODES).toEqual(expect.arrayContaining([
    'project_not_found', 'resume_unavailable', 'automation_not_found', 'questions_pending', 'too_many_terminal_panels',
    'done_column_missing', 'unsafe_instance',
  ]))
  expect(listOf('# X = ("no")\nX: dict[str, int] = {\n    "a": (),  # "b" )\n}\nY = ("c",)\n', 'X')).not.toContain('"b"')
  expect(codesOf('X = (\n    "a",\n)\nY = ("c", "d")\n', 'Y')).toEqual(['c', 'd'])
})

describe.each(REQUIRED_LANGUAGES)('%s', (language) => {
  const { codes, folderProblems } = textsOf(language, 'serverErrors')

  it('has a text for every code, and none for a code that does not exist', () => {
    expect(textsByCode(codes).sort()).toEqual(Object.keys(CODES).sort())
    expect(textsByCode(folderProblems).sort()).toEqual(Object.keys(FOLDER_PROBLEM_PARAMS).sort())
  })

  it('uses only the params the server sends', () => {
    expect(unknownVariables(codes, CODES)).toEqual([])
    expect(unknownVariables(folderProblems, FOLDER_PROBLEM_PARAMS)).toEqual([])
  })

  it('writes a code sent with a count as a plural', () => {
    const counted = Object.keys(CODES).filter((code) => CODES[code].includes('count'))
    expect(counted.filter((code) => !Object.hasOwn(codes, `${code}_other`))).toEqual([])
  })
})
