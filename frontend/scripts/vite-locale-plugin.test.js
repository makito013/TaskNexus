// @vitest-environment node
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildCatalog, fillGaps, localePlugin } from './vite-locale-plugin.mjs'

describe('fillGaps', () => {
  it('fills missing keys and groups and keeps what is translated', () => {
    expect(fillGaps({ a: 'A', group: { x: 'X' } }, { a: 'base', b: 'B', group: { x: 'base', y: 'Y' }, other: { z: 'Z' } }))
      .toEqual({ a: 'A', b: 'B', group: { x: 'X', y: 'Y' }, other: { z: 'Z' } })
  })

  it('never mixes the plural forms of two languages', () => {
    const base = { item_zero: '0 itens', item_one: '1 item', item_other: '{{count}} itens' }
    expect(fillGaps({ item_other: '{{count}} 项' }, base)).toEqual({ item_other: '{{count}} 项' })
    expect(fillGaps({}, base)).toEqual(base)
  })

  it('keeps a translated text whose name only looks like a plural form', () => {
    expect(fillGaps({ too_many: 'Demasiados' }, { too_many: 'Too many' })).toEqual({ too_many: 'Demasiados' })
  })
})

describe('buildCatalog and the plugin', () => {
  let dir
  const write = (language, namespace, texts) => {
    mkdirSync(path.join(dir, language), { recursive: true })
    writeFileSync(path.join(dir, language, `${namespace}.json`), JSON.stringify(texts))
  }

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'locales-'))
    write('pt-BR', 'common', { a: 'a pt', b: 'b pt', c: 'c pt' })
    write('pt-BR', 'board', { title: 'Quadro' })
    write('en', 'common', { a: 'a en', b: 'b en' })
    write('es', 'common', { a: 'a es' })
    write('pt-PT', 'common', { a: 'a eu' })
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('takes each gap from the nearest fallback', () => {
    expect(buildCatalog('es', dir)).toEqual({ common: { a: 'a es', b: 'b en', c: 'c pt' }, board: { title: 'Quadro' } })
    expect(buildCatalog('pt-PT', dir).common).toEqual({ a: 'a eu', b: 'b pt', c: 'c pt' })
    expect(buildCatalog('fr', dir).common).toEqual({ a: 'a en', b: 'b en', c: 'c pt' })
  })

  it('serves a language as a module and watches its files', () => {
    const plugin = localePlugin({ localesDir: dir })
    const id = plugin.resolveId('virtual:i18n-catalog/es')
    const addWatchFile = vi.fn()
    const code = plugin.load.call({ addWatchFile }, id)
    expect(JSON.parse(code.replace('export default ', ''))).toEqual(buildCatalog('es', dir))
    expect(addWatchFile).toHaveBeenCalledWith(path.join(dir, 'pt-BR', 'board.json'))
    expect(plugin.resolveId('./languages.js')).toBeNull()
    expect(plugin.load('/src/main.jsx')).toBeNull()
    expect(() => plugin.load(plugin.resolveId('virtual:i18n-catalog/xx'))).toThrow('unknown language')
  })
})
