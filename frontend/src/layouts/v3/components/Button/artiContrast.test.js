// Contrast of the Arti module button and of its name in the island (WCAG 1.4.3), computed from the tokens and the
// stylesheets (tokens.test.js checks values, not contrast).
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const read = (relative) => readFileSync(path.join(here, relative), 'utf8')
const tokens = JSON.parse(read('../../theme/tokens.json')).color.tokens
const buttonCss = read('./Button.css')
const islandCss = read('../Island/Island.css')
const tokensCss = read('../../theme/tokens.css')

const tokenValue = (name, theme) => tokens.find((token) => token.name === name).value[theme]
const channels = (hex) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16))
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
  const rule = new RegExp(String.raw`\.v3-button--module-arti:${state}\s*\{[^}]*var\(--v3-([\w-]+)\)\s+(\d+)%`).exec(buttonCss)
  return { token: rule[1], ratio: Number(rule[2]) / 100 }
}

describe('Arti module button contrast', () => {
  it('uses the arti-on text token on the arti fill', () => {
    expect(buttonCss).toMatch(/\.v3-button--module-arti\s*\{[^}]*--v3-button-bg:\s*var\(--v3-arti\);[^}]*--v3-button-fg:\s*var\(--v3-arti-on\)/)
  })

  it.each(['light', 'dark'])('keeps at least 4.5:1 at rest, hover and pressed (%s theme)', (theme) => {
    const text = channels(tokenValue('arti-on', theme))
    const fill = channels(tokenValue('arti', theme))
    expect(contrast(text, fill)).toBeGreaterThanOrEqual(4.5)
    for (const state of ['hover', 'active']) {
      const overlay = overlayOf(state)
      const mixed = mix(channels(tokenValue(overlay.token, theme)), fill, overlay.ratio)
      expect(contrast(text, mixed), state).toBeGreaterThanOrEqual(4.5)
    }
  })

  it('would fail with the darkening overlay of the other modules (control)', () => {
    const text = channels(tokenValue('arti-on', 'light'))
    const fill = channels(tokenValue('arti', 'light'))
    const darkened = mix(channels(tokenValue('pet-visor', 'light')), fill, 0.08)
    expect(contrast(text, darkened)).toBeLessThan(4.5)
  })

  it.each(['light', 'dark'])('keeps the button edge visible on the island (%s theme)', (theme) => {
    expect(contrast(channels(tokenValue('arti', theme)), channels(tokenValue('island', theme)))).toBeGreaterThanOrEqual(3)
  })
})

describe('Arti accents outside the button', () => {
  const pair = (fg, bg, theme) => contrast(channels(tokenValue(fg, theme)), channels(tokenValue(bg, theme)))

  // Text of the accented chip, of the Projeto selector and of the pressed type filter.
  it.each(['light', 'dark'])('writes arti-ink on arti-tint with at least 4.5:1 (%s theme)', (theme) => {
    expect(pair('arti-ink', 'arti-tint', theme)).toBeGreaterThanOrEqual(4.5)
  })

  // Borders, dots and checkbox fill (WCAG 1.4.11).
  it.each(['light', 'dark'])('keeps arti borders at 3:1 or more on the surfaces (%s theme)', (theme) => {
    for (const surface of ['surface', 'surface-2']) {
      expect(pair('arti', surface, theme), surface).toBeGreaterThanOrEqual(3)
    }
  })

  it('never writes text with the raw arti fill color', () => {
    for (const file of [
      '../../modules/artifacts/Artifacts.css', '../../modules/artifacts/ArtifactsScreen.css',
      '../Chip/Chip.css', '../ScopeCombobox/ScopeCombobox.css',
    ]) {
      expect(read(file), file).not.toMatch(/(^|[\s;{])color:\s*var\(--v3-arti(-deep)?\)/m)
    }
  })
})

describe('Arti name in the island', () => {
  it('is written with the generated island-name token', () => {
    expect(islandCss).toMatch(/\.v3-island__name--arti\s*\{\s*color:\s*var\(--v3-island-name-arti\)/)
  })

  it.each(['light', 'dark'])('has at least 4.5:1 on the island (%s theme)', (theme) => {
    const name = /--v3-island-name-arti:\s*(#[0-9a-f]{6})/.exec(tokensCss)[1]
    expect(contrast(channels(name), channels(tokenValue('island', theme)))).toBeGreaterThanOrEqual(4.5)
  })
})
