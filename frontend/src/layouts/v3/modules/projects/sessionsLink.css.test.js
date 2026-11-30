// Two things, both read from the sources (jsdom applies no CSS):
//  1. the title of a session in the Sessões tab (`.v3-sessions__link`) is drawn with DS tokens, not with
//     the browser's link blue (unreadable on the dark theme): ink colour, accent + underline on hover;
//  2. no `<a>` of the V3 can fall back to the browser's link colour: every `<a>` in a non-test .jsx of the V3
//     carries a class, and one of its classes has a rule with `color` in a V3 stylesheet. An `<a>` with no
//     class is refused too: that is exactly the defect of the card.
// Links inside rendered markdown (dangerouslySetInnerHTML) are not JSX: their colour is theme/prose.css.
import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const V3_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

function walk(dir, extension) {
  const files = []
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry)
    if (statSync(full).isDirectory()) files.push(...walk(full, extension))
    else if (extension.test(entry)) files.push(full)
  }
  return files
}

const stripCssComments = (source) => source.replace(/\/\*[\s\S]*?\*\//g, '')
const relative = (file) => path.relative(V3_ROOT, file).split(path.sep).join('/')

// [{ selector, body }] of every plain rule (the ones inside @media included; the @media wrapper itself
// holds a nested block, so it never matches the innermost pattern).
function cssRules(source) {
  return [...stripCssComments(source).matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .map((match) => ({ selector: match[1].trim(), body: match[2] }))
}

// Does a stylesheet rule set the BASE colour of `.className`? Only a plain compound selector counts (`.a` or
// `.a.b`): a rule that only applies on hover/focus, inside another element (`.parent .a`) or on an attribute
// (`.a[aria-disabled]`) does not colour the link by itself.
const PLAIN_COMPOUND = /^(?:\.[\w-]+)+$/

export function hasColorRuleFor(rules, className) {
  return rules.some(({ selector, body }) => selector.split(',').some((part) => {
    const trimmed = part.trim()
    return PLAIN_COMPOUND.test(trimmed)
      && trimmed.split('.').includes(className)
      && /(?:^|[;\s])color\s*:/.test(body)
  }))
}

// The opening tag of every `<a ...>` in a JSX source: scanned by hand, because an attribute can hold `=>` or `>`.
function anchorTags(source) {
  const tags = []
  for (const match of source.matchAll(/<a(?=[\s>])/g)) {
    let depth = 0
    let quote = null
    let end = match.index + 2
    for (; end < source.length; end += 1) {
      const char = source[end]
      if (quote) {
        if (char === quote) quote = null
      } else if (char === '"' || char === "'" || (char === '`' && depth > 0)) quote = char
      else if (char === '{') depth += 1
      else if (char === '}') depth -= 1
      else if (char === '>' && depth === 0) break
    }
    tags.push(source.slice(match.index, end + 1))
  }
  return tags
}

// The classes an `<a>` carries: a literal className="..." or className={identifier} where the identifier is a
// const of the same file holding a string/template (its static text, up to the first `${`, is what counts).
function classesOf(tag, source) {
  const literal = tag.match(/className\s*=\s*"([^"]*)"/)
  if (literal) return literal[1].split(/\s+/).filter(Boolean)
  const reference = tag.match(/className\s*=\s*\{\s*(\w+)\s*\}/)
  if (reference) {
    const declaration = source.match(new RegExp(`const\\s+${reference[1]}\\s*=\\s*([\`'"])([^]*?)\\1`))
    if (declaration) return declaration[2].split('${')[0].split(/\s+/).filter(Boolean)
  }
  return []
}

// Problems of one JSX source against the rules of the stylesheets.
export function scanAnchors(file, source, rules) {
  const problems = []
  for (const tag of anchorTags(source)) {
    const classes = classesOf(tag, source)
    if (classes.length === 0) {
      problems.push(`${file}: an <a> with no class (it would take the browser's link colour)`)
    } else if (!classes.some((name) => hasColorRuleFor(rules, name))) {
      problems.push(`${file}: <a className="${classes.join(' ')}"> has no class with a colour rule`)
    }
  }
  return problems
}

const SHEETS = walk(V3_ROOT, /\.css$/)
const ALL_RULES = SHEETS.flatMap((file) => cssRules(readFileSync(file, 'utf8')))
const SCREEN_RULES = cssRules(readFileSync(path.join(V3_ROOT, 'modules/projects/ProjectsScreen.css'), 'utf8'))
const JSX_SOURCES = walk(V3_ROOT, /\.jsx$/).filter((file) => !/\.test\.jsx$/.test(file))

describe('the title of a session (.v3-sessions__link)', () => {
  const rule = (selector) => SCREEN_RULES.find((entry) => entry.selector === selector)

  it('has a base rule with the ink colour, weight 600, no underline and a token radius', () => {
    const base = rule('.v3-sessions__link')
    expect(base, 'the rule exists').toBeTruthy()
    expect(base.body).toMatch(/color:\s*var\(--v3-ink\)/)
    expect(base.body).toMatch(/font-weight:\s*600/)
    expect(base.body).toMatch(/text-decoration:\s*none/)
    expect(base.body).toMatch(/border-radius:\s*var\(--v3-radius-sm\)/)
  })

  it('turns to the Kan accent and underlines on hover', () => {
    const hover = rule('.v3-sessions__link:hover')
    expect(hover, 'the hover rule exists').toBeTruthy()
    expect(hover.body).toMatch(/color:\s*var\(--v3-kan-ink\)/)
    expect(hover.body).toMatch(/text-decoration:\s*underline/)
  })

  it('leaves the focus ring to the global one (no outline override on the link)', () => {
    const own = SCREEN_RULES.filter((entry) => entry.selector.includes('.v3-sessions__link'))
    for (const entry of own) expect(entry.body, entry.selector).not.toMatch(/outline/)
  })

  it('does not fix a colour on the <b> inside it (the bold text inherits the link colour)', () => {
    const bold = SCREEN_RULES.filter((entry) => entry.selector.includes('.v3-sessions__cell-title b'))
    for (const entry of bold) expect(entry.body).not.toMatch(/(?:^|[;\s])color\s*:/)
  })

  it('still renders an href (open in a new tab keeps working)', () => {
    const source = readFileSync(path.join(V3_ROOT, 'modules/projects/SessionList.jsx'), 'utf8')
    expect(source).toMatch(/<a href=\{chatPath\(row\.key\)\} className="v3-sessions__link"/)
  })
})

describe('every <a> of the V3 has a colour', () => {
  it('walks the real sources and stylesheets (positive control)', () => {
    expect(SHEETS.length).toBeGreaterThan(10)
    expect(JSX_SOURCES.map(relative)).toEqual(expect.arrayContaining(['modules/projects/SessionList.jsx', 'modules/chat/ChatList.jsx']))
    expect(JSX_SOURCES.flatMap((file) => anchorTags(readFileSync(file, 'utf8'))).length).toBeGreaterThan(8)
  })

  it.each(JSX_SOURCES.map((file) => [relative(file), file]))('%s: no <a> falls back to the browser link colour', (name, file) => {
    expect(scanAnchors(name, readFileSync(file, 'utf8'), ALL_RULES)).toEqual([])
  })

  describe('fixtures prove the detector goes red', () => {
    const rules = cssRules('.has-colour { color: var(--v3-ink); } .only-hover:hover { color: red; } .no-colour { padding: 0; }')

    it('goes red for an <a> with no className', () => {
      expect(scanAnchors('A.jsx', '<a href="/x">x</a>', rules).join('\n')).toMatch(/no class/)
    })
    it('goes red for a class without a colour rule', () => {
      expect(scanAnchors('A.jsx', '<a className="no-colour" href="/x">x</a>', rules).join('\n')).toMatch(/no-colour/)
    })
    it('goes red for a class that only has a hover colour', () => {
      expect(scanAnchors('A.jsx', '<a className="only-hover" href="/x">x</a>', rules)).not.toEqual([])
    })
    it('goes red for a class nobody styles', () => {
      expect(scanAnchors('A.jsx', '<a className="ghost" href="/x">x</a>', rules)).not.toEqual([])
    })
    it('goes red for an <a> whose attribute holds an arrow function and no class', () => {
      expect(scanAnchors('A.jsx', '<a href="/x" onClick={(event) => open(event)}>x</a>', rules)).not.toEqual([])
    })
    it('goes green when one of the classes has a colour rule, literal or from a const template', () => {
      expect(scanAnchors('A.jsx', '<a className="v3-button has-colour" href="/x">x</a>', rules)).toEqual([])
      const source = 'const cls = `has-colour${tone ? " x" : ""}`\nreturn <a className={cls} href="/x" onClick={() => go()}>x</a>'
      expect(scanAnchors('A.jsx', source, rules)).toEqual([])
    })
  })
})
