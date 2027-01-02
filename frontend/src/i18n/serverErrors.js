// The refusals of the server in the language of the screen. The server sends a code and its parameters; the words are ours.
import { getLanguage, t, textsOf } from './index.js'
import { BASE_LANGUAGE } from './languages.js'

// Reads the body of a refused request, whatever the route: { code, params, serverMessage }.
//   { detail, code, params }              board, files, automations
//   { detail: { code, message } }         chat and workspaces
//   { detail: { reason, message } }       columns
//   { success: false, error, code }       viewer and artifacts
//   { detail: [{ msg }] }                 validation (422)
export function readServerError(body) {
  const detail = body?.detail
  const structured = detail !== null && typeof detail === 'object' && !Array.isArray(detail) ? detail : null
  const messages = [body?.error, detail, structured?.message, Array.isArray(detail) ? detail[0]?.msg : null]
  return {
    code: [body?.code, structured?.code, structured?.reason].find((value) => typeof value === 'string') ?? null,
    params: body?.params ?? structured?.params ?? {},
    serverMessage: messages.find((value) => typeof value === 'string' && value !== '') ?? null,
  }
}

// `fetch` rejects with a TypeError when there is no answer; chatApi wraps it with this code.
const isNetworkFailure = (error) => error instanceof TypeError || error?.code === 'network_error'

const HTTP_STATUS_ONLY = /^HTTP \d+$/

function messageOf(error) {
  const message = error?.serverMessage || error?.message
  return message && !HTTP_STATUS_ONLY.test(message) ? message : null
}

function knownText({ code, params }, group) {
  if (typeof code !== 'string') return null
  const codes = textsOf('serverErrors', group)
  // A plural text needs its count: without it the message of the server says more than we could.
  const isPlural = Object.hasOwn(codes, `${code}_other`) && typeof params?.count === 'number'
  if (!Object.hasOwn(codes, code) && !isPlural) return null
  // `replace` keeps the names the server chose apart from the options of i18next ("lng", "context"…).
  return t(`serverErrors:${group}.${code}`, { replace: params ?? {}, count: params?.count })
}

// What to show for a failed call: { text, serverDetail }. `error` carries what readServerError gave. `fallbackKey` is the
// sentence of the screen for a refusal nobody translated; outside pt-BR `serverDetail` brings the original message, as it came
// (it may be in Portuguese or in English), to be shown next to it. In pt-BR that message is the text, as it always was.
export function describeServerError(error, { fallbackKey = 'serverErrors:generic' } = {}) {
  if (isNetworkFailure(error)) return { text: t('serverErrors:network'), serverDetail: null }
  const known = knownText(error ?? {}, 'codes')
  if (known) return { text: known, serverDetail: null }
  const message = messageOf(error)
  if (!message) return { text: t(fallbackKey), serverDetail: null }
  if (getLanguage() === BASE_LANGUAGE) return { text: message, serverDetail: null }
  return { text: t(fallbackKey), serverDetail: t('serverErrors:detail', { message }) }
}

// What is wrong with one of the folders typed, from `detail.problems` ({ path, code, message, params }). The codes are short
// words ("empty", "not_found"), so their texts stay apart. An unknown one shows the message of the server.
export const describeFolderProblem = (problem) => knownText(problem, 'folderProblems') ?? problem.message
