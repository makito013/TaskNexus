import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react'

vi.mock('../../../../services/automationsApi.js', () => ({
  automationsApi: { fetchCardOptions: vi.fn() },
}))
const { automationsApi } = await import('../../../../services/automationsApi.js')
const { default: CardSearchSelect } = await import('./CardSearchSelect.jsx')

const CARDS = [
  { id: 132, title: 'Fix login', column: 'Todo' },
  { id: 7, title: 'Write docs', column: 'Doing' },
]

beforeEach(() => {
  vi.useFakeTimers()
  automationsApi.fetchCardOptions.mockReset()
  automationsApi.fetchCardOptions.mockResolvedValue(CARDS)
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

async function open() {
  const onChange = vi.fn()
  render(<CardSearchSelect value={null} onChange={onChange} />)
  fireEvent.focus(screen.getByRole('combobox'))
  await act(async () => { await vi.advanceTimersByTimeAsync(0) })
  return onChange
}

describe('CardSearchSelect', () => {
  it('never asks without a limit and opens with the 10 most recent', async () => {
    await open()
    expect(automationsApi.fetchCardOptions).toHaveBeenCalledTimes(1)
    expect(automationsApi.fetchCardOptions.mock.calls[0][0]).toEqual({ q: '', limit: 10 })
    expect(screen.getAllByRole('option')).toHaveLength(2)
  })

  it('waits for a pause in the typing and asks for at most 20', async () => {
    await open()
    const input = screen.getByRole('combobox')
    fireEvent.change(input, { target: { value: '#13' } })
    fireEvent.change(input, { target: { value: '#132' } })
    await act(async () => { await vi.advanceTimersByTimeAsync(200) })
    expect(automationsApi.fetchCardOptions).toHaveBeenCalledTimes(1)
    await act(async () => { await vi.advanceTimersByTimeAsync(100) })
    expect(automationsApi.fetchCardOptions).toHaveBeenCalledTimes(2)
    expect(automationsApi.fetchCardOptions.mock.calls[1][0]).toEqual({ q: '#132', limit: 20 })
  })

  it('moves with the arrows and picks with Enter', async () => {
    const onChange = await open()
    const input = screen.getByRole('combobox')
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onChange).toHaveBeenCalledWith({ id: 7, title: 'Write docs', column: 'Doing' })
  })

  it('does not pick with the Enter of an input method', async () => {
    const onChange = await open()
    fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Enter', isComposing: true })
    fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Enter', keyCode: 229 })
    expect(onChange).not.toHaveBeenCalled()
  })

  it('closes with Esc without picking', async () => {
    const onChange = await open()
    fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Escape' })
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(onChange).not.toHaveBeenCalled()
  })

  it('says so when nothing matches', async () => {
    automationsApi.fetchCardOptions.mockResolvedValue([])
    await open()
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'zzz' } })
    await act(async () => { await vi.advanceTimersByTimeAsync(300) })
    expect(screen.getByText(/Nenhum card encontrado para “zzz”/)).toBeTruthy()
  })

  it('offers a retry when the search fails', async () => {
    automationsApi.fetchCardOptions.mockRejectedValueOnce(new Error('down'))
    await open()
    expect(screen.getByRole('alert').textContent).toMatch(/Não consegui buscar os cards/)
    fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(screen.getAllByRole('option')).toHaveLength(2)
  })

  it('shows the picked card with a way to change it', () => {
    const onChange = vi.fn()
    render(<CardSearchSelect value={{ id: 132, title: 'Fix login', column: 'Todo' }} onChange={onChange} />)
    expect(screen.getByText('#132')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Trocar' }))
    expect(onChange).toHaveBeenCalledWith(null)
  })

  describe('picking while a search is pending', () => {
    const RECENT = [{ id: 900, title: 'Recent A', column: 'Todo' }, { id: 901, title: 'Recent B', column: 'Todo' }]
    const MATCH = [{ id: 132, title: 'Fix login', column: 'Todo' }]

    beforeEach(() => {
      automationsApi.fetchCardOptions.mockImplementation(({ q }) => Promise.resolve(q === '' ? RECENT : MATCH))
    })

    it('does not pick the previous list on Enter inside the debounce', async () => {
      const onChange = await open()
      const input = screen.getByRole('combobox')
      fireEvent.change(input, { target: { value: '#132' } })
      fireEvent.keyDown(input, { key: 'Enter' })
      expect(onChange).not.toHaveBeenCalled()
      expect(screen.queryAllByRole('option')).toHaveLength(0)
    })

    it('does not pick the previous list on Enter while the answer is out', async () => {
      const onChange = await open()
      const input = screen.getByRole('combobox')
      let release
      automationsApi.fetchCardOptions.mockImplementationOnce(() => new Promise((resolve) => { release = () => resolve(MATCH) }))
      fireEvent.change(input, { target: { value: '#132' } })
      await act(async () => { await vi.advanceTimersByTimeAsync(300) })
      fireEvent.keyDown(input, { key: 'Enter' })
      expect(onChange).not.toHaveBeenCalled()
      expect(screen.getByText('Buscando cards…')).toBeTruthy()
      await act(async () => { release() })
      expect(screen.getAllByRole('option')).toHaveLength(1)
    })

    it('picks the match of the current text once the answer arrives', async () => {
      const onChange = await open()
      const input = screen.getByRole('combobox')
      fireEvent.change(input, { target: { value: '#132' } })
      await act(async () => { await vi.advanceTimersByTimeAsync(300) })
      fireEvent.keyDown(input, { key: 'Enter' })
      expect(onChange).toHaveBeenCalledWith({ id: 132, title: 'Fix login', column: 'Todo' })
    })
  })
})
