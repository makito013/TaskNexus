import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import TimezoneBlock, { TZDATA_MISSING_TEXT, TimezoneBanner, timezoneProblemText } from './TimezoneBlock.jsx'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const OK = { name: 'America/Sao_Paulo', source: 'detected', status: 'ok', offset_mismatch: false }
const info = (timezone, extra = {}) => ({
  status: 'ready', info: { timezone }, saving: false, refetch: vi.fn(), save: vi.fn().mockResolvedValue({ name: 'Europe/Lisbon', status: 'ok' }), ...extra,
})

describe('timezoneProblemText', () => {
  it('is null for a good zone and for no zone yet', () => {
    expect(timezoneProblemText(OK)).toBeNull()
    expect(timezoneProblemText(null)).toBeNull()
  })

  it('says tzdata is missing and that only the interval kind still works', () => {
    expect(timezoneProblemText({ status: 'tzdata_missing' })).toBe(TZDATA_MISSING_TEXT)
    expect(TZDATA_MISSING_TEXT).toMatch(/A cada N minutos/)
  })

  it('names an unknown zone, and says "não consegui descobrir" for an undetected one', () => {
    expect(timezoneProblemText({ status: 'unknown_zone', name: 'Foo/Bar' })).toContain('“Foo/Bar”')
    expect(timezoneProblemText({ status: 'undetected' })).toMatch(/Não consegui descobrir o fuso/)
  })
})

describe('TimezoneBlock', () => {
  it('reads "Lendo o fuso" while there is no answer and offers a retry when the read failed', () => {
    render(<TimezoneBlock scheduleInfo={{ status: 'loading', info: null }} />)
    expect(screen.getByText('Lendo o fuso do servidor…')).toBeTruthy()
    cleanup()
    const refetch = vi.fn()
    render(<TimezoneBlock scheduleInfo={{ status: 'failed', info: null, refetch }} />)
    fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))
    expect(refetch).toHaveBeenCalled()
  })

  it('shows the name and where it came from', () => {
    render(<TimezoneBlock scheduleInfo={info(OK)} />)
    expect(screen.getByText(/Fuso do servidor:/).textContent).toBe('Fuso do servidor: America/Sao_Paulo (detectado)')
    cleanup()
    render(<TimezoneBlock scheduleInfo={info({ ...OK, source: 'configured' })} />)
    expect(screen.getByText(/Fuso do servidor:/).textContent).toContain('(escolhido por você)')
  })

  it('warns, as a note, when the offset disagrees with the computer', () => {
    render(<TimezoneBlock scheduleInfo={info({ ...OK, offset_mismatch: true })} />)
    expect(screen.getByRole('note').textContent).toMatch(/deslocamento deste fuso não bate/)
  })

  it('says "indisponível" for tzdata_missing and names an unknown zone', () => {
    render(<TimezoneBlock scheduleInfo={info({ status: 'tzdata_missing' })} />)
    expect(screen.getByText(/Fuso do servidor:/).textContent).toBe('Fuso do servidor: indisponível')
    cleanup()
    render(<TimezoneBlock scheduleInfo={info({ status: 'unknown_zone', name: 'Foo/Bar' })} />)
    expect(screen.getByText(/Fuso do servidor:/).textContent).toBe('Fuso do servidor: “Foo/Bar” não reconhecido')
  })

  it('opens the panel with the button expanded and the first field focused; Esc closes it and gives the focus back', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    render(<TimezoneBlock scheduleInfo={info(OK)} />)
    const button = screen.getByRole('button', { name: 'Corrigir fuso' })
    expect(button.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(button)
    expect(button.getAttribute('aria-expanded')).toBe('true')
    const panel = screen.getByRole('group', { name: 'Corrigir o fuso do servidor' })
    expect(panel.contains(document.activeElement)).toBe(true)
    fireEvent.keyDown(panel, { key: 'Escape' })
    expect(screen.queryByRole('group', { name: 'Corrigir o fuso do servidor' })).toBeNull()
    act(() => { vi.advanceTimersByTime(10) })
    expect(document.activeElement).toBe(button)
  })

  it('saves the automatic mode as a null name', async () => {
    const scheduleInfo = info(OK)
    render(<TimezoneBlock scheduleInfo={scheduleInfo} />)
    fireEvent.click(screen.getByRole('button', { name: 'Corrigir fuso' }))
    fireEvent.click(screen.getByRole('button', { name: 'Salvar fuso' }))
    await waitFor(() => expect(scheduleInfo.save).toHaveBeenCalledWith(null))
  })

  it('refuses an empty name before asking the server, then saves the trimmed name and toasts', async () => {
    const toast = { push: vi.fn() }
    const scheduleInfo = info(OK)
    render(<TimezoneBlock scheduleInfo={scheduleInfo} toast={toast} />)
    fireEvent.click(screen.getByRole('button', { name: 'Corrigir fuso' }))
    fireEvent.click(screen.getByRole('radio', { name: 'Escolher um fuso' }))
    fireEvent.click(screen.getByRole('button', { name: 'Salvar fuso' }))
    expect(screen.getByRole('alert').textContent).toMatch(/Escreva o nome do fuso/)
    expect(scheduleInfo.save).not.toHaveBeenCalled()
    fireEvent.change(screen.getByLabelText('Nome do fuso'), { target: { value: '  Europe/Lisbon ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar fuso' }))
    await waitFor(() => expect(scheduleInfo.save).toHaveBeenCalledWith('Europe/Lisbon'))
    await waitFor(() => expect(toast.push).toHaveBeenCalledWith(expect.objectContaining({ text: 'Fuso do servidor: Europe/Lisbon. Os horários foram recalculados.' })))
    expect(screen.queryByRole('group', { name: 'Corrigir o fuso do servidor' })).toBeNull()
  })

  it('keeps the panel open and says why when the server refuses the name (422 timezone_invalid)', async () => {
    const scheduleInfo = info(OK, { save: vi.fn().mockRejectedValue({ status: 422, code: 'timezone_invalid', field: 'timezone' }) })
    render(<TimezoneBlock scheduleInfo={scheduleInfo} />)
    fireEvent.click(screen.getByRole('button', { name: 'Corrigir fuso' }))
    fireEvent.click(screen.getByRole('radio', { name: 'Escolher um fuso' }))
    fireEvent.change(screen.getByLabelText('Nome do fuso'), { target: { value: 'Mars/Olympus' } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar fuso' }))
    await screen.findByRole('alert')
    expect(screen.getByRole('group', { name: 'Corrigir o fuso do servidor' })).toBeTruthy()
    expect(screen.getByLabelText('Nome do fuso').value).toBe('Mars/Olympus')
  })

  it('says it could not save on a network failure', async () => {
    const scheduleInfo = info(OK, { save: vi.fn().mockRejectedValue(new Error('network')) })
    render(<TimezoneBlock scheduleInfo={scheduleInfo} />)
    fireEvent.click(screen.getByRole('button', { name: 'Corrigir fuso' }))
    fireEvent.click(screen.getByRole('button', { name: 'Salvar fuso' }))
    expect((await screen.findByRole('alert')).textContent).toBe('Não consegui salvar o fuso. Tente de novo.')
  })

  it('offers "Voltar ao automático" only for a configured zone', async () => {
    const scheduleInfo = info({ ...OK, source: 'configured' })
    render(<TimezoneBlock scheduleInfo={scheduleInfo} />)
    fireEvent.click(screen.getByRole('button', { name: 'Corrigir fuso' }))
    expect(screen.getByLabelText('Nome do fuso').value).toBe('America/Sao_Paulo')
    fireEvent.click(screen.getByRole('button', { name: 'Voltar ao automático' }))
    await waitFor(() => expect(scheduleInfo.save).toHaveBeenCalledWith(null))
    cleanup()
    render(<TimezoneBlock scheduleInfo={info(OK)} />)
    fireEvent.click(screen.getByRole('button', { name: 'Corrigir fuso' }))
    expect(screen.queryByRole('button', { name: 'Voltar ao automático' })).toBeNull()
  })

  it('disables the save button while saving', () => {
    render(<TimezoneBlock scheduleInfo={info(OK, { saving: true })} />)
    fireEvent.click(screen.getByRole('button', { name: 'Corrigir fuso' }))
    const save = screen.getByRole('button', { name: 'Salvando…' })
    expect(save.disabled).toBe(true)
    expect(save.getAttribute('aria-busy')).toBe('true')
  })
})

describe('TimezoneBanner', () => {
  it('renders nothing for a good zone, or when no time automation is relevant', () => {
    const { container } = render(<TimezoneBanner scheduleInfo={info(OK)} />)
    expect(container.innerHTML).toBe('')
    cleanup()
    const other = render(<TimezoneBanner scheduleInfo={info({ status: 'tzdata_missing' })} relevant={false} />)
    expect(other.container.innerHTML).toBe('')
  })

  it('tzdata_missing: says it as a note and offers no "Corrigir fuso" (the fix is installing a package)', () => {
    render(<TimezoneBanner scheduleInfo={info({ status: 'tzdata_missing' })} />)
    expect(screen.getByRole('note').textContent).toContain(TZDATA_MISSING_TEXT)
    expect(screen.queryByRole('button', { name: 'Corrigir fuso' })).toBeNull()
  })

  it('tzdata_missing in the panel shows the text and only "Fechar", with no save', () => {
    render(<TimezoneBlock scheduleInfo={info({ status: 'tzdata_missing' })} />)
    fireEvent.click(screen.getByRole('button', { name: 'Corrigir fuso' }))
    expect(screen.queryByRole('button', { name: 'Salvar fuso' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Fechar' })).toBeTruthy()
  })

  it('an unknown zone offers the fix and opens the panel', () => {
    render(<TimezoneBanner scheduleInfo={info({ status: 'unknown_zone', name: 'Foo/Bar' })} />)
    expect(screen.getByRole('note').textContent).toContain('“Foo/Bar”')
    fireEvent.click(screen.getByRole('button', { name: 'Corrigir fuso' }))
    expect(screen.getByRole('group', { name: 'Corrigir o fuso do servidor' })).toBeTruthy()
  })

  it('leaves by itself when the zone becomes ok again', () => {
    const { container, rerender } = render(<TimezoneBanner scheduleInfo={info({ status: 'unknown_zone', name: 'Foo/Bar' })} />)
    expect(container.innerHTML).not.toBe('')
    rerender(<TimezoneBanner scheduleInfo={info(OK)} />)
    expect(container.innerHTML).toBe('')
  })
})
