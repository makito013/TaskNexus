import { expect, it } from 'vitest'
import { MIGRATED_PATHS } from './migratedPaths.js'
import { formattingOutside } from './rules.js'
import { isUnder, problemsIn, productionSources } from './sources.js'

it('the migrated areas format only through formatters.js', () => {
  const sources = productionSources().filter(({ file }) => isUnder(file, MIGRATED_PATHS))
  expect(problemsIn(sources, formattingOutside)).toEqual([])
})

it.each([
  'new Intl.DateTimeFormat("pt-BR")',
  'date.toLocaleDateString()',
  'name?.toLocaleLowerCase("pt-BR")',
  'a.localeCompare(b)',
  'n.toFixed(1).replace(".", ",")',
  "const M = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez']",
  "const W = ['segunda-feira', 'terça-feira', 'quarta-feira', 'quinta-feira', 'sexta-feira', 'sábado', 'domingo']",
])('flags %s', (source) => expect(formattingOutside(source)).toHaveLength(1))

it.each([
  'number(12)',
  'text.replace(".", "")',
  "const list = ['mar', 'set', 'x', 'y', 'z', 'w', 'k']",
  '// i18n-ignore: computes the offset, nothing is shown\nnew Intl.DateTimeFormat("en-GB")',
])('accepts %s', (source) => expect(formattingOutside(source)).toEqual([]))
