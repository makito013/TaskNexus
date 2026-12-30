// The chats column keeps its scroll when a chat is switched. Rows move while the new chat loads, and the browser's scroll
// anchoring follows them and overrides the restored position. jsdom has no layout: the contract is the text of the files.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const rule = (file, selector) => {
  const css = readFileSync(path.join(HERE, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].find((match) => match[1].trim() === selector)?.[2] ?? ''
}

describe('scroll of the chats list', () => {
  it.each([
    ['ChatScreen.css', '.v3-chat-list'],
    ['ChatDrawer.css', '.v3-dialog--drawer .v3-dialog__body > .v3-chat-drawer__body'],
  ])('turns scroll anchoring off on what scrolls (%s)', (file, selector) => {
    expect(rule(file, selector)).toMatch(/overflow-anchor:\s*none;/)
  })
})
