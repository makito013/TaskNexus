import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import {
  deviceSkewSeconds, formatServerClock, formatServerDay, formatServerWhen, noteServerNow, noteServerZone, partsFromIso, partsInZone, resetServerClock,
  serverDateKey, serverNow, serverZone, skewSentence,
} from './serverClock.js'
import { useClockSkewNote, useServerClock, useServerZone } from './useServerClock.js'

const T0 = 1797178018

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date(T0 * 1000))
})
afterEach(() => {
  resetServerClock()
  vi.useRealTimers()
})

describe('noteServerNow', () => {
  it('ignores an answer that carries no usable server time', () => {
    for (const bad of [undefined, null, 'x', Number.NaN, Number.POSITIVE_INFINITY, {}]) noteServerNow(bad)
    expect(serverNow()).toBe(T0)
    expect(deviceSkewSeconds()).toBe(0)
    expect(Object.is(deviceSkewSeconds(), -0)).toBe(false)
  })

  it('a device behind the server moves the clock forward and says so', () => {
    vi.setSystemTime(new Date((T0 - 7200) * 1000))
    noteServerNow(T0)
    expect(serverNow()).toBeCloseTo(T0, 3)
    expect(deviceSkewSeconds()).toBeCloseTo(-7200, 3)
    expect(skewSentence()).toBe('O relógio deste aparelho está atrasado 2 h em relação ao servidor. Os tempos daqui seguem o servidor.')
  })

  it('takes the newest answer: the device clock fixed afterwards cancels the offset', () => {
    vi.setSystemTime(new Date((T0 + 7200) * 1000))
    noteServerNow(T0)
    expect(deviceSkewSeconds()).toBeGreaterThan(7000)
    vi.setSystemTime(new Date(T0 * 1000))
    noteServerNow(T0)
    expect(deviceSkewSeconds()).toBe(0)
  })

  it('keeps counting with the device clock between answers', () => {
    vi.setSystemTime(new Date((T0 + 7200) * 1000))
    noteServerNow(T0)
    vi.advanceTimersByTime(60000)
    expect(serverNow()).toBeCloseTo(T0 + 60, 3)
  })
})

describe('skewSentence', () => {
  it('is silent under five minutes and speaks from five', () => {
    expect(skewSentence(299)).toBeNull()
    expect(skewSentence(-299)).toBeNull()
    expect(skewSentence(300)).toMatch(/adiantado 5 min/)
  })

  it('writes minutes, hours and the two together', () => {
    expect(skewSentence(45 * 60)).toMatch(/adiantado 45 min/)
    expect(skewSentence(2 * 3600)).toMatch(/adiantado 2 h em relação/)
    expect(skewSentence(2.5 * 3600)).toMatch(/adiantado 2 h 30 min/)
    expect(skewSentence(-2.5 * 3600)).toMatch(/atrasado 2 h 30 min/)
  })
})

describe('the zone of the server', () => {
  it('keeps and clears the name', () => {
    noteServerZone('America/Sao_Paulo')
    expect(serverZone()).toBe('America/Sao_Paulo')
    noteServerZone('')
    expect(serverZone()).toBeNull()
    noteServerZone(42)
    expect(serverZone()).toBeNull()
  })

  it('partsInZone returns null, never an exception, for a name Intl rejects (C78: RangeError)', () => {
    expect(() => new Intl.DateTimeFormat('en-GB', { timeZone: 'Nowhere/Nothing' })).toThrow(RangeError)
    expect(partsInZone(T0, 'Nowhere/Nothing')).toBeNull()
    expect(partsInZone(T0, '')).toBeNull()
    expect(partsInZone(T0, 'a b c')).toBeNull()
  })

  it('every formatter survives an unreadable zone and falls back to the device without the server suffix', () => {
    noteServerZone('Nowhere/Nothing')
    for (const text of [formatServerClock(T0), formatServerWhen(T0), formatServerDay(T0), serverDateKey(T0)]) expect(text).toBeTruthy()
    expect(formatServerClock(T0, { withSuffix: true })).not.toContain('hora do servidor')
    expect(formatServerWhen(T0)).not.toContain('hora do servidor')
  })

  it('the ISO text wins over a broken zone', () => {
    noteServerZone('Nowhere/Nothing')
    expect(formatServerClock(1797249600, { iso: '2026-12-14T09:00:00-03:00' })).toBe('09:00')
  })

  it('returns null for an epoch that is not a number', () => {
    for (const bad of [null, undefined, 'x', Number.NaN]) {
      expect(formatServerClock(bad)).toBeNull()
      expect(formatServerWhen(bad)).toBeNull()
      expect(formatServerDay(bad)).toBeNull()
    }
  })

  it('reads midnight as 00:00, not 24:00, and the day that goes with it', () => {
    noteServerZone('America/Sao_Paulo')
    const midnight = Date.UTC(2026, 11, 15, 3, 0) / 1000
    expect(formatServerClock(midnight)).toBe('00:00')
    expect(formatServerDay(midnight)).toBe('15/12')
    expect(formatServerClock(midnight - 60)).toBe('23:59')
    expect(formatServerDay(midnight - 60)).toBe('14/12')
  })

  it('follows a daylight-saving jump of the zone', () => {
    noteServerZone('America/New_York')
    expect(formatServerClock(Date.UTC(2026, 2, 8, 6, 59) / 1000)).toBe('01:59')
    expect(formatServerClock(Date.UTC(2026, 2, 8, 7, 0) / 1000)).toBe('03:00')
    expect(partsInZone(Date.UTC(2026, 2, 8, 7, 0) / 1000, 'America/New_York').offsetMinutes).toBe(-240)
    expect(partsInZone(Date.UTC(2026, 0, 8, 7, 0) / 1000, 'America/New_York').offsetMinutes).toBe(-300)
  })

  it('names the weekday of the server day, not the device day', () => {
    noteServerZone('Pacific/Kiritimati')
    const sundayLateUtc = Date.UTC(2026, 11, 13, 20, 0) / 1000
    expect(formatServerWhen(sundayLateUtc, { withSuffix: false })).toBe('seg, 14/12 às 10:00')
  })
})

describe('partsFromIso', () => {
  it('reads the wall time off the text and its offset', () => {
    expect(partsFromIso('2026-12-14T09:00:00-03:00')).toMatchObject({ year: 2026, month: 12, day: 14, hour: 9, minute: 0, weekday: 1, offsetMinutes: -180 })
    expect(partsFromIso('2026-12-14T09:00:00+05:30').offsetMinutes).toBe(330)
    expect(partsFromIso('2026-12-14T09:00:00Z').offsetMinutes).toBe(0)
    expect(partsFromIso('2026-12-14T09:00:00.123-03:00').minute).toBe(0)
  })

  it('is null for anything that is not that format', () => {
    for (const bad of [null, undefined, '', 'tomorrow', '2026-12-14', 12, '2026-12-14 09:00']) expect(partsFromIso(bad)).toBeNull()
  })
})

describe('the hooks of the clock', () => {
  it('moves every 30 s while active and stops when not active', () => {
    const { result, rerender } = renderHook(({ active }) => useServerClock(active), { initialProps: { active: true } })
    const first = result.current
    act(() => { vi.advanceTimersByTime(30000) })
    expect(result.current).toBeCloseTo(first + 30, 3)
    rerender({ active: false })
    const stopped = result.current
    act(() => { vi.advanceTimersByTime(120000) })
    expect(result.current).toBe(stopped)
  })

  it('moves at once when an answer teaches a new offset, even while not ticking', () => {
    const { result } = renderHook(() => useServerClock(false))
    vi.setSystemTime(new Date((T0 + 7200) * 1000))
    act(() => { noteServerNow(T0) })
    expect(result.current).toBeCloseTo(T0, 3)
  })

  it('useClockSkewNote speaks only after the device is five minutes off, and useServerZone follows the zone', () => {
    const note = renderHook(() => useClockSkewNote())
    const zone = renderHook(() => useServerZone())
    expect(note.result.current).toBeNull()
    expect(zone.result.current).toBeNull()
    vi.setSystemTime(new Date((T0 + 7200) * 1000))
    act(() => { noteServerNow(T0); noteServerZone('America/Sao_Paulo') })
    expect(note.result.current).toMatch(/adiantado 2 h/)
    expect(zone.result.current).toBe('America/Sao_Paulo')
  })

  it('clears its timer and listener on unmount', () => {
    const { unmount } = renderHook(() => useServerClock(true))
    unmount()
    expect(vi.getTimerCount()).toBe(0)
  })
})
