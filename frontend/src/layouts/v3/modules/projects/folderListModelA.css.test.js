// The flat accordion approved on 2026-12-08 (.agents/design-system/folder-list-ux.md, model A): hover never fills a
// background in the folder list, a folder has no box or band of its own, and the open chat carries a bar beside its tint.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const read = (file) => readFileSync(path.join(HERE, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
const FOLDERS = read('ChatFolderAccordion.css')
const PANEL = read('../chat/ChatScreen.css')

const rulesMatching = (css, selectorPattern) => [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)]
  .filter(([, selector]) => selectorPattern.test(selector))
  .map(([, selector, body]) => ({ selector: selector.trim(), body }))

const fillsBackground = (body) => [...body.matchAll(/background(?:-color)?:\s*([^;]+);/g)]
  .some(([, value]) => !/^(transparent|none)\s*$/.test(value.trim()))

describe('folder list, model A (flat accordion)', () => {
  it('fills no background on hover in the folder list', () => {
    const hovers = rulesMatching(FOLDERS, /:hover/)
    expect(hovers.length).toBeGreaterThan(0)
    for (const { selector, body } of hovers) expect(fillsBackground(body), selector).toBe(false)
  })

  it('fills no background on hover in a chat line of the panel', () => {
    for (const { selector, body } of rulesMatching(PANEL, /\.v3-chat-row[^{]*:hover/)) {
      expect(fillsBackground(body), selector).toBe(false)
    }
  })

  it('underlines the folder name and the chat title on hover', () => {
    expect(FOLDERS).toMatch(/\.v3-folders__toggle:hover \.v3-folders__name\s*\{[^}]*text-decoration:\s*underline/)
    expect(PANEL).toMatch(/\.v3-chat-row__link:hover \.v3-chat-row__title\s*\{[^}]*text-decoration:\s*underline/)
  })

  it('draws no box and no band per folder: one sheet holds them all', () => {
    for (const cls of ['.v3-folders__folder', '.v3-folders__folder-head']) {
      for (const { selector, body } of rulesMatching(FOLDERS, new RegExp(`${cls.replace('.', '\.')}\s*$`))) {
        expect(body, selector).not.toMatch(/border|background/)
      }
    }
    expect(FOLDERS).toMatch(/\.v3-folders__sheet\s*\{[^}]*border:\s*1px solid var\(--v3-line\)/)
  })

  it('never clips a folder or the sheet, so a "⋯" menu opens over what is below', () => {
    for (const { selector, body } of rulesMatching(FOLDERS, /\.v3-folders__(folder|sheet)\b/)) {
      expect(body, selector).not.toMatch(/overflow/)
    }
  })

  it('marks the open chat with a bar beside the tint, not with colour alone', () => {
    expect(PANEL).toMatch(/\.v3-chat-row--active\s*\{[^}]*border-left:\s*2px solid var\(--v3-kan\)[^}]*background-color:\s*var\(--v3-kan-tint\)/)
  })

  it('keeps the caret beside a long folder name: only the text beside it wraps, never the header itself', () => {
    const header = rulesMatching(FOLDERS, /^\s*\.v3-folders__toggle,\s*\.v3-folders__static\s*$/)
    expect(header).toHaveLength(1)
    expect(header[0].body).not.toMatch(/flex-wrap:\s*wrap/)
    expect(FOLDERS).toMatch(/\.v3-folders__head-text\s*\{[^}]*flex-wrap:\s*wrap[^}]*min-width:\s*0/)
  })

  it('goes red for a hover that fills the background (control)', () => {
    expect(fillsBackground('background-color: var(--v3-surface-2);')).toBe(true)
    expect(fillsBackground('background-color: transparent;')).toBe(false)
  })
})
