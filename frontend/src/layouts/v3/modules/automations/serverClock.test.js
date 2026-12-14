import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  deviceSkewSeconds, formatServerClock, formatServerWhen, noteServerNow, noteServerZone, resetServerClock, serverNow, skewSentence,
} from './serverClock.js'

afterEach(() => {
  resetServerClock()
  vi.useRealTimers()
})

describe('serverClock', () => {
  it('treats a gap under two seconds as zero', () => {
    noteServerNow(Date.now() / 1000 + 1)
    expect(deviceSkewSeconds()).toBe(0)
  })

  it('follows the last noted server time when the device clock is two hours ahead', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-14T14:00:00Z'))
    noteServerNow(new Date('2026-12-14T12:00:00Z').getTime() / 1000)
    expect(Math.round(serverNow())).toBe(new Date('2026-12-14T12:00:00Z').getTime() / 1000)
    expect(deviceSkewSeconds()).toBeCloseTo(7200, 0)
    expect(skewSentence()).toContain('adiantado 2 h')
  })

  it('shows the wall time of the server zone with the suffix when the device offset differs', () => {
    noteServerZone('Asia/Tokyo')
    const epoch = new Date('2026-12-14T00:00:00Z').getTime() / 1000
    expect(formatServerClock(epoch)).toBe('09:00')
    expect(formatServerWhen(epoch, { zone: 'Asia/Tokyo' })).toMatch(/^seg, 14\/12 às 09:00/)
  })

  it('does not throw for a zone the browser cannot read', () => {
    const epoch = new Date('2026-12-14T12:00:00Z').getTime() / 1000
    expect(() => formatServerClock(epoch, { zone: 'Factory' })).not.toThrow()
    expect(formatServerClock(epoch, { zone: 'Factory' })).toMatch(/^\d{2}:\d{2}$/)
  })

  it('prefers the ISO text of the server when it comes', () => {
    expect(formatServerClock(0, { iso: '2026-12-14T09:30:00-03:00' })).toBe('09:30')
  })

  it('resetServerClock returns to the device clock', () => {
    noteServerZone('Asia/Tokyo')
    noteServerNow(Date.now() / 1000 + 3600)
    resetServerClock()
    expect(deviceSkewSeconds()).toBe(0)
  })
})
