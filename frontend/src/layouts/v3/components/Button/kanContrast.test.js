// Contrast of the Kan module button (WCAG 1.4.3), computed from the tokens and the stylesheet.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const read = (relative) => readFileSync(path.join(here, relative), 'utf8')
const themeTokens = JSON.parse(read('../../theme/tokens.json')).color.tokens
const designTokens = JSON.parse(read('../../../../../../design/system/tokens.json')).color.tokens
const css = read('./Button.css')

const tokenValue = (name, theme) => themeTokens.find((token) => token.name === name).value[theme]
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
  const rule = new RegExp(`\\.v3-button--module-kan:${state}\\s*\\{[^}]*var\\(--v3-([\\w-]+)\\)\\s+(\\d+)%`).exec(css)
  return { token: rule[1], ratio: Number(rule[2]) / 100 }
}

describe('Kan module button contrast', () => {
  it('uses the kan-on text token', () => {
    expect(css).toMatch(/\.v3-button--module-kan\s*\{[^}]*--v3-button-fg:\s*var\(--v3-kan-on\)/)
  })

  it.each(['light', 'dark'])('keeps at least 4.5:1 at rest, hover and pressed (%s theme)', (theme) => {
    const text = channels(tokenValue('kan-on', theme))
    const fill = channels(tokenValue('kan', theme))
    expect(contrast(text, fill)).toBeGreaterThanOrEqual(4.5)
    for (const state of ['hover', 'active']) {
      const overlay = overlayOf(state)
      const mixed = mix(channels(tokenValue(overlay.token, theme)), fill, overlay.ratio)
      expect(contrast(text, mixed), state).toBeGreaterThanOrEqual(4.5)
    }
  })

  it.each(['light', 'dark'])('keeps the button edge visible on the island (%s theme)', (theme) => {
    expect(contrast(channels(tokenValue('kan', theme)), channels(tokenValue('island', theme)))).toBeGreaterThanOrEqual(3)
  })

  it('has the same kan-on value in the design system tokens', () => {
    const find = (tokens) => tokens.find((token) => token.name === 'kan-on')
    expect(find(designTokens).value).toEqual(find(themeTokens).value)
  })
})
