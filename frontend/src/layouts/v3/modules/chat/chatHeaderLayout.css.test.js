import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, it, expect } from 'vitest'

// The header of the chat (the path, the three profiles, the exit bar) is layout, and jsdom has no layout: the
// contract is pinned on the declarations of the stylesheet, the way chatRework.css.test.js does it. The real
// measures are taken in a browser (the phase 1 record).
const HERE = path.dirname(fileURLToPath(import.meta.url))
const raw = readFileSync(path.join(HERE, 'ChatScreen.css'), 'utf8').split(String.fromCharCode(13)).join('')
const css = raw.replace(/\/\*[\s\S]*?\*\//g, '')

const BEGIN = '/* ==== chat path: begin ===='
const END = '/* ==== chat path: end ==== */'
const DOCK_BEGIN = '/* ==== chat path: compact header beside the docked viewer, begin ===='
const DOCK_END = '/* ==== chat path: compact header beside the docked viewer, end ==== */'

const pathBlock = raw.slice(raw.indexOf(BEGIN), raw.indexOf(END) + END.length)
const dockBlock = raw.slice(raw.indexOf(DOCK_BEGIN), raw.indexOf(DOCK_END) + DOCK_END.length)
const uncommented = (text) => text.replace(/\/\*[\s\S]*?\*\//g, '')

function declarations(selector, source = css) {
  const found = {}
  for (const [, selectors, body] of source.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!selectors.split(',').map((item) => item.trim()).includes(selector)) continue
    for (const [, name, value] of body.matchAll(/([a-z-]+)\s*:\s*([^;]+);/g)) found[name] = value.trim()
  }
  return found
}

// The text of the body of the `@media <query> { ... }` whose query is exactly `query`.
function mediaBody(query, source = css) {
  const start = source.indexOf(`@media ${query} {`)
  if (start === -1) return null
  const open = source.indexOf('{', start)
  let depth = 1
  let index = open + 1
  while (depth > 0 && index < source.length) {
    if (source[index] === '{') depth += 1
    else if (source[index] === '}') depth -= 1
    index += 1
  }
  return source.slice(open + 1, index - 1)
}

describe('the blocks of the header exist where the guards expect them', () => {
  it('the path block and the docked-viewer block are both in the stylesheet, the second inside the dock block', () => {
    expect(pathBlock.length).toBeGreaterThan(END.length)
    expect(dockBlock.length).toBeGreaterThan(DOCK_END.length)
    expect(raw.indexOf(DOCK_BEGIN)).toBeGreaterThan(raw.indexOf('/* ---- file viewer docked beside the conversation'))
  })
})

describe('touch targets of the way out (RNF02)', () => {
  it('the "Chats" button of a phone is 44px tall', () => {
    expect(declarations('.v3-chat-back').height).toBe('var(--v3-control)')
  })

  it('the links of the path and the strips that hold them are 44px tall on touch and below 1280', () => {
    const touch = mediaBody('(pointer: coarse), (max-width: 1279px)')
    expect(touch).not.toBeNull()
    expect(declarations('.v3-chat-crumb__link', touch)['min-height']).toBe('var(--v3-control)')
    expect(declarations('.v3-chat-header__top', touch)['min-height']).toBe('var(--v3-control)')
    expect(declarations('.v3-chat-exit', touch)['min-height']).toBe('var(--v3-control)')
  })

  it('the compact header keeps the 44px link, in the tablet and beside the docked viewer', () => {
    const tablet = mediaBody('(min-width: 768px) and (max-width: 1023px)')
    expect(declarations('.v3-chat .v3-chat-header .v3-chat-crumb__link', tablet)['min-height']).toBe('var(--v3-control)')
    const docked = uncommented(dockBlock)
    expect(declarations('.v3-chat[data-viewer-dock] .v3-chat-header .v3-chat-crumb__link', docked)['min-height']).toBe('var(--v3-control)')
  })
})

describe('nothing in the header blocks can shift a position: fixed descendant (CA08)', () => {
  const blocks = uncommented(`${pathBlock}\n${dockBlock}`)

  it('declares no position: fixed', () => {
    expect(blocks).not.toMatch(/position\s*:\s*fixed/)
  })

  it('declares no property that creates a containing block', () => {
    expect(blocks).not.toMatch(/(^|[;{\s])(transform|filter|backdrop-filter|will-change|perspective|content-visibility|container-type|translate|rotate|scale)\s*:/)
    expect(blocks).not.toMatch(/(^|[;{\s])contain\s*:/)
  })

  it('the only animation is the opacity fade of the exit bar, and reduced motion turns both motions off', () => {
    expect([...blocks.matchAll(/animation\s*:\s*([\w-]+)/g)].map(([, name]) => name)).toEqual(['v3-chat-exit-in', 'none'])
    const keyframes = blocks.match(/@keyframes v3-chat-exit-in\s*\{([\s\S]*?\})\s*\}/)
    expect(keyframes[1]).toMatch(/opacity/)
    expect(keyframes[1]).not.toMatch(/transform/)
    const reduced = mediaBody('(prefers-reduced-motion: reduce)', css.slice(css.indexOf('.v3-chat-crumb__link {')))
    expect(declarations('.v3-chat-crumb__link', reduced).transition).toBe('none')
    expect(declarations('.v3-chat-exit', reduced).animation).toBe('none')
  })

  it('the link has only a colour transition', () => {
    const beforeReducedMotion = pathBlock.slice(0, pathBlock.indexOf('@media (prefers-reduced-motion: reduce)'))
    expect(declarations('.v3-chat-crumb__link', uncommented(beforeReducedMotion)).transition).toBe('color var(--v3-dur-fast)')
  })
})

describe('only --v3-* tokens or a constant declared in the same sheet', () => {
  it('every var() of the header blocks is a token of the V3 or a --chat-* constant that the sheet declares', () => {
    const blocks = uncommented(`${pathBlock}\n${dockBlock}`)
    const used = new Set([...blocks.matchAll(/var\(\s*(--[\w-]+)/g)].map(([, name]) => name))
    expect(used.size).toBeGreaterThan(5)
    for (const name of used) {
      const isToken = name.startsWith('--v3-')
      const isLocalConstant = name.startsWith('--chat-') && new RegExp(`${name}\\s*:`).test(css)
      expect(isToken || isLocalConstant, `${name} is neither a --v3-* token nor a declared --chat-* constant`).toBe(true)
    }
  })

  it('declares the constants of the path, in the places the design gave', () => {
    expect(declarations('.v3-chat')['--chat-crumb-workspace-max']).toBe('24ch')
    expect(declarations('.v3-chat')['--chat-crumb-compact-max']).toBe('16ch')
    expect(declarations('.v3-chat')['--chat-title-min']).toBe('14ch')
  })

  it('new padding, gap and margin use the space scale or the control sizes, never a px literal', () => {
    const blocks = uncommented(`${pathBlock}\n${dockBlock}`)
    // The negative margin of the visually hidden pattern (-1px) is a clip, not spacing.
    const spacing = [...blocks.matchAll(/(?:^|[;{\s])(padding|gap|margin)(?:-[a-z]+)?\s*:\s*([^;]+);/g)]
      .filter(([, , value]) => value.trim() !== '-1px')
    expect(spacing.length).toBeGreaterThan(5)
    for (const [, name, value] of spacing) {
      expect(value, `${name}: ${value}`).not.toMatch(/(^|[^-\w])[1-9]\d*px/)
    }
  })
})

describe('the compact header is the same in the tablet and beside the docked viewer', () => {
  const normalise = (source, prefix) => {
    const rules = new Map()
    for (const [, selectors, body] of uncommented(source).matchAll(/([^{}@]+)\{([^{}]*)\}/g)) {
      const key = selectors
        .split(',')
        .map((item) => item.trim().split(prefix).join('@'))
        .join(' | ')
      rules.set(key, body.replace(/\s+/g, ' ').trim())
    }
    return rules
  }

  it('has the same rules with the same declarations, only the entry selector differs', () => {
    const tablet = normalise(mediaBody('(min-width: 768px) and (max-width: 1023px)'), '.v3-chat .v3-chat-header')
    const docked = normalise(dockBlock, '.v3-chat[data-viewer-dock] .v3-chat-header')
    expect(tablet.size).toBeGreaterThan(10)
    // The dock adds one thing the tablet does not need: the viewer button is open beside the chat, so it is an icon.
    const viewerButton = [...docked.keys()].filter((key) => key.includes('v3-viewer-button'))
    expect(viewerButton).toEqual(['@ .v3-viewer-button__label', '@ .v3-viewer-button.v3-button'])
    expect(declarations('.v3-chat[data-viewer-dock] .v3-chat-header .v3-viewer-button__label', uncommented(dockBlock)).display).toBe('none')
    expect(declarations('.v3-chat[data-viewer-dock] .v3-chat-header .v3-viewer-button.v3-button', uncommented(dockBlock))['min-width']).toBe('var(--v3-control)')
    for (const key of viewerButton) docked.delete(key)
    expect([...docked.entries()]).toEqual([...tablet.entries()])
  })

  it('keeps only the parent in the path, hides the placeholder and shows the chevron', () => {
    const tablet = mediaBody('(min-width: 768px) and (max-width: 1023px)')
    expect(declarations('.v3-chat .v3-chat-header .v3-chat-crumb[data-has-workspace] .v3-chat-crumb__root', tablet).clip).toBe('rect(0, 0, 0, 0)')
    expect(declarations('.v3-chat .v3-chat-header .v3-chat-crumb__chevron', tablet).display).toBe('block')
    expect(declarations('.v3-chat .v3-chat-header .v3-chat-crumb__placeholder', tablet).display).toBe('none')
    expect(declarations('.v3-chat .v3-chat-header .v3-chat-crumb__workspace .v3-chat-crumb__name', tablet)['max-width']).toBe('var(--chat-crumb-compact-max)')
  })

  it('arranges the strips as a grid: the controls (the mode icon included) on the first row beside the actions', () => {
    const tablet = mediaBody('(min-width: 768px) and (max-width: 1023px)')
    const header = declarations('.v3-chat .v3-chat-header', tablet)
    expect(header.display).toBe('grid')
    expect(header['grid-template-areas'].replace(/\s+/g, ' ')).toBe('"trail trail controls actions" "avatar title title title"')
  })
})

describe('beside the docked viewer every state uses the compact header (RNF05)', () => {
  // The regular header needs 583px (635px with a turn running); with the dock the panel is 420 to 696px wide at
  // 1280 and 1440, whether the list is visible or folded away. A profile chosen by the list would let the
  // actions leave the header again, so the dock block must not depend on it.
  const docked = uncommented(dockBlock)
  const ENTRY = '.v3-chat[data-viewer-dock] .v3-chat-header'

  it('the entry rule is the dock attribute alone: no list condition, no :has()', () => {
    const header = declarations(ENTRY, docked)
    expect(header.display).toBe('grid')
    expect(header['grid-template-areas'].replace(/\s+/g, ' ')).toBe('"trail trail controls actions" "avatar title title title"')
    expect(docked).not.toMatch(/:has\(|data-list-collapsed|v3-chat-list/)
  })

  it('every rule of the block hangs from that entry selector', () => {
    const selectors = [...docked.matchAll(/([^{}@]+)\{[^{}]*\}/g)].flatMap(([, list]) => list.split(',').map((item) => item.trim()))
    expect(selectors.length).toBeGreaterThan(10)
    for (const selector of selectors) expect(selector, selector).toMatch(/^\.v3-chat\[data-viewer-dock\] \.v3-chat-header( |$)/)
  })

  it('drops what does not fit: the secondary chips, the state, the terminal button, the label and the key of "Interromper"', () => {
    const hidden = (selector) => declarations(`${ENTRY} ${selector}`, docked).display
    expect(hidden('.v3-chat-chip-secondary')).toBe('none')
    expect(hidden('.v3-chat-chip-state')).toBe('none')
    expect(hidden('.v3-chat-terminal-button')).toBe('none')
    expect(hidden('.v3-chat-stop__label')).toBe('none')
    expect(hidden('.v3-chat-kbd')).toBe('none')
    expect(declarations(`${ENTRY} .v3-chat-stop.v3-button`, docked)['min-width']).toBe('var(--v3-control)')
  })

  it('nothing outside the block narrows the docked header by the title minimum or the workspace floor again', () => {
    expect(docked).not.toMatch(/chat-title-min/)
    expect(css).not.toMatch(/chat-title-min-docked/)
  })
})

describe('the link "Workspaces" that the compact header hides is still reachable', () => {
  it('shows itself while it has the focus, in the tablet and beside the dock (no invisible tab stop)', () => {
    const reveal = (source, selector) => declarations(selector, source)
    const tablet = reveal(mediaBody('(min-width: 768px) and (max-width: 1023px)'), '.v3-chat .v3-chat-header .v3-chat-crumb[data-has-workspace] .v3-chat-crumb__root:focus')
    const docked = reveal(uncommented(dockBlock), '.v3-chat[data-viewer-dock] .v3-chat-header .v3-chat-crumb[data-has-workspace] .v3-chat-crumb__root:focus')
    for (const rule of [tablet, docked]) {
      expect(rule.position).toBe('static')
      expect(rule.clip).toBe('auto')
      expect(rule.overflow).toBe('visible')
      expect(rule.width).toBe('auto')
      expect(rule.height).toBe('auto')
    }
  })
})

describe('the regular header and the phone', () => {
  it('the zone of controls is empty and takes no room until a feature fills it', () => {
    expect(declarations('.v3-chat-header__controls:empty').display).toBe('none')
  })

  it('the title never shrinks below its minimum and truncates with an ellipsis', () => {
    const title = declarations('.v3-chat-header__title')
    expect(title['min-width']).toBe('var(--chat-title-min)')
    expect(title['text-overflow']).toBe('ellipsis')
    expect(title['white-space']).toBe('nowrap')
  })

  it('"Workspaces" never truncates and the workspace name stops at its constant', () => {
    expect(declarations('.v3-chat-crumb__root').flex).toBe('none')
    expect(declarations('.v3-chat-crumb__workspace .v3-chat-crumb__name', uncommented(pathBlock))['max-width']).toBe('var(--chat-crumb-workspace-max)')
  })

  it('the path cannot be squeezed over the title: the nav keeps the room of "Workspaces" and the workspace link has no minimum of its own', () => {
    expect(declarations('.v3-chat-crumb[data-has-workspace]')['min-width']).toBe('calc(11ch + 2 * var(--v3-space-2))')
    expect(declarations('.v3-chat-crumb__workspace', uncommented(pathBlock))['min-width']).toBeUndefined()
  })

  it('while a turn runs "Abrir no terminal" is its icon only, and the label class is left to the tablet rule', () => {
    const block = uncommented(pathBlock)
    expect(declarations('.v3-chat-header__actions:has(.v3-chat-stop) .v3-chat-terminal-button > span', block).display).toBe('none')
    expect(declarations('.v3-chat-header__actions:has(.v3-chat-stop) .v3-chat-terminal-button.v3-button', block)['min-width']).toBe('var(--v3-control)')
    expect(block).not.toContain('v3-chat-terminal-button__label')
  })

  it('on a phone the path is not drawn in the header and the exit bar swaps it for the "Chats" button', () => {
    const phone = mediaBody('(max-width: 767px)', css.slice(css.indexOf('.v3-chat-header__trail-sep {')))
    expect(declarations('.v3-chat-header .v3-chat-crumb', phone).display).toBe('none')
    expect(declarations('.v3-chat-exit[data-has-back] .v3-chat-crumb', phone).display).toBe('none')
    expect(declarations('.v3-chat-header__top', phone)['flex-wrap']).toBe('wrap')
  })

  it('on a phone "Abrir no terminal" leaves the strip (it stays in the "..." menu) and the title has its own line', () => {
    const phone = mediaBody('(max-width: 767px)', css.slice(css.indexOf('.v3-chat-header__trail-sep {')))
    expect(declarations('.v3-chat-header .v3-chat-terminal-button', phone).display).toBe('none')
    const title = declarations('.v3-chat-header .v3-chat-header__title', phone)
    expect(title.order).toBe('3')
    expect(title.flex).toBe('1 1 100%')
  })

  it('the chevron of the links is drawn only by the compact profiles', () => {
    expect(declarations('.v3-chat-crumb__chevron', uncommented(pathBlock)).display).toBe('none')
  })
})

// -- the permission mode control (phase 2): the width contract of the compact header and the guards of its block ---
const tokens = readFileSync(path.join(HERE, '../../theme/tokens.css'), 'utf8')
const tokenPx = (name) => Number(new RegExp(`${name}:\\s*(\\d+)px`).exec(tokens)[1])
const MODE_BEGIN = '/* ==== permission mode control: begin'
const MODE_END = '/* ==== permission mode control: end ==== */'
const modeBlock = raw.slice(raw.indexOf(MODE_BEGIN), raw.indexOf(MODE_END) + MODE_END.length)

describe('the permission mode control in the header (Designer t5 2)', () => {
  it('the block exists once, before the docked viewer block', () => {
    expect(modeBlock.length).toBeGreaterThan(MODE_END.length)
    expect(raw.indexOf(MODE_BEGIN)).toBeLessThan(raw.indexOf('/* ---- file viewer docked beside the conversation'))
  })

  it('is an icon of 44 x 44 in the compact header, in the tablet and beside the docked viewer', () => {
    const tablet = mediaBody('(min-width: 768px) and (max-width: 1023px)')
    const docked = uncommented(dockBlock)
    for (const [source, entry] of [[tablet, '.v3-chat .v3-chat-header'], [docked, '.v3-chat[data-viewer-dock] .v3-chat-header']]) {
      expect(declarations(`${entry} .v3-chat-mode`, source).width).toBe('var(--v3-control)')
      expect(declarations(`${entry} .v3-chat-mode`, source).height).toBe('var(--v3-control)')
      expect(declarations(`${entry} .v3-chat-mode__label`, source).display).toBe('none')
      expect(declarations(`${entry} .v3-chat-mode__popup`, source).right).toBe('0')
    }
    const touch = mediaBody('(pointer: coarse), (max-width: 1279px)', uncommented(modeBlock))
    expect(declarations('.v3-chat-mode', touch).height).toBe('var(--v3-control)')
  })

  it('"Conversas" is its icon only in the compact header (the title wins the 56px)', () => {
    const tablet = mediaBody('(min-width: 768px) and (max-width: 1023px)')
    const docked = uncommented(dockBlock)
    expect(declarations('.v3-chat .v3-chat-header .v3-chat-conversations-button .v3-chat-conversations-button__label', tablet).display).toBe('none')
    expect(declarations('.v3-chat[data-viewer-dock] .v3-chat-header .v3-chat-conversations-button .v3-chat-conversations-button__label', docked).display).toBe('none')
  })

  it('the controls zone (mode, then sub-agents: 44 + 4 + 44) fits the narrowest column of the actions without growing it', () => {
    const control = tokenPx('--v3-control')
    const zone = control + tokenPx('--v3-space-1') + control
    const narrowestActions = control + control + tokenPx('--v3-space-2') // the viewer button and the "..." button, one gap
    expect(zone).toBe(92)
    expect(zone).toBeLessThanOrEqual(narrowestActions)
    expect(declarations('.v3-chat-header__controls')['gap']).toBe('var(--v3-space-1)')
  })

  it('the composer line that says the mode exists only where the button has no words', () => {
    expect(uncommented(modeBlock)).toMatch(/\.v3-chat-composer__mode-note\s*\{\s*display:\s*none;/)
    expect(declarations('.v3-chat-composer__mode-note', mediaBody('(min-width: 768px) and (max-width: 1023px)', uncommented(modeBlock))).display).toBe('block')
    expect(declarations('.v3-chat[data-viewer-dock] .v3-chat-composer__mode-note', css).display).toBe('block')
  })

  it('declares no position: fixed and no containing-block property; its motion is keyframes only and reduced motion turns it off', () => {
    const code = uncommented(modeBlock)
    const withoutKeyframes = code.replace(/@keyframes[^{]+\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, '')
    expect(withoutKeyframes).not.toMatch(/position\s*:\s*fixed/)
    expect(withoutKeyframes).not.toMatch(/(^|[;{\s])(transform|filter|backdrop-filter|will-change|perspective|content-visibility|container-type|translate|rotate|scale)\s*:/)
    expect(withoutKeyframes).not.toMatch(/(^|[;{\s])contain\s*:/)
    expect(code).not.toMatch(/transition\s*:/)
    const reduced = mediaBody('(prefers-reduced-motion: reduce)', code)
    expect(reduced).toContain('animation: none')
  })

  it('uses only --v3-* tokens', () => {
    const used = [...uncommented(modeBlock).matchAll(/var\(\s*(--[\w-]+)/g)].map(([, name]) => name)
    expect(used.length).toBeGreaterThan(10)
    for (const name of used) expect(name.startsWith('--v3-'), name).toBe(true)
  })

  it('"Aceita edições" is told by form: a 2px ring and a filled disc, not by colour alone', () => {
    const code = uncommented(modeBlock)
    expect(declarations('.v3-chat-mode--acceptEdits', code).border).toBe('2px solid var(--v3-ink)')
    expect(declarations('.v3-chat-mode__disc', code)['background-color']).toBe('var(--v3-ink)')
    expect(declarations('.v3-chat-mode__disc', code).width).toBe('20px')
  })

  it('"Liberar tudo" wears the alert tone of the V3 (border, tint and ink), with no new px, in every header', () => {
    const code = uncommented(modeBlock)
    const rule = declarations('.v3-chat-mode--fullAccess', code)
    expect(rule['border-color']).toBe('var(--v3-danger-ink)')
    expect(rule['background-color']).toBe('var(--v3-danger-tint)')
    expect(rule.color).toBe('var(--v3-danger-ink)')
    expect(Object.values(rule).join(' ')).not.toMatch(/\d+px/)
    expect(declarations('.v3-chat-mode--fullAccess:hover', code)['background-color']).toBe('var(--v3-danger-tint)')
    // the compact header (tablet and docked viewer) and the phone only shrink the button: the tone is this one rule
    expect(code.match(/\.v3-chat-mode--fullAccess/g)).toHaveLength(2)
  })
})
