import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'

vi.mock('../../../../services/automationsApi.js', () => ({ automationsApi: { getScheduleInfo: vi.fn(), putTimezone: vi.fn(), schedulePreview: vi.fn() } }))
const { automationsApi } = await import('../../../../services/automationsApi.js')
const { useScheduleInfo } = await import('./useScheduleInfo.js')
const { useSchedulePreview, PREVIEW_DEBOUNCE_MS } = await import('./useSchedulePreview.js')
const { SCHEDULE_INFO, SCHEDULE_PREVIEW } = await import('./automationsFixtures.js')
const { deviceSkewSeconds, resetServerClock, serverZone } = await import('./serverClock.js')

const flush = async () => { await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve() }) }
const T0 = SCHEDULE_INFO.server_now

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date(T0 * 1000))
  Object.values(automationsApi).forEach((fn) => fn.mockReset())
})
afterEach(() => {
  resetServerClock()
  vi.useRealTimers()
})

describe('useScheduleInfo', () => {
  it('reads the zone and the clock of the server and teaches both to the screen', async () => {
    vi.setSystemTime(new Date((T0 + 7200) * 1000))
    automationsApi.getScheduleInfo.mockResolvedValue(SCHEDULE_INFO)
    const { result } = renderHook(() => useScheduleInfo())
    expect(result.current.status).toBe('loading')
    await flush()
    expect(result.current.status).toBe('ready')
    expect(serverZone()).toBe('America/Sao_Paulo')
    expect(deviceSkewSeconds()).toBeGreaterThan(7000)
  })

  it.each(['tzdata_missing', 'unknown_zone', 'undetected'])('a zone with status %s is NOT taught as the zone (the screen keeps reading the device)', async (status) => {
    automationsApi.getScheduleInfo.mockResolvedValue({ ...SCHEDULE_INFO, timezone: { ...SCHEDULE_INFO.timezone, status, name: 'Foo/Bar' } })
    const { result } = renderHook(() => useScheduleInfo())
    await flush()
    expect(result.current.info.timezone.status).toBe(status)
    expect(serverZone()).toBeNull()
  })

  it('reads nothing while disabled', async () => {
    renderHook(() => useScheduleInfo({ enabled: false }))
    await flush()
    expect(automationsApi.getScheduleInfo).not.toHaveBeenCalled()
  })

  it('a failed first read says failed and "Tentar de novo" reads again', async () => {
    automationsApi.getScheduleInfo.mockRejectedValueOnce(new Error('down'))
    const { result } = renderHook(() => useScheduleInfo())
    await flush()
    expect(result.current.status).toBe('failed')
    automationsApi.getScheduleInfo.mockResolvedValue(SCHEDULE_INFO)
    await act(async () => { result.current.refetch() })
    await flush()
    expect(result.current.status).toBe('ready')
  })

  it('a failed re-read keeps the answer already on screen', async () => {
    automationsApi.getScheduleInfo.mockResolvedValueOnce(SCHEDULE_INFO)
    const { result } = renderHook(() => useScheduleInfo())
    await flush()
    automationsApi.getScheduleInfo.mockRejectedValue(new Error('down'))
    await act(async () => { result.current.refetch() })
    await flush()
    expect(result.current.status).toBe('ready')
    expect(result.current.info.timezone.name).toBe('America/Sao_Paulo')
  })

  it('saves a name, shows saving meanwhile, and the new zone replaces the old everywhere', async () => {
    automationsApi.getScheduleInfo.mockResolvedValue(SCHEDULE_INFO)
    let finish
    automationsApi.putTimezone.mockImplementation(() => new Promise((resolve) => { finish = resolve }))
    const { result } = renderHook(() => useScheduleInfo())
    await flush()
    let saved
    act(() => { saved = result.current.save('Europe/Lisbon') })
    expect(result.current.saving).toBe(true)
    await act(async () => { finish({ server_now: T0, timezone: { name: 'Europe/Lisbon', source: 'configured', status: 'ok' } }) })
    await expect(saved).resolves.toMatchObject({ name: 'Europe/Lisbon' })
    expect(result.current.saving).toBe(false)
    expect(result.current.info.timezone.name).toBe('Europe/Lisbon')
    expect(result.current.info.limits).toEqual(SCHEDULE_INFO.limits)
    expect(serverZone()).toBe('Europe/Lisbon')
  })

  it('sends null to go back to the automatic zone', async () => {
    automationsApi.getScheduleInfo.mockResolvedValue(SCHEDULE_INFO)
    automationsApi.putTimezone.mockResolvedValue({ server_now: T0, timezone: SCHEDULE_INFO.timezone })
    const { result } = renderHook(() => useScheduleInfo())
    await flush()
    await act(async () => { await result.current.save(null) })
    expect(automationsApi.putTimezone).toHaveBeenCalledWith(null)
  })

  it('a refused name rejects with the server error, stops "saving" and leaves the old zone', async () => {
    automationsApi.getScheduleInfo.mockResolvedValue(SCHEDULE_INFO)
    const refusal = { status: 422, code: 'timezone_invalid', field: 'timezone' }
    automationsApi.putTimezone.mockRejectedValue(refusal)
    const { result } = renderHook(() => useScheduleInfo())
    await flush()
    let caught
    await act(async () => { await result.current.save('Mars/Olympus').catch((error) => { caught = error }) })
    expect(caught).toBe(refusal)
    expect(result.current.saving).toBe(false)
    expect(serverZone()).toBe('America/Sao_Paulo')
  })

  it('a read that was still out when the zone was saved does not put the old zone back', async () => {
    let resolveRead
    automationsApi.getScheduleInfo.mockResolvedValueOnce(SCHEDULE_INFO).mockImplementationOnce(() => new Promise((resolve) => { resolveRead = resolve }))
    automationsApi.putTimezone.mockResolvedValue({ server_now: T0, timezone: { name: 'Europe/Lisbon', source: 'configured', status: 'ok' } })
    const { result } = renderHook(() => useScheduleInfo())
    await flush()
    act(() => { result.current.refetch() })
    await act(async () => { await result.current.save('Europe/Lisbon') })
    await act(async () => { resolveRead(SCHEDULE_INFO) })
    expect(result.current.info.timezone.name).toBe('Europe/Lisbon')
    expect(serverZone()).toBe('Europe/Lisbon')
  })
})

describe('useSchedulePreview', () => {
  const config = { kind: 'daily', at: '09:00', skip_missed: false }
  const mount = (props) => renderHook((current) => useSchedulePreview(current), { initialProps: { enabled: true, config, ...props } })

  it('is idle while disabled and asks nothing', async () => {
    const { result } = mount({ enabled: false })
    await flush()
    expect(result.current.status).toBe('idle')
    expect(automationsApi.schedulePreview).not.toHaveBeenCalled()
  })

  it('an incomplete rule (null config) says incomplete and asks nothing', async () => {
    const { result } = mount({ config: null })
    await act(async () => { vi.advanceTimersByTime(5000) })
    expect(result.current.status).toBe('incomplete')
    expect(automationsApi.schedulePreview).not.toHaveBeenCalled()
  })

  it('asks 400 ms after the last change, once, and teaches the clock of the answer', async () => {
    automationsApi.schedulePreview.mockResolvedValue(SCHEDULE_PREVIEW)
    const { result, rerender } = mount({})
    expect(result.current.status).toBe('loading')
    await act(async () => { vi.advanceTimersByTime(PREVIEW_DEBOUNCE_MS - 1) })
    expect(automationsApi.schedulePreview).not.toHaveBeenCalled()
    rerender({ enabled: true, config: { ...config, at: '10:00' } })
    await act(async () => { vi.advanceTimersByTime(PREVIEW_DEBOUNCE_MS - 1) })
    expect(automationsApi.schedulePreview).not.toHaveBeenCalled()
    await act(async () => { vi.advanceTimersByTime(2) })
    await flush()
    expect(automationsApi.schedulePreview).toHaveBeenCalledTimes(1)
    expect(automationsApi.schedulePreview).toHaveBeenCalledWith({ triggerConfig: { ...config, at: '10:00' }, folderRef: null, useCardFolder: false, automationId: null })
    expect(result.current.status).toBe('ready')
    expect(result.current.data).toBe(SCHEDULE_PREVIEW)
  })

  it('keeps the last list (dimmed) while a new one is asked for', async () => {
    automationsApi.schedulePreview.mockResolvedValue(SCHEDULE_PREVIEW)
    const { result, rerender } = mount({})
    await act(async () => { vi.advanceTimersByTime(PREVIEW_DEBOUNCE_MS) })
    await flush()
    rerender({ enabled: true, config: { ...config, at: '11:00' } })
    expect(result.current.status).toBe('loading')
    expect(result.current.data).toBe(SCHEDULE_PREVIEW)
  })

  it('drops an answer that comes back out of order', async () => {
    let resolveFirst
    const second = { ...SCHEDULE_PREVIEW, next: [] }
    automationsApi.schedulePreview.mockImplementationOnce(() => new Promise((resolve) => { resolveFirst = resolve })).mockResolvedValueOnce(second)
    const { result, rerender } = mount({})
    await act(async () => { vi.advanceTimersByTime(PREVIEW_DEBOUNCE_MS) })
    rerender({ enabled: true, config: { ...config, at: '10:00' } })
    await act(async () => { vi.advanceTimersByTime(PREVIEW_DEBOUNCE_MS) })
    await flush()
    expect(result.current.data).toBe(second)
    await act(async () => { resolveFirst(SCHEDULE_PREVIEW) })
    expect(result.current.data).toBe(second)
  })

  it('a 422 is a refusal with the code and the field, and no list', async () => {
    automationsApi.schedulePreview.mockRejectedValue({ status: 422, code: 'schedule_in_past', field: 'trigger_config.date' })
    const { result } = mount({ config: { kind: 'once', date: '2020-01-01', at: '09:00', skip_missed: false } })
    await act(async () => { vi.advanceTimersByTime(PREVIEW_DEBOUNCE_MS) })
    await flush()
    expect(result.current).toMatchObject({ status: 'refused', data: null, refusal: { code: 'schedule_in_past', field: 'trigger_config.date' } })
  })

  it('another failure keeps the old list and "retry" asks again at once-debounced', async () => {
    automationsApi.schedulePreview.mockResolvedValueOnce(SCHEDULE_PREVIEW).mockRejectedValueOnce(new Error('down'))
    const { result, rerender } = mount({})
    await act(async () => { vi.advanceTimersByTime(PREVIEW_DEBOUNCE_MS) })
    await flush()
    rerender({ enabled: true, config: { ...config, at: '10:00' } })
    await act(async () => { vi.advanceTimersByTime(PREVIEW_DEBOUNCE_MS) })
    await flush()
    expect(result.current.status).toBe('failed')
    expect(result.current.data).toBe(SCHEDULE_PREVIEW)
    automationsApi.schedulePreview.mockResolvedValue(SCHEDULE_PREVIEW)
    act(() => { result.current.retry() })
    await act(async () => { vi.advanceTimersByTime(PREVIEW_DEBOUNCE_MS) })
    await flush()
    expect(result.current.status).toBe('ready')
  })

  it('a changed zone key asks again for the same rule (the zone moved)', async () => {
    automationsApi.schedulePreview.mockResolvedValue(SCHEDULE_PREVIEW)
    const { rerender } = mount({ zoneKey: 'a' })
    await act(async () => { vi.advanceTimersByTime(PREVIEW_DEBOUNCE_MS) })
    await flush()
    rerender({ enabled: true, config, zoneKey: 'b' })
    await act(async () => { vi.advanceTimersByTime(PREVIEW_DEBOUNCE_MS) })
    await flush()
    expect(automationsApi.schedulePreview).toHaveBeenCalledTimes(2)
  })

  it('sends the folder and the automation id so a before_due preview reads the right cards', async () => {
    automationsApi.schedulePreview.mockResolvedValue(SCHEDULE_PREVIEW)
    mount({ config: { kind: 'before_due', days_before: 2, skip_missed: false }, folderRef: 'tasknexus', automationId: 7 })
    await act(async () => { vi.advanceTimersByTime(PREVIEW_DEBOUNCE_MS) })
    expect(automationsApi.schedulePreview).toHaveBeenCalledWith({ triggerConfig: expect.objectContaining({ kind: 'before_due' }), folderRef: 'tasknexus', useCardFolder: false, automationId: 7 })
  })

  it('leaves no timer behind on unmount', () => {
    const { unmount } = mount({})
    unmount()
    expect(vi.getTimerCount()).toBe(0)
  })
})
