import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import RunsViewSwitch from './RunsViewSwitch.jsx'

afterEach(() => cleanup())

const summary = { attention: 3, attention_capped: false, active: 4 }
const setup = (props = {}) => {
  const onChange = vi.fn()
  render(<RunsViewSwitch value="active" onChange={onChange} {...props} />)
  return { onChange, radios: screen.getAllByRole('radio') }
}

describe('RunsViewSwitch', () => {
  it('is one radiogroup of four choices, with one of them in the tab order', () => {
    const { radios } = setup({ value: 'errors' })
    expect(screen.getByRole('radiogroup', { name: 'Mostrar execuções' })).toBeTruthy()
    expect(radios.map((radio) => radio.textContent)).toEqual(['Em andamento', 'Pedem atenção', 'Erros', 'Concluídas'])
    expect(radios.map((radio) => radio.getAttribute('aria-checked'))).toEqual(['false', 'false', 'true', 'false'])
    expect(radios.map((radio) => radio.tabIndex)).toEqual([-1, -1, 0, -1])
  })

  it.each([
    ['active', 'ArrowRight', 'attention'], ['active', 'ArrowDown', 'attention'], ['active', 'ArrowLeft', 'done'], ['active', 'ArrowUp', 'done'],
    ['done', 'ArrowRight', 'active'], ['errors', 'Home', 'active'], ['active', 'End', 'done'],
  ])('from %s, %s chooses and focuses %s', (value, key, expected) => {
    const { onChange, radios } = setup({ value })
    const order = ['active', 'attention', 'errors', 'done']
    fireEvent.keyDown(radios[order.indexOf(value)], { key })
    expect(onChange).toHaveBeenCalledWith(expected)
    expect(document.activeElement).toBe(radios[order.indexOf(expected)])
  })

  it('leaves the other keys alone', () => {
    const { onChange, radios } = setup()
    fireEvent.keyDown(radios[0], { key: 'a' })
    expect(onChange).not.toHaveBeenCalled()
  })

  it('says the badges in the accessible name, which starts with the visible text', () => {
    setup({ summary, unseenErrors: 2 })
    expect(screen.getByRole('radio', { name: 'Em andamento, 4' })).toBeTruthy()
    expect(screen.getByRole('radio', { name: 'Pedem atenção, 3 aguardando triagem' }).textContent).toBe('Pedem atenção3')
    expect(screen.getByRole('radio', { name: 'Erros, 2 não vistas' })).toBeTruthy()
    expect(screen.getByRole('radio', { name: 'Concluídas' })).toBeTruthy()
  })

  it('says "200+" when the count reached the ceiling, and nothing for a zero', () => {
    setup({ summary: { attention: 200, attention_capped: true, active: 0 }, unseenErrors: 1 })
    expect(screen.getByRole('radio', { name: 'Pedem atenção, mais de 200 aguardando triagem' }).textContent).toContain('200+')
    expect(screen.getByRole('radio', { name: 'Em andamento' })).toBeTruthy()
    expect(screen.getByRole('radio', { name: 'Erros, 1 não vista' })).toBeTruthy()
  })

  it('checks nothing while the tab is not known, and can still be reached and chosen', () => {
    const { onChange, radios } = setup({ value: null })
    expect(radios.every((radio) => radio.getAttribute('aria-checked') === 'false')).toBe(true)
    expect(radios[0].tabIndex).toBe(0)
    fireEvent.click(radios[2])
    expect(onChange).toHaveBeenCalledWith('errors')
  })
})
