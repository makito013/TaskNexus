import { findUnmarkedTexts } from './pseudoLanguage.js'
import { render } from '@testing-library/react'
import { expect, it } from 'vitest'
import { getLanguage, installCatalog, t, Trans } from '../i18n/index.js'
import { pseudoCatalog, pseudoText } from '../i18n/pseudoCatalog.js'

installCatalog('en-XA', { board: pseudoCatalog({ open: 'Abrir <1>{{name}}</1> agora', many_one: '{{count}} card', many_other: '{{count}} cards' }) })

it('marks and lengthens a text, keeping its variables and tags', () => {
  expect(pseudoText('Salvar alterações')).toBe('⟦Salvar alterações lorem⟧')
  expect(pseudoText('<1>{{name}}</1> saiu')).toContain('<1>{{name}}</1> saiu')
  expect(t('board:many', { count: 1 })).toMatch(/^⟦1 card /)
})

it('is active as soon as it is imported', () => {
  expect(getLanguage()).toBe('en-XA')
  expect(t('common:missingText')).toMatch(/^⟦Texto indisponível .+⟧$/)
})

it('accepts marked texts, also with an element in the middle, and the data of the fixture', () => {
  const { container } = render(
    <div title={t('common:missingText')}>
      <p><Trans i18nKey="board:open" values={{ name: 'Login' }} components={{ 1: <strong /> }} /></p>
      <p>{t('common:missingText')} · 12</p>
      <p>Fix login</p>
    </div>,
  )
  expect(findUnmarkedTexts(container, { allow: ['Fix login'] })).toEqual([])
})

it('reports a text or an accessible attribute left out, and a cut mark', () => {
  const { container } = render(<div><p>{t('common:missingText')} Copiado</p><button aria-label="Fechar" /><p>{'⟦cut'}</p></div>)
  expect(findUnmarkedTexts(container)).toEqual([
    'text: Copiado', 'text: a marked text was cut, what follows it was not checked', 'aria-label: Fechar',
  ])
})
