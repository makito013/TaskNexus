import { describe, it, expect, afterEach, vi } from 'vitest'
import {
  BUBBLE_WIDTH, DEFAULT_PLACE, POSITION_KEY, TALK_WIDTH, clampPoint, fitWindow, isDegenerate, movePlace, placeToPoint,
  placeWindow, pointToPlace, readPlace, robotsWidth, toastLift, toastRoom, travelBounds, writePlace,
} from './assistantGeometry.js'

const DESKTOP = { width: 1280, height: 800 }
const PHONE = { width: 375, height: 667 }

afterEach(() => {
  vi.restoreAllMocks()
  window.localStorage.clear()
})

describe('the place of the robot', () => {
  it('keeps 12px from every edge', () => {
    expect(travelBounds(DESKTOP, 60)).toEqual({ minLeft: 12, minTop: 12, maxLeft: 1208, maxTop: 728 })
  })

  it('leaves room for a button of three pets on a 360px phone, window included', () => {
    const viewport = { width: 360, height: 640 }
    const width = robotsWidth(48, 3)
    expect(width).toBe(152)
    const bounds = travelBounds(viewport, 48, width)
    expect(bounds.maxLeft).toBe(360 - 12 - 152)
    const anchor = { point: { left: bounds.maxLeft, top: bounds.maxTop }, size: 48, anchorWidth: width }
    const fit = fitWindow({ ...anchor, viewport, wantedWidth: BUBBLE_WIDTH })
    const place = placeWindow({ ...anchor, viewport, fit, height: 120 })
    expect(place.left).toBeGreaterThanOrEqual(8)
    expect(place.left + fit.width).toBeLessThanOrEqual(352)
    expect(place.top + 120).toBeLessThanOrEqual(bounds.maxTop)
  })

  it('stays exactly where it was dropped, with no snapping near a corner', () => {
    const bounds = travelBounds(DESKTOP, 60)
    for (const point of [{ left: 20, top: 25 }, { left: 1190, top: 715 }, { left: 601, top: 333 }]) {
      const back = placeToPoint(pointToPlace(point, bounds), bounds)
      expect(back.left).toBeCloseTo(point.left)
      expect(back.top).toBeCloseTo(point.top)
    }
  })

  it('keeps the same fraction, whole on the screen, after a resize', () => {
    const place = pointToPlace({ left: 1208, top: 370 }, travelBounds(DESKTOP, 60))
    expect(place).toEqual({ x: 1, y: 0.5 })
    const bounds = travelBounds(PHONE, 48)
    expect(placeToPoint(place, bounds)).toEqual({ left: 315, top: 309.5 })
  })

  it('never leaves the screen, and says when the screen is smaller than the robot', () => {
    const bounds = travelBounds(DESKTOP, 60)
    expect(clampPoint({ left: -50, top: 9000 }, bounds)).toEqual({ left: 12, top: 728 })
    expect(isDegenerate(bounds)).toBe(false)
    expect(isDegenerate(travelBounds({ width: 60, height: 800 }, 60))).toBe(true)
    expect(placeToPoint(DEFAULT_PLACE, travelBounds({ width: 40, height: 40 }, 60))).toEqual({ left: 12, top: 12 })
  })

  it('moves by steps and stops at the edges', () => {
    expect(movePlace({ x: 0.5, y: 0.5 }, [1, 0])).toEqual({ x: 0.55, y: 0.5 })
    expect(movePlace({ x: 0.98, y: 0.02 }, [1, -1])).toEqual({ x: 1, y: 0 })
  })
})

describe('the saved place', () => {
  it('comes back as it was written', () => {
    writePlace({ x: 0.25, y: 0.75 })
    expect(readPlace()).toEqual({ x: 0.25, y: 0.75 })
  })

  it.each([
    'nope', 'null', '[]', '{"v":1,"x":0.5}', '{"v":1,"x":"0.5","y":0.5}', '{"v":1,"x":2,"y":0.5}', '{"v":1,"x":0.5,"y":-1}',
    '{"v":2,"x":0.5,"y":0.5}',
  ])('is dropped when it is not valid: %s', (raw) => {
    window.localStorage.setItem(POSITION_KEY, raw)
    expect(readPlace()).toBeNull()
  })

  it('does not break when the storage is refused', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('denied') })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('denied') })
    expect(() => writePlace({ x: 0, y: 0 })).not.toThrow()
    expect(readPlace()).toBeNull()
  })
})

describe('the window of the robot', () => {
  const layout = (point, viewport, { size = 60, wantedWidth = BUBBLE_WIDTH, height = 150 } = {}) => {
    const fit = fitWindow({ point, size, viewport, wantedWidth })
    const drawn = Math.min(height, fit.maxHeight)
    return { ...fit, height: drawn, ...placeWindow({ point, size, viewport, fit, height: drawn }) }
  }

  it('opens to the side with room in the four quadrants', () => {
    expect(layout({ left: 12, top: 12 }, DESKTOP)).toMatchObject({ left: 84, top: 12 })
    expect(layout({ left: 1208, top: 12 }, DESKTOP)).toMatchObject({ left: 876, top: 12 })
    expect(layout({ left: 12, top: 728 }, DESKTOP)).toMatchObject({ left: 84, top: 638 })
    expect(layout({ left: 1208, top: 728 }, DESKTOP)).toMatchObject({ left: 876, top: 638 })
  })

  it('goes above or below when no side is wide enough', () => {
    const small = { width: 320, height: 568 }
    expect(layout({ left: 130, top: 400 }, small, { size: 48 })).toMatchObject({ beside: false, top: 238 })
    expect(layout({ left: 130, top: 100 }, small, { size: 48 })).toMatchObject({ beside: false, top: 160 })
  })

  it.each([DESKTOP, PHONE, { width: 320, height: 568 }, { width: 667, height: 320 }])('is always whole on the screen: %o', (viewport) => {
    const size = 48
    const bounds = travelBounds(viewport, size)
    for (const x of [0, 0.3, 0.5, 0.7, 1]) {
      for (const y of [0, 0.3, 0.5, 0.7, 1]) {
        const box = layout(placeToPoint({ x, y }, bounds), viewport, { size, wantedWidth: TALK_WIDTH, height: 2000 })
        expect(box.left).toBeGreaterThanOrEqual(8)
        expect(box.top).toBeGreaterThanOrEqual(8)
        expect(box.left + box.width).toBeLessThanOrEqual(viewport.width - 8)
        expect(box.top + box.height).toBeLessThanOrEqual(viewport.height - 8)
      }
    }
  })
})

describe('the room for the toasts', () => {
  const robot = (left, top) => ({ left, top, width: 60, height: 60 })

  it('is needed only when the assistant stands in the lower right corner', () => {
    expect(toastLift([robot(1208, 700)], DESKTOP)).toBe(100)
    expect(toastLift([robot(12, 700)], DESKTOP)).toBe(0)
    expect(toastLift([robot(1208, 12)], DESKTOP)).toBe(0)
    expect(toastLift([], DESKTOP)).toBe(0)
  })

  it('clears the window above the robot too, up to half the screen', () => {
    expect(toastLift([{ left: 900, top: 480, width: 320, height: 150 }, robot(1208, 700)], DESKTOP)).toBe(320)
    expect(toastLift([{ left: 850, top: 100, width: 360, height: 660 }], DESKTOP)).toBe(400)
  })
})

describe('how tall the toasts may get', () => {
  const robot = (left, top) => ({ left, top, width: 60, height: 60 })

  it('stops below the assistant that stands above them', () => {
    expect(toastRoom([robot(1208, 400)], DESKTOP, 0)).toBe(332)
    expect(toastRoom([robot(1208, 100), robot(1208, 400)], DESKTOP, 0)).toBe(332)
  })

  it('has no limit when the assistant is beside, below or not there', () => {
    expect(toastRoom([robot(12, 400)], DESKTOP, 0)).toBeNull()
    expect(toastRoom([robot(1208, 700)], DESKTOP, 100)).toBeNull()
    expect(toastRoom([], DESKTOP, 0)).toBeNull()
  })

  it('has no limit when it would not leave one notice readable (a low screen)', () => {
    expect(toastRoom([robot(728, 101)], { width: 800, height: 360 }, 180)).toBeNull()
    expect(toastRoom([robot(1208, 281)], { width: 1280, height: 720 }, 360)).toBeNull()
  })
})
