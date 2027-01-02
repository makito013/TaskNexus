import { expect, it } from 'vitest'
import context from '../locales/context.json'
import { BASE_LANGUAGE, REQUIRED_LANGUAGES } from '../languages.js'
import { catalogProblems, codeKeys, requiredForms } from './catalogRules.js'

// The files as they are, before the build fills any gap.
const files = import.meta.glob('../locales/*/*.json', { eager: true, import: 'default' })
const catalogs = {}
for (const [path, texts] of Object.entries(files)) {
  const [, language, namespace] = /locales\/([^/]+)\/(.+)\.json$/.exec(path)
  catalogs[language] = { ...catalogs[language], [namespace]: texts }
}

it.each(REQUIRED_LANGUAGES)('the catalog of %s is complete', (language) => {
  expect(catalogProblems(language, catalogs[language], catalogs[BASE_LANGUAGE])).toEqual([])
})

it('the notes for the translators are about keys that exist', () => {
  const keys = codeKeys(catalogs[BASE_LANGUAGE])
  expect(Object.keys(context).filter((key) => !keys.has(key))).toEqual([])
})

it('knows the forms each language needs', () => {
  expect(requiredForms('pt-BR').sort()).toEqual(['one', 'other', 'zero'])
  expect(requiredForms('en').sort()).toEqual(['one', 'other'])
  expect(requiredForms('es').sort()).toEqual(['one', 'other'])
  expect(requiredForms('zh-CN')).toEqual(['other'])
})

it('would flag each kind of gap', () => {
  const base = { board: { a: 'Olá, {{name}}', b: 'B', c_zero: '0', c_one: '1', c_other: '{{count}}', group: { d: '<1>x</1>' }, e: 'E' } }
  expect(catalogProblems('pt-BR', base, base)).toEqual([])
  expect(catalogProblems('zh-CN', { board: { a: '{{name}}', b: 'B', c_other: '{{count}}', group: { d: '<1>x</1>' }, e: 'E' } }, base)).toEqual([])
  const broken = { board: { a: 'Hi, {{nome}}', b: ' ', c_other: '{{count}}', group: { d: 'x' }, extra: 'X' } }
  expect(catalogProblems('en', broken, base)).toEqual([
    'en board:a has other variables',
    'en board:b is empty',
    'en board:c has no "one" form',
    'en board:group.d has other tags',
    'en board:extra does not exist in pt-BR',
    'en board:e is missing',
  ])
  expect(catalogProblems('en', { board: { too_many: 'Too many' } }, { board: { too_many: 'Demais' } })).toEqual([])
  expect(catalogProblems('pt-BR', { board: { c_one: '1', c_other: '2' } }, { board: { c_one: '1', c_other: '2' } })).toEqual([
    'pt-BR board:c has no "zero" form',
  ])
})
