import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createBrowserNotifier, requestNotificationPermission } from './notifier.js'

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

describe('createBrowserNotifier showing through the service worker', () => {
  const CONTENT = { title: 't', body: 'b', tag: 'k' }
  const settle = () => new Promise((resolve) => { setTimeout(resolve, 0) })
  let Notification
  const create = (showPersistent) => createBrowserNotifier({ notificationApi: Notification, showPersistent })

  beforeEach(() => {
    Notification = vi.fn()
    Notification.permission = 'granted'
  })
  afterEach(() => vi.restoreAllMocks())

  it('the page shows nothing and there is no object to click', () => {
    const showPersistent = vi.fn().mockResolvedValue(undefined)
    expect(create(showPersistent).notify(CONTENT)).toBeNull()
    expect(showPersistent).toHaveBeenCalledWith(CONTENT)
    expect(Notification).not.toHaveBeenCalled()
  })

  it('the page shows it when the device cannot use the worker', () => {
    expect(create(() => null).notify(CONTENT)).toBeInstanceOf(Notification)
  })

  it('the master switch and the permission come first', () => {
    const showPersistent = vi.fn()
    const notifier = create(showPersistent)
    notifier.setEnabled(false)
    notifier.notify(CONTENT)
    notifier.setEnabled(true)
    Notification.permission = 'denied'
    notifier.notify(CONTENT)
    expect(showPersistent).not.toHaveBeenCalled()
  })

  it('falls back to the page, still clickable, when the worker rejects', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const onClick = vi.fn()
    create(() => Promise.reject(new Error('no'))).notify(CONTENT, { onClick })
    await settle()
    expect(Notification).toHaveBeenCalledTimes(1)
    const shown = Notification.mock.instances[0]
    shown.onclick()
    expect(onClick).toHaveBeenCalledWith(shown)
  })

  it('does not fall back when notifications were turned off in the meantime', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const notifier = create(() => Promise.reject(new Error('no')))
    notifier.notify(CONTENT)
    notifier.setEnabled(false)
    await settle()
    expect(Notification).not.toHaveBeenCalled()
  })
})

describe('requestNotificationPermission', () => {
  let Notification
  let answer
  beforeEach(() => {
    Notification = {
      permission: 'default',
      requestPermission: vi.fn(() => new Promise((resolve) => { answer = resolve })),
    }
  })

  const notifierWith = (resume) => createBrowserNotifier({
    notificationApi: Notification,
    audioContextFactory: () => ({ state: 'suspended', resume }),
  })

  it('asks the browser before it returns, and shares the request while it is open', async () => {
    const first = requestNotificationPermission(Notification)
    expect(Notification.requestPermission).toHaveBeenCalledTimes(1)
    const second = requestNotificationPermission(Notification)
    expect(Notification.requestPermission).toHaveBeenCalledTimes(1)
    answer('default')
    expect(await Promise.all([first, second])).toEqual(['default', 'default'])

    void requestNotificationPermission(Notification)
    expect(Notification.requestPermission).toHaveBeenCalledTimes(2)
  })

  it('asks again after the browser threw', async () => {
    Notification.requestPermission.mockImplementationOnce(() => { throw new Error('no') })
    await expect(requestNotificationPermission(Notification)).rejects.toThrow('no')
    void requestNotificationPermission(Notification)
    expect(Notification.requestPermission).toHaveBeenCalledTimes(2)
  })

  it('the first touch asks by itself', async () => {
    const unlocked = notifierWith(async () => {}).unlock()
    await Promise.resolve()
    await Promise.resolve()
    expect(Notification.requestPermission).toHaveBeenCalledTimes(1)
    answer('granted')
    await unlocked
  })

  it('the first touch does not ask when a button did in the same gesture, even if it was closed already', async () => {
    let resumed
    const unlocked = notifierWith(() => new Promise((resolve) => { resumed = resolve })).unlock()
    const asked = requestNotificationPermission(Notification)
    answer('default')
    await asked
    resumed()
    await unlocked
    expect(Notification.requestPermission).toHaveBeenCalledTimes(1)
  })
})
