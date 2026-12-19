import { describe, it, expect, vi } from 'vitest'
import { createBrowserNotifier } from './notifier.js'

describe('createBrowserNotifier master switch', () => {
  it('neither plays nor notifies while disabled, and resumes when re-enabled', () => {
    const Notification = vi.fn()
    Notification.permission = 'granted'
    const oscillator = { type: '', frequency: {}, connect: vi.fn(), start: vi.fn(), stop: vi.fn() }
    const gain = { gain: { setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() }, connect: vi.fn() }
    const context = { state: 'running', currentTime: 0, destination: {}, createOscillator: () => oscillator, createGain: () => gain }
    const notifier = createBrowserNotifier({ notificationApi: Notification, audioContextFactory: () => context })

    notifier.setEnabled(false)
    notifier.playSound()
    expect(notifier.notify({ title: 't', body: 'b', tag: 'k' })).toBeNull()
    expect(oscillator.start).not.toHaveBeenCalled()
    expect(Notification).not.toHaveBeenCalled()

    notifier.setEnabled(true)
    notifier.playSound()
    notifier.notify({ title: 't', body: 'b', tag: 'k' })
    expect(oscillator.start).toHaveBeenCalled()
    expect(Notification).toHaveBeenCalledTimes(1)
  })
})
