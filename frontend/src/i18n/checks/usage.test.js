import { describe, expect, it } from 'vitest'
import { baseCatalog } from '../catalogs.js'
import { codeKeys } from './catalogRules.js'
import { catalogKeys } from './rules.js'
import { productionSources } from './sources.js'

const NAMESPACES = Object.keys(baseCatalog)
// Their keys are codes and names sent by the server, looked up and not written in the code (covered by serverCodes.test.js
// once the server sends them).
const LOOKED_UP = ['serverErrors', 'serverCatalogs']
// Builds `serverErrors:codes.<code>` after finding the code in the catalog.
const BUILDS_KEYS = ['i18n/serverErrors.js']

const existing = codeKeys(baseCatalog)

describe('the keys of the catalogs', () => {
  const used = new Map()
  const built = []
  for (const { file, source } of productionSources()) {
    if (!source.includes(':')) continue
    if (!NAMESPACES.some((namespace) => source.includes(`${namespace}:`)) && !source.includes('i18n/index.js')) continue
    const found = catalogKeys(source, NAMESPACES)
    for (const { key, line } of found.keys) used.set(key, `${file}:${line}`)
    if (!BUILDS_KEYS.includes(file)) built.push(...found.built.map(({ line, problem }) => `${file}:${line} ${problem}`))
  }

  it('every key in the code exists', () => {
    expect([...used].filter(([key]) => !existing.has(key)).map(([key, where]) => `${where} ${key}`)).toEqual([])
  })

  it('no key is put together in the call', () => expect(built).toEqual([]))

  it('every key is used', () => {
    expect([...existing].filter((key) => !LOOKED_UP.includes(key.split(':')[0]) && !used.has(key))).toEqual([])
  })
})

it('finds the keys of a file, and the ones it cannot check', () => {
  const source = [
    "import { t as say, Trans } from '../i18n/index.js'",
    "const KEYS = { a: 'board:a', b: 'board:group.b' }",
    "const x = say(KEYS[reason]) + say(`board:c`)",
    "const y = <Trans i18nKey=\"board:d\" />",
    "const z = say(`board:${name}`) + say('board:' + name)",
    "const other = ['https://x.y', 'nope:key', 'board: text']",
  ].join('\n')
  const { keys, built } = catalogKeys(source, ['board'])
  expect(keys.map(({ key }) => key)).toEqual(['board:a', 'board:group.b', 'board:c', 'board:d'])
  expect(built.map(({ line }) => line)).toEqual([5, 5])
})
