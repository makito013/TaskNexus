import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const V3_DIR = path.dirname(fileURLToPath(import.meta.url))
const SRC_DIR = path.resolve(V3_DIR, '..', '..')
const PACKAGE_JSON = JSON.parse(
  readFileSync(path.resolve(SRC_DIR, '..', 'package.json'), 'utf8'),
)
const RUNTIME_DEPENDENCIES = Object.keys(PACKAGE_JSON.dependencies)
// Test files inside layouts/v3 may also use the test toolchain.
const TEST_ONLY_PACKAGES = ['vitest', '@testing-library/react', '@testing-library/dom']
// Helpers of the tests that live beside them, without a test name: they may use the test packages too, and no production
// file may import them (checked below). By exact path, so a new one is a decision.
const V3_TEST_HELPERS = ['layouts/v3/modules/chat/chatTestKit.js']
// Directories of src/ that layouts/v3 may reach into (besides itself).
const ALLOWED_SRC_DIRS = ['services', 'hooks', 'utils', 'terminal', 'i18n']
// Test files (never production code) may also use the shared test helpers in
// src/test and the token generator script in frontend/scripts.
const TEST_ONLY_SRC_ENTRIES = ['test', '../scripts']
const FORBIDDEN_SRC_ENTRIES = ['layouts/v2', 'components', 'views', 'features', 'index.css']

const SOURCE_EXTENSIONS = /\.(js|jsx|mjs)$/

function listSourceFiles(dir) {
  const files = []
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry)
    if (statSync(full).isDirectory()) files.push(...listSourceFiles(full))
    else if (SOURCE_EXTENSIONS.test(entry)) files.push(full)
  }
  return files
}

function stripComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
}

// Returns { specifier, dynamic } for every import/export-from/import() in a source.
export function extractImports(source) {
  const code = stripComments(source)
  const found = []
  const staticPattern = /(?:^|[\s;])(?:import|export)\s+(?:[^'"()]*?\s+from\s+)?['"]([^'"]+)['"]/g
  const dynamicPattern = /\bimport\(\s*['"]([^'"]+)['"]\s*\)/g
  for (const match of code.matchAll(staticPattern)) found.push({ specifier: match[1], dynamic: false })
  for (const match of code.matchAll(dynamicPattern)) found.push({ specifier: match[1], dynamic: true })
  return found
}

function toSrcRelative(fromFile, specifier) {
  const resolved = path.resolve(path.dirname(fromFile), specifier)
  return path.relative(SRC_DIR, resolved).split(path.sep).join('/')
}

function isInsideV3(srcRelative) {
  return srcRelative === 'layouts/v3' || srcRelative.startsWith('layouts/v3/')
}

function isTestFile(file) {
  return /\.test\.(js|jsx)$/.test(file)
}

function isTestHelper(file) {
  return V3_TEST_HELPERS.includes(path.relative(SRC_DIR, file).split(path.sep).join('/'))
}

// Violations of the rules for a file that lives inside layouts/v3.
export function violationsForV3File(file, source) {
  const problems = []
  const usesTestPackages = isTestFile(file) || isTestHelper(file)
  for (const { specifier } of extractImports(source)) {
    if (specifier.startsWith('.')) {
      const target = toSrcRelative(file, specifier)
      const forbidden = FORBIDDEN_SRC_ENTRIES.find(
        (entry) => target === entry || target.startsWith(`${entry}/`),
      )
      if (forbidden) {
        problems.push(`${specifier} reaches into forbidden ${forbidden}`)
        continue
      }
      const topDir = target.split('/')[0]
      const testOnly = isTestFile(file)
        && TEST_ONLY_SRC_ENTRIES.some((entry) => target === entry || target.startsWith(`${entry}/`))
      if (!isInsideV3(target) && !ALLOWED_SRC_DIRS.includes(topDir) && !testOnly) {
        problems.push(`${specifier} is outside the allowed directories`)
      }
    } else {
      const packageName = specifier.startsWith('@')
        ? specifier.split('/').slice(0, 2).join('/')
        : specifier.split('/')[0]
      const allowed =
        RUNTIME_DEPENDENCIES.includes(packageName) ||
        (usesTestPackages && TEST_ONLY_PACKAGES.includes(packageName)) ||
        (isTestFile(file) && specifier.startsWith('node:'))
      if (!allowed) problems.push(`${specifier} is not a listed dependency`)
    }
  }
  return problems
}

// src/terminal is the xterm core shared by the V2 TerminalPanel and the V3 chat
// terminal view (sanctioned ADR-08 amendment). It has its own, stricter rule:
// everything V2-specific is injected, never imported.
const TERMINAL_DIR = 'terminal'
const TERMINAL_ALLOWED_SRC_DIRS = [TERMINAL_DIR, 'utils', 'i18n']
const TERMINAL_FORBIDDEN_SRC_ENTRIES = ['components', 'features', 'layouts', 'views', 'services', 'hooks']

function isInsideTerminal(srcRelative) {
  return srcRelative === TERMINAL_DIR || srcRelative.startsWith(`${TERMINAL_DIR}/`)
}

// Violations of the rules for a file that lives inside src/terminal.
export function violationsForTerminalFile(file, source) {
  const problems = []
  for (const { specifier } of extractImports(source)) {
    if (specifier.startsWith('.')) {
      const target = toSrcRelative(file, specifier)
      const forbidden = TERMINAL_FORBIDDEN_SRC_ENTRIES.find(
        (entry) => target === entry || target.startsWith(`${entry}/`),
      )
      if (forbidden) {
        problems.push(`${specifier} reaches into forbidden ${forbidden}`)
        continue
      }
      const topDir = target.split('/')[0]
      const testOnly = isTestFile(file)
        && TEST_ONLY_SRC_ENTRIES.some((entry) => target === entry || target.startsWith(`${entry}/`))
      if (!TERMINAL_ALLOWED_SRC_DIRS.includes(topDir) && !testOnly) {
        problems.push(`${specifier} is outside the allowed directories`)
      }
    } else {
      const packageName = specifier.startsWith('@')
        ? specifier.split('/').slice(0, 2).join('/')
        : specifier.split('/')[0]
      const allowed =
        RUNTIME_DEPENDENCIES.includes(packageName) ||
        (isTestFile(file) && TEST_ONLY_PACKAGES.includes(packageName)) ||
        (isTestFile(file) && specifier.startsWith('node:'))
      if (!allowed) problems.push(`${specifier} is not a listed dependency`)
    }
  }
  return problems
}

const ALL_SOURCE_FILES = listSourceFiles(SRC_DIR)
const V3_FILES = ALL_SOURCE_FILES.filter((file) => isInsideV3(path.relative(SRC_DIR, file).split(path.sep).join('/')))
const TERMINAL_FILES = ALL_SOURCE_FILES.filter((file) => isInsideTerminal(path.relative(SRC_DIR, file).split(path.sep).join('/')))
const OUTSIDE_FILES = ALL_SOURCE_FILES.filter((file) => !V3_FILES.includes(file))

describe('layouts/v3 boundaries', () => {
  it('no file outside layouts/v3 imports layouts/v3 statically', () => {
    const offenders = []
    for (const file of OUTSIDE_FILES) {
      for (const { specifier, dynamic } of extractImports(readFileSync(file, 'utf8'))) {
        if (!specifier.startsWith('.') || dynamic) continue
        if (isInsideV3(toSrcRelative(file, specifier))) offenders.push(`${path.relative(SRC_DIR, file)} -> ${specifier}`)
      }
    }
    expect(offenders).toEqual([])
  })

  it('main.jsx is the only dynamic importer of bootV3', () => {
    const importers = []
    for (const file of ALL_SOURCE_FILES) {
      const dynamicHit = extractImports(readFileSync(file, 'utf8')).some(
        ({ specifier, dynamic }) => dynamic && /(^|\/)bootV3(\.jsx)?$/.test(specifier),
      )
      if (dynamicHit && !isTestFile(file)) importers.push(path.relative(SRC_DIR, file).split(path.sep).join('/'))
    }
    expect(importers).toEqual(['main.jsx'])
  })

  it('files inside layouts/v3 import only react, listed dependencies, layouts/v3, services, hooks, utils and i18n', () => {
    const offenders = []
    for (const file of V3_FILES) {
      for (const problem of violationsForV3File(file, readFileSync(file, 'utf8'))) {
        if (problem.includes('forbidden')) continue
        offenders.push(`${path.relative(SRC_DIR, file)}: ${problem}`)
      }
    }
    expect(offenders).toEqual([])
  })

  it('files inside layouts/v3 never import layouts/v2, components, views, features or index.css', () => {
    const offenders = []
    for (const file of V3_FILES) {
      for (const problem of violationsForV3File(file, readFileSync(file, 'utf8'))) {
        if (problem.includes('forbidden')) offenders.push(`${path.relative(SRC_DIR, file)}: ${problem}`)
      }
    }
    expect(offenders).toEqual([])
  })

  it('lets test files, and only test files, reach the shared test helpers and the generator script', () => {
    const testFile = path.join(V3_DIR, 'Fake.test.js')
    const productionFile = path.join(V3_DIR, 'Fake.jsx')
    const source = [
      "import { stripComments } from '../../test/fixedPositioningScan.js'",
      "import { generateTokensCss } from '../../../scripts/generate-v3-tokens.mjs'",
    ].join(String.fromCharCode(10))
    expect(violationsForV3File(testFile, source)).toEqual([])
    expect(violationsForV3File(productionFile, source)).toEqual([
      '../../test/fixedPositioningScan.js is outside the allowed directories',
      '../../../scripts/generate-v3-tokens.mjs is outside the allowed directories',
    ])
  })

  it('lets a listed test helper use the test packages, and nothing else a production file may not', () => {
    const helper = path.join(SRC_DIR, V3_TEST_HELPERS[0])
    const source = "import { within } from '@testing-library/react'"
    expect(violationsForV3File(helper, source)).toEqual([])
    expect(violationsForV3File(path.join(V3_DIR, 'Fake.jsx'), source)).toEqual(['@testing-library/react is not a listed dependency'])
    expect(violationsForV3File(helper, "import lodash from 'lodash'")).toEqual(['lodash is not a listed dependency'])
  })

  it('only tests import a test helper', () => {
    const importers = []
    for (const file of ALL_SOURCE_FILES.filter((candidate) => !isTestFile(candidate))) {
      for (const { specifier } of extractImports(readFileSync(file, 'utf8'))) {
        if (specifier.startsWith('.') && V3_TEST_HELPERS.includes(toSrcRelative(file, specifier))) {
          importers.push(path.relative(SRC_DIR, file).split(path.sep).join('/'))
        }
      }
    }
    expect(importers).toEqual([])
  })

  it('would flag a forbidden import', () => {
    const file = path.join(V3_DIR, 'Fake.jsx')
    const source = [
      "import { Sidebar } from '../../components/Sidebar.jsx'",
      "import { AppV2 } from '../v2/AppV2.jsx'",
      "import '../../index.css'",
      "import lodash from 'lodash'",
      "import { api } from '../../services/api.js'",
      "import React from 'react'",
    ].join('\n')
    const problems = violationsForV3File(file, source)
    expect(problems).toEqual([
      '../../components/Sidebar.jsx reaches into forbidden components',
      '../v2/AppV2.jsx reaches into forbidden layouts/v2',
      '../../index.css reaches into forbidden index.css',
      'lodash is not a listed dependency',
    ])
  })
})

describe('src/terminal boundaries', () => {
  it('has source files to check', () => {
    expect(TERMINAL_FILES.length).toBeGreaterThan(0)
  })

  it('files inside src/terminal import only react, listed dependencies, terminal, utils and i18n', () => {
    const offenders = []
    for (const file of TERMINAL_FILES) {
      for (const problem of violationsForTerminalFile(file, readFileSync(file, 'utf8'))) {
        offenders.push(`${path.relative(SRC_DIR, file)}: ${problem}`)
      }
    }
    expect(offenders).toEqual([])
  })

  it('resolves the xterm stylesheet import to the listed @xterm/xterm package', () => {
    const file = path.join(SRC_DIR, TERMINAL_DIR, 'Fake.js')
    expect(violationsForTerminalFile(file, "import '@xterm/xterm/css/xterm.css'")).toEqual([])
  })

  it('would flag components, features, layouts, services and hooks imports in production files', () => {
    const file = path.join(SRC_DIR, TERMINAL_DIR, 'Fake.js')
    const source = [
      "import { X } from '../components/X.jsx'",
      "import { api } from '../services/api.js'",
      "import { useY } from '../hooks/useY.js'",
      "import { Z } from '../features/viewer/Z.jsx'",
      "import { App } from '../layouts/v3/AppV3.jsx'",
      "import { clamp } from '../utils/clamp.js'",
      "import { helper } from './helper.js'",
    ].join(String.fromCharCode(10))
    expect(violationsForTerminalFile(file, source)).toEqual([
      '../components/X.jsx reaches into forbidden components',
      '../services/api.js reaches into forbidden services',
      '../hooks/useY.js reaches into forbidden hooks',
      '../features/viewer/Z.jsx reaches into forbidden features',
      '../layouts/v3/AppV3.jsx reaches into forbidden layouts',
    ])
  })

  it('accepts the shared test helpers and the test toolchain only in test files', () => {
    const testFile = path.join(SRC_DIR, TERMINAL_DIR, 'Fake.test.js')
    const productionFile = path.join(SRC_DIR, TERMINAL_DIR, 'Fake.js')
    const source = [
      "import { FakeVisualViewport } from '../test/fakeVisualViewport.js'",
      "import { describe } from 'vitest'",
    ].join(String.fromCharCode(10))
    expect(violationsForTerminalFile(testFile, source)).toEqual([])
    expect(violationsForTerminalFile(productionFile, source)).toEqual([
      '../test/fakeVisualViewport.js is outside the allowed directories',
      'vitest is not a listed dependency',
    ])
  })
})

// src/i18n is a leaf: every area may import it, so it imports nothing of src/. It is also the only door to i18next.
const I18N_DIR = 'i18n'
const I18N_ONLY_PACKAGES = ['i18next', 'react-i18next']

const srcPath = (file) => path.relative(SRC_DIR, file).split(path.sep).join('/')
const isInsideI18n = (srcRelative) => srcRelative.startsWith(`${I18N_DIR}/`)

export function violationsForI18nFile(file, source) {
  return extractImports(source)
    .filter(({ specifier }) => specifier.startsWith('.') && !isInsideI18n(toSrcRelative(file, specifier)))
    .map(({ specifier }) => `${specifier} leaves src/i18n`)
}

describe('src/i18n boundaries', () => {
  it('production files of src/i18n import nothing else of src', () => {
    const files = ALL_SOURCE_FILES.filter((file) => isInsideI18n(srcPath(file)) && !isTestFile(file))
    expect(files.length).toBeGreaterThan(0)
    const offenders = files.flatMap((file) => (
      violationsForI18nFile(file, readFileSync(file, 'utf8')).map((problem) => `${srcPath(file)}: ${problem}`)
    ))
    expect(offenders).toEqual([])
  })

  it('only src/i18n imports i18next and react-i18next', () => {
    const offenders = ALL_SOURCE_FILES.filter((file) => !isInsideI18n(srcPath(file)) && (
      extractImports(readFileSync(file, 'utf8')).some(({ specifier }) => I18N_ONLY_PACKAGES.includes(specifier))
    ))
    expect(offenders.map(srcPath)).toEqual([])
  })

  it('would flag an import that leaves the folder', () => {
    const file = path.join(SRC_DIR, I18N_DIR, 'Fake.js')
    expect(violationsForI18nFile(file, "import { a } from './languages.js'\nimport { b } from '../utils/b.js'")).toEqual([
      '../utils/b.js leaves src/i18n',
    ])
  })
})
