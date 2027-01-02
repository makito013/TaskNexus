import { expect, it } from 'vitest'
import { textAtModuleScope } from './rules.js'
import { isUnder, problemsIn, productionSources } from './sources.js'

const SHARED_WITH_V2 = ['utils', 'hooks', 'services', 'terminal']

it('the modules shared with the V2 read no text while they load', () => {
  const sources = productionSources().filter(({ file }) => isUnder(file, SHARED_WITH_V2))
  expect(sources.length).toBeGreaterThan(0)
  expect(problemsIn(sources, textAtModuleScope)).toEqual([])
})

const withImports = (code) => `import { t } from '../i18n/index.js'\nimport { number as count } from '../i18n/formatters.js'\n${code}`

it.each([
  "export const LABEL = t('common:a')",
  "export const LABELS = { a: t('common:a') }",
  'const TEN = count(10)',
  "class Row { static label = t('common:a') }",
  "export const O = ['a'].map((k) => ({ label: t(k) }))",
  "export const O = Object.fromEntries(X.map(([k, v]) => [k, t(v)]))",
  "export const O = X?.map(function (k) { return t(k) })",
  "export const O = Array.from(X, (k) => t(k))",
  "export const O = (() => t('common:a'))()",
  "export const O = X.map((group) => group.map((k) => t(k)))",
])('flags %s', (code) => expect(textAtModuleScope(withImports(code))).toHaveLength(1))

it.each([
  "export const label = () => t('common:a')",
  "export const LABELS = { get a() { return t('common:a') } }",
  "export function label() { return t('common:a') }",
  "class Row { label = t('common:a') }",
  "export const label = (X) => X.map((k) => t(k))",
  "export const O = X.map((k) => ({ label: () => t(k) }))",
  "setTimeout(() => t('common:a'), 10)",
  "window.addEventListener('focus', () => t('common:a'))",
  "export const Row = memo(() => t('common:a'))",
])('accepts %s', (code) => expect(textAtModuleScope(withImports(code))).toEqual([]))

it('accepts a t that is not ours', () => {
  expect(textAtModuleScope("import { t } from './tokens.js'\nexport const SIZE = t('a')")).toEqual([])
})
