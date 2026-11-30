import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const MAIN_SOURCE = readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), 'main.jsx'),
  'utf8',
)

// Strips block and line comments so prose in comments never counts as code.
function stripComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
}

// Contract: the default build holds V3 and V2, each as its own lazy chunk, and
// the layout is picked at run time from the tab's choice. A build-time switch
// (import.meta.env.MODE) would drop one of them from the default build again.
function hasBuildTimeSwitch(source) {
  return /import\.meta\.env\b/.test(stripComments(source))
}

function importsStatically(source, moduleName) {
  return stripComments(source)
    .split('\n')
    .some((line) => new RegExp(`^\\s*(import|export)\\b[^(]*${moduleName}`).test(line))
}

function importsDynamically(source, specifier) {
  const escaped = specifier.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`import\\(\\s*'${escaped}'\\s*\\)`).test(stripComments(source))
}

describe('main.jsx layout boot', () => {
  it('picks the layout at run time, never through a build-time mode switch', () => {
    expect(hasBuildTimeSwitch(MAIN_SOURCE)).toBe(false)
    expect(stripComments(MAIN_SOURCE)).toMatch(/layout:\s*readLayoutChoice\(\)/)
  })

  it('reaches bootV3 and bootV2 only through dynamic imports', () => {
    expect(importsStatically(MAIN_SOURCE, 'bootV3')).toBe(false)
    expect(importsStatically(MAIN_SOURCE, 'bootV2')).toBe(false)
    expect(importsDynamically(MAIN_SOURCE, './layouts/v3/bootV3.jsx')).toBe(true)
    expect(importsDynamically(MAIN_SOURCE, './boot/bootV2.jsx')).toBe(true)
  })

  it('would flag a build-time switch and a static import of either layout', () => {
    expect(hasBuildTimeSwitch("const loadV3 = import.meta.env.MODE === 'v3' ? () => import('./layouts/v3/bootV3.jsx') : null")).toBe(true)
    expect(importsStatically("import { bootV3 } from './layouts/v3/bootV3.jsx'", 'bootV3')).toBe(true)
    expect(importsStatically("import { bootV2 } from './boot/bootV2.jsx'", 'bootV2')).toBe(true)
    expect(importsDynamically("const load = () => import('./boot/other.jsx')", './boot/bootV2.jsx')).toBe(false)
  })
})
