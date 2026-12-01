// On the phone the floating "Arquivos" button must not sit over the composer: in the chat screen it is placed in
// flow, right after the thread, and what is under the thread is ordered after it. jsdom has no layout (the
// measure was taken in a browser at 375, 390 and 430): the contract here is the text of the stylesheet.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const raw = readFileSync(path.join(HERE, 'Viewer.css'), 'utf8')
const MARKER = '/* In the chat screen the button must not sit over the composer'
const start = raw.indexOf(MARKER)
const block = raw.slice(start).replace(/\/\*[\s\S]*?\*\//g, '')
const rules = [...block.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selector, body]) => ({ selector: selector.trim(), body }))
const ruleOf = (part) => rules.find((rule) => rule.selector.includes(part))

describe('Viewer.css: the floating "Arquivos" button in the chat screen', () => {
  it('has its block, at the end of the file', () => {
    expect(start).toBeGreaterThan(0)
    expect(rules).toHaveLength(5)
  })

  it('is placed in flow, flush right, pulled up by its own height so it takes no room', () => {
    const rule = ruleOf('> .v3-viewer-floating')
    expect(rule.selector).toMatch(/^\.v3-chat-panel:has\(> \.v3-chat-composer\)/)
    expect(rule.body).toMatch(/position:\s*relative/)
    expect(rule.body).toMatch(/align-self:\s*flex-end/)
    expect(rule.body).toMatch(/height:\s*var\(--v3-control\)/)
    expect(rule.body).toMatch(/margin:\s*calc\(-1 \* var\(--v3-control\)\)/)
  })

  it('orders the model card, the pending strip and the composer after it, and only while the button exists', () => {
    const rule = rules.find((entry) => entry.body.includes('order: 1'))
    expect(rule.selector).toMatch(/^\.v3-chat-panel:has\(> \.v3-viewer-floating\)/)
    for (const name of ['.v3-chat-model', '.v3-chat-pending', '.v3-chat-composer']) expect(rule.selector).toContain(name)
  })

  it('keeps the end of the thread clear of the button, lifts "Novas mensagens" over it and lets the "/" menu paint above it', () => {
    const thread = ruleOf('.v3-chat-thread')
    expect(thread.selector).toMatch(/^\.v3-chat-panel:has\(> \.v3-viewer-floating\)/)
    expect(thread.body).toMatch(/padding-bottom:\s*calc\(var\(--v3-control\) \+ var\(--v3-space-2\) \+ var\(--v3-space-4\)\)/)
    expect(ruleOf('.v3-chat-jump').body).toMatch(/bottom:\s*calc\(var\(--v3-control\) \+ var\(--v3-space-2\)/)
    expect(ruleOf('.v3-chat-slash').body).toMatch(/z-index:\s*3/)
  })

  it('creates no containing block, is not fixed and uses no literal length (tokens only)', () => {
    expect(block).not.toMatch(/transform|filter|will-change|contain\s*:|perspective|position\s*:\s*fixed/)
    expect(block).not.toMatch(/\d+px/)
  })

  it('leaves the base rule (absolute inside the panel) for the screens that have no composer', () => {
    const base = raw.slice(0, start)
    expect(base).toMatch(/\.v3-viewer-floating\s*\{[^}]*position:\s*absolute/)
  })
})
