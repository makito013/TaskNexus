// Contrast of the text of the rail badges (WCAG 1.4.3), computed from the tokens the stylesheet names.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const read = (relative) => readFileSync(path.join(here, relative), 'utf8')
const tokens = JSON.parse(read('../../theme/tokens.json')).color.tokens
const css = read('./ModuleRail.css')

const luminance = (hex) => {
  const [r, g, b] = [1, 3, 5].map((at) => {
    const v = parseInt(hex.slice(at, at + 2), 16) / 255
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const contrast = (a, b) => {
  const [low, high] = [luminance(a), luminance(b)].sort((x, y) => x - y)
  return (high + 0.05) / (low + 0.05)
}
const colorOf = (rule, property, theme) => {
  const name = new RegExp(`(?:^|[\\s;])${property}:\\s*var\\(--v3-([\\w-]+)\\)`).exec(rule)[1]
  return tokens.find((token) => token.name === name).value[theme]
}

describe('rail badge contrast', () => {
  it.each(['question', 'error', 'news'].flatMap((kind) => [[kind, 'light'], [kind, 'dark']]))(
    'keeps the %s text at 4.5:1 or more (%s theme)',
    (kind, theme) => {
      const rule = new RegExp(`\\.v3-rail__badge--${kind}\\s*\\{([^}]*)\\}`).exec(css)[1]
      expect(contrast(colorOf(rule, 'color', theme), colorOf(rule, 'background-color', theme))).toBeGreaterThanOrEqual(4.5)
    },
  )
})
