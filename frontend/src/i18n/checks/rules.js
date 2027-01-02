// The rules over the source code: each takes a source and returns [{ line, problem }]. They are heuristics: a false positive
// is silenced with `// i18n-ignore: <reason>`, at the end of its line or alone on the line above.
import { importedNames, parseSource, textOf, walk } from './ast.js'

const IGNORE = /i18n-ignore(?::\s*(\S.*))?/

// Applies a rule and the ignore comments. An ignore with no reason is a problem too.
function applyRule(source, rule) {
  const ast = parseSource(source)
  const ignored = new Set()
  const lines = source.split('\n')
  const problems = []
  for (const comment of ast.comments) {
    const match = IGNORE.exec(comment.value)
    if (!match) continue
    if (!match[1]) {
      problems.push({ line: comment.loc.start.line, problem: 'i18n-ignore without a reason' })
      continue
    }
    const { start, end } = comment.loc
    // "{" is the one of a comment between tags.
    const standsAlone = /^[\s{]*$/.test(lines[start.line - 1].slice(0, start.column))
    ignored.add(standsAlone ? end.line + 1 : end.line)
  }
  rule(ast, (node, problem) => {
    const { line } = node.loc.start
    if (!ignored.has(line)) problems.push({ line, problem })
  })
  return problems
}

const isFunction = (node) => /^(FunctionDeclaration|FunctionExpression|ArrowFunctionExpression|ObjectMethod|ClassMethod|ClassPrivateMethod)$/.test(node.type)
const keyName = (node) => (node.computed ? null : node.key?.name ?? node.key?.value)

// -- texts written in the code -----------------------------------------------------------------------------------------

const LETTER = /\p{L}/u
const ACCENT = /[À-ÖØ-öø-ÿ]/
const WORD = /^[("“'‘]*\p{L}[\p{L}'’]*[)"”'’.,;:!?…]*$/u
const CATALOG_KEY = /^[a-zA-Z]+:[\w.]+$/
const ACCESSIBLE_ATTRIBUTES = new Set([
  'aria-label', 'aria-description', 'aria-roledescription', 'aria-valuetext', 'aria-placeholder', 'title', 'placeholder', 'alt', 'label',
])
const TEXT_PROPERTIES = new Set([
  'label', 'title', 'subtitle', 'text', 'message', 'placeholder', 'hint', 'help', 'description', 'support', 'tooltip', 'ariaLabel', 'caption', 'heading',
])
const DOM_TEXT = new Set(['textContent', 'innerText', 'title', 'placeholder', 'alt', 'ariaLabel'])
const TEXT_CONSTANT = /(^|_)(LABEL|TEXT|ERROR|TITLE|MESSAGE)S?$/
const CODE_ATTRIBUTES = new Set(['className', 'style', 'id', 'key', 'd', 'points', 'viewBox', 'transform'])
const COMPARISON = new Set(['===', '!==', '==', '!=', 'in', 'instanceof'])

// Two or more words in a row make a sentence; class names, paths and codes have hyphens, digits or slashes.
const isPhrase = (text) => text.split(/\s+/).filter((token) => WORD.test(token)).length >= 2

// Whether what the literal says is what the ancestor at `index` receives: nothing between them but a choice, a sum or a list.
function reaches(ancestors, index) {
  return ancestors.slice(0, index).every(({ node, key }) => (
    (node.type === 'ConditionalExpression' && key !== 'test')
    || node.type === 'LogicalExpression'
    || (node.type === 'BinaryExpression' && !COMPARISON.has(node.operator))
    || node.type === 'TemplateLiteral'
    || node.type === 'JSXExpressionContainer'
    || node.type === 'ParenthesizedExpression'
  ))
}

function receivesText({ node, key }, ancestors, index) {
  if (node.type === 'JSXAttribute') return ACCESSIBLE_ATTRIBUTES.has(node.name.name)
  if (node.type === 'ObjectProperty') return key === 'value' && TEXT_PROPERTIES.has(keyName(node))
  if (node.type === 'JSXElement' || node.type === 'JSXFragment') return key === 'children'
  if (node.type === 'AssignmentExpression') return key === 'right' && DOM_TEXT.has(node.left.property?.name)
  if (node.type === 'CallExpression') {
    const [attribute, value] = node.arguments
    const child = index === 0 ? null : ancestors[index - 1].node
    return node.callee.property?.name === 'setAttribute' && ACCESSIBLE_ATTRIBUTES.has(attribute?.value)
      && (child === null || child === value)
  }
  return false
}

function isCode(ancestors) {
  const [parent] = ancestors
  if (/^(ImportDeclaration|ExportNamedDeclaration|ExportAllDeclaration|ImportExpression)$/.test(parent.node.type)) return true
  if (parent.node.type === 'CallExpression' && parent.node.callee.type === 'Import') return true
  if (parent.node.type === 'ObjectProperty' && parent.key === 'key') return true
  return ancestors.some(({ node }) => (
    (node.type === 'JSXAttribute' && (CODE_ATTRIBUTES.has(node.name.name) || String(node.name.name).startsWith('data-')))
    || (node.type === 'CallExpression' && node.callee.object?.name === 'console')
  ))
}

function isInTextConstant(ancestors) {
  const index = ancestors.findIndex(({ node }) => node.type === 'VariableDeclarator')
  if (index === -1 || !TEXT_CONSTANT.test(ancestors[index].node.id.name ?? '')) return false
  // An argument ("t('…')", "pick('code')") or a comparison inside the constant is not its text.
  return ancestors.slice(0, index).every(({ node, key }) => (
    !(node.type === 'CallExpression' && key === 'arguments')
    && !(node.type === 'BinaryExpression' && COMPARISON.has(node.operator))
    && !(node.type === 'MemberExpression')
  ))
}

export function hardcodedText(source) {
  return applyRule(source, (ast, report) => {
    walk(ast, (node, ancestors) => {
      const text = textOf(node)
      if (text === null || !LETTER.test(text) || CATALOG_KEY.test(text) || isCode(ancestors)) return
      const shown = node.type === 'JSXText' || ancestors.some((ancestor, index) => (
        receivesText(ancestor, ancestors, index) && reaches(ancestors, index)
      ))
      const setsAttributeName = ancestors[0].node.arguments?.[0] === node && ancestors[0].node.callee?.property?.name === 'setAttribute'
      if (setsAttributeName) return
      if (shown || isInTextConstant(ancestors) || ACCENT.test(text) || isPhrase(text)) {
        report(node, `fixed text: "${text.slice(0, 80)}"`)
      }
    })
  })
}

// -- formats outside formatters.js -------------------------------------------------------------------------------------

const CALENDAR = new RegExp(
  '^(jan|fev|feb|mar|abr|apr|mai|may|jun|jul|ago|aug|set|sep|out|oct|nov|dez|dec'
  + '|dom|seg|ter|qua|qui|sex|s[áa]b|sun|mon|tue|wed|thu|fri|sat)[\\p{L}-]*\\.?$', 'iu')

function isCalendarTable(node) {
  return node.type === 'ArrayExpression' && node.elements.length >= 7
    && node.elements.every((item) => item?.type === 'StringLiteral' && CALENDAR.test(item.value))
}

const isDecimalComma = (node) => node.type === 'CallExpression' && node.callee.property?.name === 'replace'
  && node.arguments[0]?.value === '.' && node.arguments[1]?.value === ','

export function formattingOutside(source) {
  return applyRule(source, (ast, report) => {
    walk(ast, (node, [parent]) => {
      if (node.type === 'Identifier' && node.name === 'Intl' && parent.key !== 'property') report(node, 'Intl outside formatters.js')
      if (node.type === 'Identifier' && parent.key === 'property' && /^(toLocale\w*|localeCompare)$/.test(node.name)) {
        report(node, `${node.name} outside formatters.js`)
      }
      if (isDecimalComma(node)) report(node, 'decimal comma outside formatters.js')
      if (isCalendarTable(node)) report(node, 'table of months or weekdays outside formatters.js')
    })
  })
}

// -- texts read while a shared module loads ----------------------------------------------------------------------------

// Everything of src/i18n whose answer depends on the language.
const readsLanguage = (specifier) => /(^|\/)i18n\/(index|formatters|serverErrors|serverCatalogs)\.js$/.test(specifier)

const RUNS_ITS_CALLBACK = new Set([
  'map', 'flatMap', 'forEach', 'filter', 'reduce', 'reduceRight', 'some', 'every', 'find', 'findIndex', 'findLast',
  'findLastIndex', 'sort', 'toSorted', 'replace', 'replaceAll',
])

// An IIFE, or the callback of a method that calls it before returning. `parent` is { node, key } of the function.
function runsAtOnce(parent) {
  if (!/^(Optional)?CallExpression$/.test(parent.node.type)) return false
  if (parent.key === 'callee') return true
  const { object, property } = parent.node.callee
  return parent.key === 'arguments' && (RUNS_ITS_CALLBACK.has(property?.name) || (object?.name === 'Array' && property?.name === 'from'))
}

// The V3 may load a shared module before it falls back to the V2, which needs it in pt-BR: a text read at module scope would
// stay in the language of the V3.
export function textAtModuleScope(source) {
  return applyRule(source, (ast, report) => {
    const names = importedNames(ast, readsLanguage)
    if (names.size === 0) return
    walk(ast, (node, ancestors) => {
      const name = node.type === 'CallExpression' ? node.callee.name ?? node.callee.object?.name
        : node.type === 'JSXOpeningElement' ? node.name.name : null
      if (!names.has(name)) return
      const runsLater = ancestors.some(({ node: ancestor, key }, index) => (
        (isFunction(ancestor) && !runsAtOnce(ancestors[index + 1]))
        || (ancestor.type === 'ClassProperty' && !ancestor.static && key === 'value')
      ))
      if (!runsLater) report(node, `${name}() at module scope`)
    })
  })
}

// -- the language of the browser ---------------------------------------------------------------------------------------

export function browserLanguageRead(source) {
  return applyRule(source, (ast, report) => {
    walk(ast, (node) => {
      if (!/^(Optional)?MemberExpression$/.test(node.type) || !/^languages?$/.test(node.property.name ?? node.property.value)) return
      if ((node.object.name ?? node.object.property?.name) === 'navigator') report(node, 'reads navigator.language')
    })
  })
}

// -- the keys a file uses ----------------------------------------------------------------------------------------------

const isTemplateWithParts = (node) => node?.type === 'TemplateLiteral' && node.expressions.length > 0
const isBuilt = (node) => isTemplateWithParts(node) || (node?.type === 'BinaryExpression' && node.operator === '+')

// { keys: [{ key, line }], built: [{ line, problem }] }. Any literal shaped like `namespace:key` counts, wherever it is: a
// closed map of keys is used as `t(KEYS[reason])`. A key put together in the call cannot be checked, and is a problem.
export function catalogKeys(source, namespaces) {
  const keys = []
  const built = applyRule(source, (ast, report) => {
    const names = importedNames(ast, (specifier) => /(^|\/)i18n\/index\.js$/.test(specifier) || specifier === './index.js')
    walk(ast, (node) => {
      const text = textOf(node)
      if (text !== null && CATALOG_KEY.test(text) && namespaces.includes(text.split(':')[0])) {
        keys.push({ key: text, line: node.loc.start.line })
      }
      if (node.type === 'CallExpression' && names.get(node.callee.name) === 't' && isBuilt(node.arguments[0])) {
        report(node, 't() with a key put together in the call')
      }
    })
  })
  return { keys, built }
}
