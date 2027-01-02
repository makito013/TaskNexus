// @vitest-environment node
import { expect, it } from 'vitest'
import { literalsOf, unknownParts } from './verify-pt-br-catalog.mjs'

const literals = literalsOf([
  "const a = 'Nenhum card'",
  'const b = `Salvo em ${place} agora`',
  'const c = <p>Uma frase\n      em duas linhas</p>',
  '// Só um comentário',
].join('\n'))

it('accepts a text that existed, split by its variables and tags', () => {
  expect(unknownParts('Nenhum card', literals)).toEqual([])
  expect(unknownParts('Salvo em {{place}} agora', literals)).toEqual([])
  expect(unknownParts('<1>Uma frase em duas linhas</1> · {{count}}', literals)).toEqual([])
})

it('reports what changed', () => {
  expect(unknownParts('Salvo no {{place}} agora', literals)).toEqual(['Salvo no'])
  expect(unknownParts('Só um comentário', literals)).toEqual(['Só um comentário'])
})
