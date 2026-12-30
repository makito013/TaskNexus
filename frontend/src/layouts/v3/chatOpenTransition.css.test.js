// `transform` on an element of the page creates a containing block and shifts every `position: fixed` descendant
// (fixedPositioningInvariantV3.test.js). That guard skips @keyframes, and this stylesheet moves things with them: here
// they are only accepted when every rule that uses them paints a ::view-transition-* picture.
import { readdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  FORBIDDEN_PROPERTIES,
  declaredPropertyNames,
  readSourceRelativeTo,
  stripComments,
  stripKeyframes,
} from '../../test/fixedPositioningScan.js'

const STYLESHEET = './chatOpenTransition.css'

// { name, forbidden } of each @keyframes: the forbidden properties its steps declare.
function keyframesOf(css) {
  const clean = stripComments(css)
  return [...clean.matchAll(/@keyframes\s+([\w-]+)/g)].map((match, index, all) => {
    const own = clean.slice(match.index, all[index + 1]?.index)
    const block = own.slice(0, own.length - stripKeyframes(own).length)
    const steps = block.slice(block.indexOf('{') + 1)
    return { name: match[1], forbidden: declaredPropertyNames(steps).filter((name) => FORBIDDEN_PROPERTIES.has(name)) }
  })
}

// [selector, body] of each plain rule.
const rulesOf = (css) => [...stripKeyframes(stripComments(css)).matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selector, body]) => [selector.trim(), body])

const uses = (body, name) => new RegExp(`animation(-name)?\\s*:[^;]*(?<![\\w-])${name}(?![\\w-])`).test(body)

function offendersIn(css) {
  const moving = keyframesOf(css).filter(({ forbidden }) => forbidden.length > 0)
  return rulesOf(css).flatMap(([selector, body]) => moving
    .filter(({ name }) => uses(body, name))
    .filter(() => !selector.split(',').every((part) => part.includes('::view-transition-')))
    .map(({ name }) => `${selector} uses ${name}`))
}

const PROPERTIES_ALLOWED = ['transform']

describe('the keyframes of the opening transition', () => {
  const css = readSourceRelativeTo(import.meta.url, STYLESHEET)

  it('move only the pictures of the transition', () => {
    expect(keyframesOf(css).filter(({ forbidden }) => forbidden.length > 0).length).toBeGreaterThan(0)
    expect(offendersIn(css)).toEqual([])
  })

  it('declare no containing-block-creating property but transform', () => {
    const others = keyframesOf(css).flatMap(({ name, forbidden }) => forbidden
      .filter((property) => !PROPERTIES_ALLOWED.includes(property)).map((property) => `${name}: ${property}`))
    expect(others).toEqual([])
  })

  it('are used by no other stylesheet of the v3', () => {
    const names = keyframesOf(css).map(({ name }) => name)
    const root = dirname(fileURLToPath(import.meta.url))
    const others = readdirSync(root, { recursive: true }).map((file) => String(file).replaceAll('\\', '/'))
      .filter((file) => file.endsWith('.css') && `./${file}` !== STYLESHEET)
    expect(others.length).toBeGreaterThan(0)
    const users = others.filter((file) => {
      const source = readSourceRelativeTo(import.meta.url, `./${file}`)
      return names.some((name) => source.includes(name))
    })
    expect(users).toEqual([])
  })

  it('the guard finds a moving keyframe on an element of the page, alone or beside a picture', () => {
    const slide = '@keyframes slide { from { transform: translateX(10px); } }'
    const fade = '@keyframes fade { from { opacity: 0; } }'
    expect(offendersIn(`${slide} .panel { animation: slide 1s; }`)).toEqual(['.panel uses slide'])
    expect(offendersIn(`${fade} ${slide} .panel { animation-name: slide; }`)).toEqual(['.panel uses slide'])
    expect(offendersIn(`${slide} ::view-transition-old(x), .panel { animation: slide 1s; }`)).toHaveLength(1)
    expect(offendersIn(`${slide} ::view-transition-old(x) { animation: slide 1s; }`)).toEqual([])
    expect(offendersIn(`${fade} ${slide} .panel { animation: fade 1s; }`)).toEqual([])
  })
})
