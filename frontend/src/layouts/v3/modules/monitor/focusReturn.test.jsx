import { useRef } from 'react'
import { describe, it, expect, afterEach } from 'vitest'
import { render, screen, cleanup, act } from '@testing-library/react'
import { useFocusRescue, useFocusReturn } from './focusReturn.js'

// Focus is moved with the real element.focus() / blur(): a synthetic focusout would not prove anything.
afterEach(cleanup)

const flush = () => act(async () => {})
const button = (name) => screen.getByRole('button', { name })

function Box({ waiting }) {
  const ref = useRef(null)
  const targetRef = useRef(null)
  useFocusReturn(ref, { targetRef, when: waiting })
  return (
    <>
      <div ref={ref}>
        <h3 ref={targetRef} tabIndex={-1}>Title</h3>
        {waiting ? <button type="button">Retry</button> : null}
        <button type="button">Stays</button>
      </div>
      <button type="button">Outside</button>
    </>
  )
}

describe('useFocusReturn', () => {
  it('returns focus to the target when the focused control is removed', async () => {
    const { rerender } = render(<Box waiting />)
    act(() => button('Retry').focus())
    rerender(<Box waiting={false} />)
    await flush()
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Title' }))
  })

  it('does nothing when focus left the container before the change', async () => {
    const { rerender } = render(<Box waiting />)
    act(() => button('Retry').focus())
    act(() => button('Outside').focus())
    await flush()
    rerender(<Box waiting={false} />)
    expect(document.activeElement).toBe(button('Outside'))
  })

  it('does nothing when the focus moved by a real blur (node still connected)', async () => {
    const { rerender } = render(<Box waiting />)
    act(() => button('Stays').focus())
    act(() => button('Stays').blur())
    await flush()
    rerender(<Box waiting={false} />)
    expect(document.activeElement).toBe(document.body)
  })

  it('keeps the mark when the focused button gets disabled before it leaves', async () => {
    const { rerender } = render(<Box waiting />)
    const retry = button('Retry')
    act(() => retry.focus())
    act(() => {
      retry.blur()
      retry.disabled = true
    })
    await flush()
    rerender(<Box waiting={false} />)
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Title' }))
  })
})

function List({ items, waiting = true }) {
  const listRef = useRef(null)
  const titleRef = useRef(null)
  useFocusRescue(listRef, titleRef, [items.join(), waiting])
  return (
    <section ref={listRef}>
      <h2 ref={titleRef} tabIndex={-1}>Queue</h2>
      <input aria-label="Search" />
      <button type="button">Not in a row</button>
      <ul>
        {items.map((item) => <Row key={item} name={item} waiting={waiting} />)}
      </ul>
    </section>
  )
}

function Row({ name, waiting }) {
  const ref = useRef(null)
  useFocusReturn(ref, { when: waiting })
  return (
    <li ref={ref} tabIndex={-1} data-focus-unit="" aria-label={name}>
      {waiting ? <button type="button">{`Act ${name}`}</button> : null}
    </li>
  )
}

describe('useFocusRescue', () => {
  const heading = () => screen.getByRole('heading', { name: 'Queue' })

  it('rescues focus to the fallback when the whole row leaves the list', async () => {
    const { rerender } = render(<List items={['a', 'b']} />)
    act(() => button('Act a').focus())
    rerender(<List items={['b']} />)
    await flush()
    expect(document.activeElement).toBe(heading())
  })

  it('leaves the focus to the row itself when the row stays', async () => {
    const { rerender } = render(<List items={['a']} />)
    act(() => button('Act a').focus())
    rerender(<List items={['a']} waiting={false} />)
    await flush()
    expect(document.activeElement).toBe(screen.getByRole('listitem', { name: 'a' }))
  })

  it('does not move a focus the person took to the search field', async () => {
    const { rerender } = render(<List items={['a', 'b']} />)
    act(() => button('Act a').focus())
    act(() => screen.getByLabelText('Search').focus())
    await flush()
    rerender(<List items={['b']} />)
    expect(document.activeElement).toBe(screen.getByLabelText('Search'))
  })

  it('ignores a focused control that is not in a row', async () => {
    const { rerender } = render(<List items={['a']} />)
    act(() => button('Not in a row').focus())
    act(() => button('Not in a row').blur())
    rerender(<List items={[]} />)
    await flush()
    expect(document.activeElement).toBe(document.body)
  })
})
