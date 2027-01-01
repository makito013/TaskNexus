import { describe, it, expect, afterEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import Pet from './Pet.jsx'
import { PET_IDS, PET_NAMES } from './petShapes.js'
import { PET_STATES, STATE_LABELS, STATE_MOTION } from './petStates.js'

const originalMatchMedia = window.matchMedia

function preferReducedMotion() {
  window.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} })
}

afterEach(() => {
  if (originalMatchMedia) window.matchMedia = originalMatchMedia
  else delete window.matchMedia
})

const smilElements = (container) => container.querySelectorAll('animate, animateTransform')

const ALL_PETS_AND_STATES = PET_IDS.flatMap((pet) => PET_STATES.map((state) => [pet, state]))

describe('Pet', () => {
  it.each(ALL_PETS_AND_STATES)('renders role img with name and state label for %s in %s', (pet, state) => {
    render(<Pet pet={pet} state={state} />)
    const svg = screen.getByRole('img')
    expect(svg.getAttribute('aria-label')).toBe(`${PET_NAMES[pet]} ${STATE_LABELS[state]}`)
    expect(svg.getAttribute('class')).toContain(`v3-pet v3-pet--${pet} v3-pet--${state}`)
    expect(svg.getAttribute('viewBox')).toBe('0 0 48 48')
  })

  it.each(['doubt', 'error', 'happy'])('draws its own static face in %s on the rail', (state) => {
    const face = (petState) => render(<Pet pet="volt" state={petState} size="nav" decorative />).container
    const drawn = face(state)
    expect(drawn.querySelector('.v3-pet__led').innerHTML).not.toBe(face('idle').querySelector('.v3-pet__led').innerHTML)
    expect(drawn.querySelector('.v3-pet__led').childElementCount).toBe(2)
    expect(smilElements(drawn)).toHaveLength(0)
  })

  it('tilts the body only in doubt', () => {
    const tilt = (state) => render(<Pet pet="kan" state={state} size="nav" decorative />).container.querySelector('.v3-pet__tilt')
    expect(tilt('doubt').getAttribute('transform')).toBe('rotate(-7 24 30)')
    expect(tilt('happy').hasAttribute('transform')).toBe(false)
  })

  it('moves in its own way in doubt, error and happy, with matching key times', () => {
    const moves = ['idle', 'doubt', 'error', 'happy'].map((state) => STATE_MOTION[state].bob.values)
    expect(new Set(moves).size).toBe(4)
    for (const { bob, shadow } of Object.values(STATE_MOTION)) {
      for (const motion of [bob, shadow]) {
        if (motion.keyTimes) expect(motion.values.split(';')).toHaveLength(motion.keyTimes.split(';').length)
      }
    }
    const { container } = render(<Pet pet="kan" state="doubt" decorative />)
    expect(container.querySelector('.v3-pet__tilt animateTransform[type="rotate"]')).not.toBeNull()
  })

  it('names the example states in pt-BR', () => {
    render(<Pet pet="tiq" state="alert" />)
    expect(screen.getByRole('img', { name: 'Tiq em alerta' })).toBeTruthy()
  })

  it('renders aria-hidden without role when decorative', () => {
    const { container } = render(<Pet pet="fin" state="sleeping" decorative />)
    const svg = container.querySelector('svg')
    expect(svg.getAttribute('aria-hidden')).toBe('true')
    expect(svg.hasAttribute('role')).toBe(false)
    expect(svg.hasAttribute('aria-label')).toBe(false)
  })

  it('draws the Arti with its sheet and ears from the arti tokens only', () => {
    expect(PET_NAMES.arti).toBe('Arti')
    const { container } = render(<Pet pet="arti" decorative />)
    const fills = [...container.querySelectorAll('svg > g path, svg > g rect, svg path, svg rect')].map((node) => node.getAttribute('fill'))
    expect(fills).toEqual(expect.arrayContaining(['var(--v3-arti-deep)', 'var(--v3-arti)']))
    expect(container.querySelectorAll('rect[fill="var(--v3-arti-deep)"]')).toHaveLength(2)
  })

  it('draws the Volt hexagon with its bolt antenna behind the body, in the seven-pet set', () => {
    expect(PET_IDS).toEqual(['bit', 'tiq', 'fin', 'kan', 'navi', 'arti', 'volt'])
    expect(PET_NAMES.volt).toBe('Volt')
    const { container } = render(<Pet pet="volt" decorative />)
    const paths = [...container.querySelectorAll('path')]
    const bolt = paths.findIndex((node) => node.getAttribute('d') === 'M28 2 18 11h5l-2 7 11-11h-6z')
    const body = paths.findIndex((node) => node.getAttribute('d').startsWith('M14 13h20'))
    expect(bolt).toBeGreaterThanOrEqual(0)
    expect(body).toBeGreaterThan(bolt)
    expect(paths[bolt].getAttribute('fill')).toBe('var(--v3-volt)')
    expect(paths[body].getAttribute('fill')).toBe('var(--v3-volt)')
  })

  it('draws the full Volt body and visor', () => {
    const { container } = render(<Pet pet="volt" decorative />)
    const body = [...container.querySelectorAll('path')].find((node) => node.getAttribute('d').startsWith('M14 13h20'))
    expect(body.getAttribute('d')).toBe(
      'M14 13h20a4 4 0 0 1 3.5 2l6 11a4 4 0 0 1 0 4l-6 11a4 4 0 0 1-3.5 2H14a4 4 0 0 1-3.5-2l-6-11a4 4 0 0 1 0-4l6-11a4 4 0 0 1 3.5-2z',
    )
    const visor = container.querySelector('rect[fill="var(--v3-pet-visor)"]')
    const geometry = ['x', 'y', 'width', 'height', 'rx'].map((name) => visor.getAttribute(name))
    expect(geometry).toEqual(['12', '20', '24', '11', '5.5'])
  })

  it('bobs the idle side Volt every 2.9s and blinks it every 4.4s', () => {
    const { container } = render(<Pet pet="volt" size="side" />)
    const durationOf = (selector) => container.querySelector(selector).getAttribute('dur')
    expect(durationOf('animateTransform[type="translate"]')).toBe('2.9s')
    expect(durationOf('ellipse animate[attributeName="rx"]')).toBe('2.9s')
    expect(durationOf('.v3-pet__led animate[attributeName="height"]')).toBe('4.4s')
    expect(durationOf('.v3-pet__led animate[attributeName="y"]')).toBe('4.4s')
  })

  it('maps front, side and nav sizes to 60, 40 and 34', () => {
    const sizes = ['front', 'side', 'nav'].map((size) => {
      const { container, unmount } = render(<Pet pet="bit" size={size} />)
      const svg = container.querySelector('svg')
      const result = [svg.getAttribute('width'), svg.getAttribute('height')]
      unmount()
      return result
    })
    expect(sizes).toEqual([['60', '60'], ['40', '40'], ['34', '34']])
  })

  it('accepts a number of pixels as size', () => {
    const { container } = render(<Pet pet="kan" size={96} />)
    expect(container.querySelector('svg').getAttribute('width')).toBe('96')
  })

  it('uses only token custom properties for fill and stroke', () => {
    for (const [pet, state] of ALL_PETS_AND_STATES) {
      const { container, unmount } = render(<Pet pet={pet} state={state} />)
      for (const element of container.querySelectorAll('[fill], [stroke]')) {
        for (const attribute of ['fill', 'stroke']) {
          const value = element.getAttribute(attribute)
          if (value === null || value === 'none') continue
          expect(value, `${pet}/${state} ${attribute}`).toMatch(/^var\(--v3-[a-z-]+\)$/)
        }
      }
      unmount()
    }
  })

  it('renders SMIL elements when motion is allowed', () => {
    const { container } = render(<Pet pet="tiq" state="idle" />)
    expect(smilElements(container).length).toBeGreaterThan(0)
    expect(container.querySelector('animateTransform[type="translate"]')).not.toBeNull()
  })

  it('omits every SMIL element when reduced motion is preferred', () => {
    preferReducedMotion()
    for (const state of PET_STATES) {
      const { container, unmount } = render(<Pet pet="navi" state={state} />)
      expect(smilElements(container).length, state).toBe(0)
      unmount()
    }
  })

  it('draws the shadow at rx 11 when motion is reduced', () => {
    preferReducedMotion()
    const { container } = render(<Pet pet="fin" />)
    expect(container.querySelector('ellipse').getAttribute('rx')).toBe('11')
  })

  it('nav size never renders SMIL elements or the shadow', () => {
    for (const state of PET_STATES) {
      const { container, unmount } = render(<Pet pet="tiq" state={state} size="nav" decorative />)
      expect(smilElements(container).length, state).toBe(0)
      expect(container.querySelector('ellipse'), state).toBeNull()
      unmount()
    }
  })

  it('alert renders the ring only when motion is allowed', () => {
    const { container, unmount } = render(<Pet pet="tiq" state="alert" />)
    expect(container.querySelector('circle[stroke="var(--v3-fin)"]')).not.toBeNull()
    unmount()
    preferReducedMotion()
    const reduced = render(<Pet pet="tiq" state="alert" />)
    expect(reduced.container.querySelector('circle[stroke="var(--v3-fin)"]')).toBeNull()
  })

  it('sleeping renders the zzz dots with a delayed second dot', () => {
    const { container } = render(<Pet pet="kan" state="sleeping" />)
    const dots = [...container.querySelectorAll('svg > circle')]
    expect(dots).toHaveLength(2)
    const delays = dots.map((dot) => dot.querySelector('animate[attributeName="cy"]').getAttribute('begin'))
    expect(delays).toEqual([null, '1.2s'])
  })

  it('keeps the expression and stops every movement when it is still', () => {
    const { container } = render(<Pet pet="tiq" state="alert" still />)
    expect(smilElements(container)).toHaveLength(0)
    expect(screen.getByRole('img', { name: 'Tiq em alerta' })).toBeTruthy()
  })

  it('sleeping shows no zzz dots when motion is reduced', () => {
    preferReducedMotion()
    const { container } = render(<Pet pet="kan" state="sleeping" />)
    expect(container.querySelectorAll('svg > circle')).toHaveLength(0)
  })

  it('thinking renders the rotate group', () => {
    const { container } = render(<Pet pet="bit" state="thinking" />)
    expect(container.querySelector('.v3-pet__tilt animateTransform[type="rotate"]')).not.toBeNull()
  })

  it('only thinking tilts', () => {
    const { container } = render(<Pet pet="bit" state="talking" />)
    expect(container.querySelector('animateTransform[type="rotate"]')).toBeNull()
  })

  it('remounts the LED group when the state changes', () => {
    const { container, rerender } = render(<Pet pet="tiq" state="idle" />)
    const before = container.querySelector('.v3-pet__led')
    rerender(<Pet pet="tiq" state="talking" />)
    const after = container.querySelector('.v3-pet__led')
    expect(after).not.toBe(before)
    expect(before.isConnected).toBe(false)
  })

  it('keeps the LED group when only the pet props other than state change', () => {
    const { container, rerender } = render(<Pet pet="tiq" state="idle" size="front" />)
    const before = container.querySelector('.v3-pet__led')
    rerender(<Pet pet="tiq" state="idle" size="side" />)
    expect(container.querySelector('.v3-pet__led')).toBe(before)
  })

  it('side idle pets breathe out of sync', () => {
    const durations = PET_IDS.map((pet) => {
      const { container, unmount } = render(<Pet pet={pet} size="side" />)
      const dur = container.querySelector('animateTransform').getAttribute('dur')
      unmount()
      return dur
    })
    expect(new Set(durations).size).toBe(PET_IDS.length - 0)
  })
})
