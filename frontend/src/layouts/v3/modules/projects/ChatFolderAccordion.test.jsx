import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, within, act } from '@testing-library/react'
import ChatFolderAccordion from './ChatFolderAccordion.jsx'

const section = (id, extra = {}) => ({
  id, title: id, projectLabel: null, rows: [{ key: `${id}::1` }, { key: `${id}::2` }], waitingCount: 0, newChat: null, ...extra,
})
const renderRow = (row) => <li key={row.key}><a href={`/c/${row.key}`}>{row.key}</a></li>

function setup(props = {}) {
  const onCollapsedChange = vi.fn()
  const announce = vi.fn()
  const utils = render(
    <ChatFolderAccordion
      idPrefix="t"
      sections={[section('alfa'), section('beta')]}
      collapsed={[]}
      onCollapsedChange={onCollapsedChange}
      renderRow={renderRow}
      announce={announce}
      {...props}
    />,
  )
  return { onCollapsedChange, announce, ...utils }
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('ChatFolderAccordion', () => {
  it('a folder header is a button with aria-expanded and aria-controls pointing at its list', () => {
    setup()
    const button = screen.getByRole('button', { name: /^alfa/ })
    expect(button.getAttribute('aria-expanded')).toBe('true')
    const list = document.getElementById(button.getAttribute('aria-controls'))
    expect(list.tagName).toBe('UL')
    expect(within(list).getAllByRole('link')).toHaveLength(2)
  })

  it('a folded folder has no list in the DOM and says so with aria-expanded=false', () => {
    setup({ collapsed: ['alfa'] })
    const button = screen.getByRole('button', { name: /^alfa/ })
    expect(button.getAttribute('aria-expanded')).toBe('false')
    expect(button.hasAttribute('aria-controls')).toBe(false)
  })

  it('clicking the header writes the new folded list through onCollapsedChange', () => {
    const { onCollapsedChange } = setup({ collapsed: ['beta'] })
    fireEvent.click(screen.getByRole('button', { name: /^alfa/ }))
    expect(onCollapsedChange).toHaveBeenCalledWith(['beta', 'alfa'])
  })

  it('the "+" is a sibling of the heading, never inside the toggle button', () => {
    const onClick = vi.fn()
    setup({ sections: [section('alfa', { newChat: { name: 'alfa', onClick } }), section('beta')] })
    const plus = screen.getByRole('button', { name: 'Novo chat em alfa' })
    expect(plus.closest('h2')).toBeNull()
    expect(screen.getByRole('button', { name: /^alfa/ }).contains(plus)).toBe(false)
    fireEvent.click(plus)
    expect(onClick).toHaveBeenCalledTimes(1)
  })

  it('the name of the header carries folder, project, count and waiting, separated by commas', () => {
    setup({ sections: [section('alfa', { projectLabel: 'Pessoal', waitingCount: 1 }), section('beta')] })
    const name = screen.getByRole('button', { name: /^alfa/ }).textContent
    expect(name).toMatch(/alfa.*Pessoal.*2 chats.*1 esperando você/)
    expect(screen.getByRole('button', { name: /^alfa,\s?Pessoal,\s?2 chats,\s?1 esperando você$/ })).toBeTruthy()
  })

  it('up to six folders are regions; beyond that they are plain groups', () => {
    const { unmount } = setup({ sections: ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => section(id)) })
    expect(screen.getAllByRole('region')).toHaveLength(6)
    unmount()
    setup({ sections: ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((id) => section(id)) })
    expect(screen.queryAllByRole('region')).toHaveLength(0)
    expect(screen.getAllByRole('group')).toHaveLength(7)
  })

  it('a single folder (foldable=false) is a plain h2 with no button and no toggle-all', () => {
    setup({ sections: [section('alfa')], foldable: false, toggleAll: true })
    expect(screen.getByRole('heading', { level: 2, name: /^alfa/ })).toBeTruthy()
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('a forced-open folder stays open, has no button and its fold is never written', () => {
    const { onCollapsedChange } = setup({ collapsed: ['alfa'], forcedOpen: new Set(['alfa']) })
    expect(screen.getByRole('heading', { level: 2, name: /^alfa/ })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^alfa/ })).toBeNull()
    expect(screen.getByRole('heading', { level: 2, name: /^alfa/ }).closest('section').querySelectorAll('li')).toHaveLength(2)
    expect(onCollapsedChange).not.toHaveBeenCalled()
  })

  describe('toggle all', () => {
    it('hides every folder, speaks it, and the label turns into "Mostrar todos"', () => {
      vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => { callback(0); return 1 })
      const { onCollapsedChange, announce, rerender } = setup({ toggleAll: true })
      fireEvent.click(screen.getByRole('button', { name: 'Esconder todos' }))
      expect(onCollapsedChange).toHaveBeenCalledWith(['alfa', 'beta'])
      expect(announce).toHaveBeenLastCalledWith('Todas as pastas escondidas.')
      rerender(
        <ChatFolderAccordion
          idPrefix="t" sections={[section('alfa'), section('beta')]} collapsed={['alfa', 'beta']}
          onCollapsedChange={onCollapsedChange} renderRow={renderRow} announce={announce} toggleAll
        />,
      )
      fireEvent.click(screen.getByRole('button', { name: 'Mostrar todos' }))
      expect(onCollapsedChange).toHaveBeenLastCalledWith([])
      expect(announce).toHaveBeenLastCalledWith('Todas as pastas abertas.')
    })

    it('while a search is on it stays, is aria-disabled, says why and writes nothing', () => {
      const { onCollapsedChange } = setup({ toggleAll: true, searching: true })
      const button = screen.getByRole('button', { name: 'Esconder todos' })
      expect(button.getAttribute('aria-disabled')).toBe('true')
      expect(button.getAttribute('aria-describedby')).toBeTruthy()
      expect(document.getElementById(button.getAttribute('aria-describedby')).textContent)
        .toBe('Limpe a busca para esconder ou mostrar as pastas.')
      fireEvent.click(button)
      expect(onCollapsedChange).not.toHaveBeenCalled()
    })

    it('is left out when there is a single foldable folder', () => {
      setup({ sections: [section('alfa')], toggleAll: true })
      expect(screen.queryByRole('button', { name: /todos/ })).toBeNull()
    })

    it('cancels a pending announcement on unmount (no write after the screen is gone)', () => {
      const cancel = vi.spyOn(window, 'cancelAnimationFrame')
      vi.spyOn(window, 'requestAnimationFrame').mockImplementation(() => 7)
      const { unmount } = setup({ toggleAll: true })
      act(() => { fireEvent.click(screen.getByRole('button', { name: 'Esconder todos' })) })
      unmount()
      expect(cancel).toHaveBeenCalledWith(7)
    })
  })
})

describe('a long folder name', () => {
  it('keeps the caret as the first child of the header and every text part together beside it', () => {
    setup({ sections: [section('uma-pasta-com-um-nome-muito-longo-que-quebra-de-linha', { projectLabel: 'Pessoal', waitingCount: 1 })], foldable: true })
    const header = screen.getByRole('button', { expanded: true })
    const [caret, text, ...rest] = header.children
    expect(rest).toHaveLength(0)
    expect(caret.className).toBe('v3-folders__caret')
    expect(text.className).toBe('v3-folders__head-text')
    for (const part of ['v3-folders__name', 'v3-folders__project', 'v3-folders__count', 'v3-folders__waiting']) {
      expect(text.querySelector(`.${part}`)).not.toBeNull()
    }
    // The accessible name is the same as before the grouping.
    expect(header.textContent).toBe('▾uma-pasta-com-um-nome-muito-longo-que-quebra-de-linha, · Pessoal, 2 chats, 1 esperando você')
  })
})
