import { describe, it, expect, vi, afterEach } from 'vitest'
import { HEADING_WAIT_MS, focusScreenHeadingWhenReady } from './focusScreenHeading.js'

afterEach(() => {
  document.body.innerHTML = ''
  vi.useRealTimers()
})

function mountScreen(html = '') {
  document.body.innerHTML = `<main class="v3-shell__screen">${html}</main>`
  return document.querySelector('.v3-shell__screen')
}

const flushObserver = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('focusScreenHeadingWhenReady', () => {
  it('focuses the heading that is already there', () => {
    mountScreen('<h1 tabindex="-1">Workspaces</h1>')
    expect(focusScreenHeadingWhenReady()).toBeUndefined()
    expect(document.activeElement.textContent).toBe('Workspaces')
  })

  it('waits for a heading that arrives later and then focuses it', async () => {
    const screen = mountScreen()
    const stop = focusScreenHeadingWhenReady()
    expect(typeof stop).toBe('function')
    expect(document.activeElement).toBe(document.body)
    screen.innerHTML = '<section><h1 tabindex="-1">Pessoal</h1></section>'
    await flushObserver()
    expect(document.activeElement.textContent).toBe('Pessoal')
    stop()
  })

  it('never focuses the heading of a chat, present or arriving', async () => {
    const screen = mountScreen('<section class="v3-chat"><h1 tabindex="-1">Chat that is leaving</h1></section>')
    const stop = focusScreenHeadingWhenReady()
    expect(document.activeElement).toBe(document.body)
    screen.insertAdjacentHTML('beforeend', '<section class="v3-chat"><h1 tabindex="-1">Another chat</h1></section>')
    await flushObserver()
    expect(document.activeElement).toBe(document.body)
    screen.insertAdjacentHTML('beforeend', '<h1 tabindex="-1">Workspaces</h1>')
    await flushObserver()
    expect(document.activeElement.textContent).toBe('Workspaces')
    stop()
  })

  it('stops waiting after the limit: a heading that comes later is left alone', async () => {
    vi.useFakeTimers()
    const screen = mountScreen()
    focusScreenHeadingWhenReady()
    vi.advanceTimersByTime(HEADING_WAIT_MS + 1)
    vi.useRealTimers()
    screen.innerHTML = '<h1 tabindex="-1">Too late</h1>'
    await flushObserver()
    expect(document.activeElement).toBe(document.body)
  })

  it('the returned cleanup cancels the wait', async () => {
    const screen = mountScreen()
    const stop = focusScreenHeadingWhenReady()
    stop()
    screen.innerHTML = '<h1 tabindex="-1">After the cleanup</h1>'
    await flushObserver()
    expect(document.activeElement).toBe(document.body)
  })

  it('does nothing when there is no screen element', () => {
    document.body.innerHTML = ''
    expect(focusScreenHeadingWhenReady()).toBeUndefined()
  })
})
