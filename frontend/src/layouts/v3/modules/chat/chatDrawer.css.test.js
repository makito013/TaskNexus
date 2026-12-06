// jsdom has no layout: the contract of the drawer's stylesheets is their text. The drawer is a <dialog> in the top
// layer, so nothing here may create a containing block, fix a position or animate (the terminal measures its box).
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const strip = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '')
const drawerCss = strip(readFileSync(path.join(HERE, 'ChatDrawer.css'), 'utf8'))
const chatCss = strip(readFileSync(path.join(HERE, 'ChatScreen.css'), 'utf8'))
const dialogCss = strip(readFileSync(path.join(HERE, '..', '..', 'components', 'Dialog', 'Dialog.css'), 'utf8'))

describe('ChatDrawer.css', () => {
  it('anchors the sheet to the left edge by margin and height, not by a transform or a fixed position', () => {
    expect(drawerCss).toMatch(/\.v3-dialog\.v3-dialog--drawer\s*\{[^}]*margin:\s*0 auto 0 0/)
    expect(drawerCss).toMatch(/\.v3-dialog\.v3-dialog--drawer\s*\{[^}]*height:\s*100%/)
    expect(drawerCss).not.toMatch(/transform|translate|filter|will-change|contain\s*:|perspective|position\s*:\s*fixed/)
  })

  it('has no transition and no animation', () => {
    expect(drawerCss).not.toMatch(/transition|animation|@keyframes/)
  })

  it('leaves the shared Dialog.css without a drawer rule (the class lives with the drawer)', () => {
    expect(dialogCss).not.toMatch(/--drawer/)
  })
})

// How many blocks are open at `index`: 0 means the text there is not inside an @media (or any other) block.
const depthAt = (css, index) => {
  let depth = 0
  for (const char of css.slice(0, index)) {
    if (char === '{') depth += 1
    else if (char === '}') depth -= 1
  }
  return depth
}

describe('ChatScreen.css: the list as a drawer on a tablet', () => {
  const ruleIndex = chatCss.search(/\.v3-chat\[data-list-drawer\]\s*\{/)

  it('takes the list column out of the grid only while the screen says the list is a drawer', () => {
    expect(ruleIndex).toBeGreaterThan(-1)
    expect(chatCss.slice(ruleIndex)).toMatch(/^\.v3-chat\[data-list-drawer\]\s*\{\s*grid-template-columns:\s*minmax\(0,\s*1fr\)/)
    // the 236px column of the tablet stays declared before, for the rule above to override it, never the other way
    const tabletColumns = chatCss.search(/grid-template-columns:\s*var\(--chat-list-width-tablet\)/)
    expect(tabletColumns).toBeGreaterThan(-1)
    expect(tabletColumns).toBeLessThan(ruleIndex)
  })

  it('does not depend on a width range: the attribute alone decides, so JS and CSS cannot disagree on a fractional width', () => {
    // The screen sets the attribute from `max-width: 1279px` and not `max-width: 767px`; a 767.5px window is a tablet
    // for it. Inside `@media (min-width: 768px)` the rule would not match there and the conversation would fall into
    // the narrow column.
    expect(depthAt(chatCss, ruleIndex)).toBe(0)
  })
})
