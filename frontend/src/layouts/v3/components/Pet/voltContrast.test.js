// Contrast of the Volt colors (WCAG 1.4.3 and 1.4.11), computed from the tokens and the stylesheets.
// The pet body on the light surfaces is left out on purpose: the approved hex stays below 3:1 there
// and the rail label and accessible name identify the module.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const read = (relative) => readFileSync(path.join(here, relative), 'utf8')
const tokens = JSON.parse(read('../../theme/tokens.json')).color.tokens
const buttonCss = read('../Button/Button.css')
const islandCss = read('../Island/Island.css')

const tokenValue = (name, theme) => tokens.find((token) => token.name === name).value[theme]
const channels = (hex) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16))
const color = (name, theme) => channels(tokenValue(name, theme))
const luminance = (rgb) => {
  const [r, g, b] = rgb.map((value) => {
    const v = value / 255
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const contrast = (a, b) => {
  const [low, high] = [luminance(a), luminance(b)].sort((x, y) => x - y)
  return (high + 0.05) / (low + 0.05)
}
const mix = (over, base, ratio) => base.map((value, at) => value * (1 - ratio) + over[at] * ratio)

function overlayOf(state) {
  const rule = new RegExp(`\\.v3-button--module-volt:${state}\\s*\\{[^}]*var\\(--v3-([\\w-]+)\\)\\s+(\\d+)%`).exec(buttonCss)
  return { token: rule[1], ratio: Number(rule[2]) / 100 }
}

describe('Volt contrast', () => {
  it('styles the module button and the island name with the volt tokens', () => {
    expect(buttonCss).toMatch(/\.v3-button--module-volt\s*\{[^}]*--v3-button-bg:\s*var\(--v3-volt\)/)
    expect(buttonCss).toMatch(/\.v3-button--module-volt\s*\{[^}]*--v3-button-fg:\s*var\(--v3-volt-on\)/)
    expect(islandCss).toMatch(/\.v3-island__name--volt\s*\{\s*color:\s*var\(--v3-island-name-volt\)/)
  })

  it.each(['light', 'dark'])('keeps the texts at 4.5:1 or more (%s theme)', (theme) => {
    expect(contrast(color('volt-ink', theme), color('volt-tint', theme))).toBeGreaterThanOrEqual(4.5)
    // The island is dark in both themes, so its name always uses the dark ink.
    expect(contrast(color('volt-ink', 'dark'), color('island', theme))).toBeGreaterThanOrEqual(4.5)
  })

  it.each(['light', 'dark'])('keeps the button text at 4.5:1 at rest, hover and pressed (%s theme)', (theme) => {
    const text = color('volt-on', theme)
    const fill = color('volt', theme)
    expect(contrast(text, fill)).toBeGreaterThanOrEqual(4.5)
    for (const state of ['hover', 'active']) {
      const overlay = overlayOf(state)
      const mixed = mix(color(overlay.token, theme), fill, overlay.ratio)
      expect(contrast(text, mixed), state).toBeGreaterThanOrEqual(4.5)
    }
  })

  it.each(['light', 'dark'])('keeps the visor and the button edge at 3:1 or more (%s theme)', (theme) => {
    expect(contrast(color('volt', theme), color('pet-visor', theme))).toBeGreaterThanOrEqual(3)
    expect(contrast(color('volt', theme), color('island', theme))).toBeGreaterThanOrEqual(3)
  })

  it.each(['surface', 'surface-2'])('keeps the pet body at 3:1 or more on the dark %s', (surface) => {
    expect(contrast(color('volt', 'dark'), color(surface, 'dark'))).toBeGreaterThanOrEqual(3)
  })
})
