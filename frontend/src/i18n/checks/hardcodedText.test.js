import { describe, expect, it } from 'vitest'
import { MIGRATED_PATHS } from './migratedPaths.js'
import { hardcodedText } from './rules.js'
import { isUnder, problemsIn, productionSources } from './sources.js'

it('the migrated areas have no fixed text', () => {
  const sources = productionSources().filter(({ file }) => isUnder(file, MIGRATED_PATHS))
  expect(problemsIn(sources, hardcodedText)).toEqual([])
})

it('every migrated path exists', () => {
  const files = productionSources().map(({ file }) => file)
  expect(MIGRATED_PATHS.filter((path) => !files.some((file) => isUnder(file, [path])))).toEqual([])
})

describe('the rule', () => {
  it.each([
    ['text between tags', '<p>Copiado</p>'],
    ['text between tags, in an expression', "<p>{done ? 'Rodando' : null}</p>"],
    ['accessible attribute', '<button aria-label="Fechar" />'],
    ['accessible attribute, in a choice', "<button title={open ? t('shell:close') : 'Abrir'} />"],
    ['property of a list', "const TABS = [{ id: 'a', label: 'Recentes' }]"],
    ['template in a property', 'push({ text: `Salvo ${name}` })'],
    ['setAttribute', "node.setAttribute('aria-label', 'Copiar')"],
    ['textContent', "node.textContent = 'Copiado'"],
    ['constant', "const COPY_LABEL = 'Copiar'"],
    ['map of texts', "const STATE_TEXTS = { running: 'Rodando' }"],
    ['function in a map of errors', 'const ERRORS = { full: (n) => `Limite ${n}` }'],
    ['accent anywhere', "const x = pick('Não')"],
    ['sentence anywhere', "throw new Error('Falha ao salvar')"],
    ['line after an ignored one', "const x = 'Não' // i18n-ignore: compared with the CLI\nconst y = 'Também'"],
    ['ignore without a reason', "// i18n-ignore\nconst x = 1"],
  ])('flags: %s', (_, source) => expect(hardcodedText(source)).toHaveLength(1))

  it.each([
    ['keys', "const ERROR_TEXTS = { full: 'board:full' }; const x = <p title={t('board:x')}>{t('board:y', { name })}</p>"],
    ['class names and styles', '<p className="v3-card is-open card open" style={{ border: "1px solid red" }} />'],
    ['codes', "const STATES = ['running', 'needs_you']; if (state === 'running') go('left')"],
    ['codes compared in a shown choice', "<p title={kind === 'chat' ? t('chat:a') : undefined} />"],
    ['names of the keys of a map', "const STATE_LABELS = { 'em curso': t('board:x') }"],
    ['logs', "console.warn('could not read the file', error)"],
    ['imports', "import x from './não.js'"],
    ['symbols and numbers', '<p>{count} · 12/30 —</p>'],
    ['selectors', "document.querySelector('.v3-shell__screen h1')"],
    ['ignored on the line', "const x = 'Não' // i18n-ignore: compared with the CLI"],
    ['ignored above', "// i18n-ignore: name of the product\nconst x = <p>TaskNexus</p>"],
    ['ignored between tags', '<p>\n  {/* i18n-ignore: name of the product */}\n  <b>TaskNexus</b>\n</p>'],
    ['attribute names', "node.setAttribute('aria-label', t('chat:copy'))"],
  ])('accepts: %s', (_, source) => expect(hardcodedText(source)).toEqual([]))
})
