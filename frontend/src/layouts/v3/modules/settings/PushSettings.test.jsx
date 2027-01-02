// The block "Neste aparelho" over stubs of the browser: the worker, PushManager, Notification and fetch.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { createBrowserNotifier, installUnlockOnFirstGesture } from '../../../../services/notifier.js'
import { PUSH_SUBSCRIPTION_CHANGED_EVENT } from '../../../../services/pushSubscription.js'
import StatusAnnouncer from '../../components/StatusAnnouncer/StatusAnnouncer.jsx'
import PushSettings from './PushSettings.jsx'

const SERVER_KEY = 'AQID'
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)'
const ENABLE = 'Ativar neste aparelho'
const DISABLE = 'Desativar neste aparelho'

let server // what the three routes answer
let calls // the order of what was asked, to the browser and to the server
let existing // the subscription the browser holds
let registered // whether the worker is registered
let workerActive
let answerPermission // resolves the open request
let heard // the values of the subscription event
let keepsSubscription // the browser refuses to cancel

const subscriptionOf = (endpoint, keyBytes = [1, 2, 3]) => ({
  endpoint,
  options: { applicationServerKey: new Uint8Array(keyBytes).buffer },
  toJSON: () => ({ endpoint, keys: { p256dh: 'p', auth: 'a' } }),
  unsubscribe: vi.fn(async () => {
    calls.push(`unsubscribe ${endpoint}`)
    if (keepsSubscription) throw new Error('no')
    existing = null
    return true
  }),
})
const registration = () => ({
  active: workerActive ? {} : null,
  pushManager: {
    getSubscription: async () => existing,
    subscribe: async () => {
      calls.push('subscribe')
      if (existing) throw new DOMException('other key', 'InvalidStateError')
      existing = subscriptionOf('https://push.example/new')
      return existing
    },
  },
})
const answer = (status, body = {}) => ({ ok: status < 400, status, json: async () => body })

const flush = () => act(() => vi.advanceTimersByTimeAsync(0))
const show = async (props) => {
  render(<StatusAnnouncer><PushSettings {...props} /></StatusAnnouncer>)
  await flush()
}
const block = () => screen.getByRole('group', { name: 'Neste aparelho' })
const button = () => screen.queryByRole('button')
const alertText = () => screen.queryByRole('alert')?.textContent ?? null
const press = async () => {
  fireEvent.click(button())
  await flush()
}
const grant = () => { Notification.permission = 'granted' }
const pressAndAnswer = async (permission) => {
  await press()
  Notification.permission = permission
  answerPermission(permission)
  await flush()
}
const comeBack = async () => {
  act(() => { window.dispatchEvent(new Event('focus')) })
  await flush()
}
const onPushEvent = (event) => heard.push(event.detail.active)

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  calls = []
  heard = []
  existing = null
  registered = false
  workerActive = true
  keepsSubscription = false
  server = { key: () => answer(200, { public_key: SERVER_KEY, available: true }), post: () => answer(200), remove: () => answer(200) }
  vi.stubGlobal('fetch', vi.fn(async (url, { method = 'GET', body } = {}) => {
    if (url.endsWith('/vapid-public-key')) {
      calls.push('key')
      return server.key()
    }
    calls.push(`${method} ${JSON.parse(body).endpoint}`)
    return method === 'POST' ? server.post() : server.remove()
  }))
  vi.stubGlobal('PushManager', function PushManagerStub() {})
  vi.stubGlobal('Notification', {
    permission: 'default',
    requestPermission: vi.fn(() => {
      calls.push('permission')
      if (Notification.permission !== 'default') return Promise.resolve(Notification.permission)
      return new Promise((resolve) => { answerPermission = resolve })
    }),
  })
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: {
      register: vi.fn(async () => {
        calls.push('worker')
        registered = true
        return registration()
      }),
      getRegistration: async () => (registered ? registration() : undefined),
      get ready() { return registered ? Promise.resolve(registration()) : new Promise(() => {}) },
    },
  })
  window.addEventListener(PUSH_SUBSCRIPTION_CHANGED_EVENT, onPushEvent)
})

afterEach(() => {
  cleanup()
  window.removeEventListener(PUSH_SUBSCRIPTION_CHANGED_EVENT, onPushEvent)
  delete navigator.serviceWorker
  delete window.isSecureContext
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

const subscribed = (...args) => {
  grant()
  registered = true
  existing = subscriptionOf('https://push.example/old', ...args)
}

describe('the states', () => {
  const insecure = () => Object.defineProperty(window, 'isSecureContext', { value: false, configurable: true })
  const iphone = () => vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(IPHONE)
  const unsupported = () => vi.stubGlobal('PushManager', undefined)
  const denied = () => { Notification.permission = 'denied' }
  const noPush = () => { server.key = () => answer(200, { public_key: null, available: false }) }

  // Each one also meets every condition below it in the list: the order is part of the contract.
  it.each([
    ['not secure', [insecure, iphone, unsupported, denied, noPush], 'exigem conexão segura'],
    ['iOS outside the installed app', [iphone, unsupported, denied, noPush], 'primeiro instale o TaskNexus'],
    ['no support', [unsupported, denied, noPush], 'Este navegador não oferece'],
    ['denied', [denied, noPush], 'As notificações estão bloqueadas'],
    ['a server without push', [noPush], 'não está preparado'],
  ])('%s: says what to do and has no button', async (_name, conditions, expected) => {
    for (const prepare of conditions) prepare()
    await show()
    expect(block().textContent).toContain(expected)
    expect(button()).toBeNull()
    expect(alertText()).toBeNull()
  })

  it('is checking until the first answer', async () => {
    let arrive
    server.key = () => new Promise((resolve) => { arrive = resolve })
    await show()
    expect(block().textContent).toContain('Verificando')
    expect(button()).toBeNull()
    arrive(answer(200, { public_key: SERVER_KEY, available: true }))
    await flush()
    expect(button().textContent).toBe(ENABLE)
  })

  it('not asked: offers to turn on, without waiting for a worker that is not there', async () => {
    await show()
    expect(block().textContent).toContain('O navegador vai pedir sua permissão')
    expect(button().textContent).toBe(ENABLE)
    expect(document.getElementById(button().getAttribute('aria-describedby')).textContent).toContain('Receba avisos')
    expect(calls).toEqual(['key'])
  })

  it('granted: with no subscription, or with one made with another key', async () => {
    grant()
    await show()
    expect(block().textContent).toContain('ainda não recebe avisos')
    cleanup()
    subscribed([9, 9, 9])
    await show()
    expect(block().textContent).toContain('ainda não recebe avisos')
    expect(button().textContent).toBe(ENABLE)
  })

  it('active, also while the server cannot be reached', async () => {
    subscribed()
    await show()
    expect(block().textContent).toContain('Ativo.')
    expect(button().textContent).toBe(DISABLE)
    cleanup()
    server.key = () => { throw new TypeError('Failed to fetch') }
    await show()
    expect(block().textContent).toContain('Ativo.')
  })

  it('active with the switch of the installation off says that nothing is sent', async () => {
    subscribed()
    await show({ notificationsOff: true })
    expect(block().textContent).toContain('Nenhum aviso será enviado')
    expect(button().textContent).toBe(DISABLE)
  })

  it('is read again when the person comes back to the page (another tab turned it off)', async () => {
    subscribed()
    await show()
    existing = null
    await comeBack()
    expect(button().textContent).toBe(ENABLE)
    Notification.permission = 'denied'
    act(() => { document.dispatchEvent(new Event('visibilitychange')) })
    await flush()
    expect(button()).toBeNull()
  })
})

describe('turning on', () => {
  it('asks for the permission first, then registers the worker and the device', async () => {
    await show()
    calls = []
    button().focus()
    const node = button()
    fireEvent.click(node)
    expect(calls).toEqual(['permission'])
    await flush()
    expect(node.textContent).toBe('Ativando…')
    expect(node.getAttribute('aria-disabled')).toBe('true')
    expect(block().textContent).toContain('Se o navegador perguntar')
    fireEvent.click(node)
    expect(calls).toEqual(['permission'])

    grant()
    answerPermission('granted')
    await flush()
    expect(calls).toEqual(['permission', 'worker', 'key', 'subscribe', 'POST https://push.example/new'])
    expect(block().textContent).toContain('Ativo.')
    expect(heard).toEqual([true])
    expect(screen.getByRole('status').textContent).toBe('Notificações ativadas neste aparelho.')
    expect(document.activeElement).toBe(node)
    expect(node.textContent).toBe(DISABLE)
  })

  it('a first touch on the page that lands on the button asks only once', async () => {
    const notifier = createBrowserNotifier({ audioContextFactory: () => ({ state: 'running' }) })
    const uninstall = installUnlockOnFirstGesture(notifier)
    await show()
    fireEvent.pointerDown(button())
    await pressAndAnswer('granted')
    uninstall()
    expect(Notification.requestPermission).toHaveBeenCalledTimes(1)
    expect(block().textContent).toContain('Ativo.')
  })

  it('a request closed without an answer is not an error, stays said, and can be made again', async () => {
    await show()
    await pressAndAnswer('default')
    await comeBack()
    expect(block().textContent).toContain('A permissão não foi concedida')
    expect(alertText()).toBeNull()
    expect(navigator.serviceWorker.register).not.toHaveBeenCalled()
    await pressAndAnswer('granted')
    expect(Notification.requestPermission).toHaveBeenCalledTimes(2)
    expect(block().textContent).toContain('Ativo.')
  })

  it('a denied request takes the button away and gives its focus to the heading', async () => {
    await show()
    button().focus()
    await pressAndAnswer('denied')
    expect(block().textContent).toContain('As notificações estão bloqueadas')
    expect(button()).toBeNull()
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Neste aparelho' }))
  })

  it('replaces a subscription made with another key and removes the old one from the server', async () => {
    subscribed([9, 9, 9])
    server.remove = () => answer(500)
    await show()
    calls = []
    await press()
    expect(calls).toEqual([
      'permission', 'worker', 'key', 'unsubscribe https://push.example/old', 'subscribe',
      'POST https://push.example/new', 'DELETE https://push.example/old',
    ])
    expect(block().textContent).toContain('Ativo.')
    expect(alertText()).toBeNull()
  })

  it('fails when the browser does not let go of the one made with another key', async () => {
    subscribed([9, 9, 9])
    keepsSubscription = true
    await show()
    await press()
    expect(alertText()).toContain('Não foi possível ativar')
    expect(heard).toEqual([false])
  })

  it.each([
    ['429', () => answer(429), 'O limite de aparelhos'],
    ['422', () => answer(422), 'Não foi possível ativar neste aparelho.'],
    ['503', () => answer(503), 'Não foi possível falar com o servidor.'],
    ['no network', () => { throw new TypeError('Failed to fetch') }, 'Não foi possível falar com o servidor.'],
  ])('undoes the subscription when the server answers %s', async (_name, post, expected) => {
    grant()
    server.post = post
    await show()
    await press()
    expect(alertText()).toContain(expected)
    expect(existing).toBeNull()
    expect(heard).toEqual([false])
    expect(button().textContent).toBe(ENABLE)

    server.post = () => answer(200)
    await press()
    expect(alertText()).toBeNull()
    expect(block().textContent).toContain('Ativo.')
  })

  it('does not claim to be active when the subscription the server refused cannot be undone', async () => {
    grant()
    server.post = () => answer(503)
    keepsSubscription = true
    await show()
    await press()
    await comeBack()
    expect(existing).not.toBeNull()
    expect(block().textContent).toContain('ainda não recebe avisos')
    expect(alertText()).toContain('Não foi possível falar com o servidor')
  })

  it('reports a worker that cannot be registered, before asking the server for anything', async () => {
    grant()
    navigator.serviceWorker.register.mockRejectedValue(new Error('no'))
    await show()
    calls = []
    await press()
    expect(alertText()).toContain('Não foi possível ativar')
    expect(calls).toEqual(['permission'])
    expect(heard).toEqual([])
  })

  it('gives up on a worker that is never ready, and frees the button', async () => {
    grant()
    navigator.serviceWorker.register.mockImplementation(async () => registration())
    await show()
    await press()
    await act(() => vi.advanceTimersByTimeAsync(10000))
    expect(alertText()).toContain('Não foi possível ativar')
    expect(button().getAttribute('aria-disabled')).toBeNull()
  })

  it('a worker that is not active is a failure too', async () => {
    grant()
    workerActive = false
    await show()
    await press()
    expect(alertText()).toContain('Não foi possível ativar')
  })

  it('a server that lost its push support says so', async () => {
    grant()
    await show()
    server.key = () => answer(200, { public_key: null, available: false })
    await press()
    expect(block().textContent).toContain('não está preparado')
    expect(alertText()).toBeNull()
  })
})

describe('turning off', () => {
  it('cancels in the browser, tells the page and removes the device from the server', async () => {
    subscribed()
    await show()
    calls = []
    button().focus()
    await press()
    expect(calls).toEqual(['unsubscribe https://push.example/old', 'DELETE https://push.example/old'])
    expect(heard).toEqual([false])
    expect(block().textContent).toContain('ainda não recebe avisos')
    expect(screen.getByRole('status').textContent).toBe('Notificações desativadas neste aparelho.')
    expect(document.activeElement).toBe(button())
  })

  it('is off even when the server cannot be told', async () => {
    subscribed()
    server.remove = () => { throw new TypeError('Failed to fetch') }
    await show()
    await press()
    expect(heard).toEqual([false])
    expect(alertText()).toBeNull()
    expect(button().textContent).toBe(ENABLE)
  })

  it('stays active, with the error, when the browser keeps the subscription', async () => {
    subscribed()
    keepsSubscription = true
    await show()
    calls = []
    await press()
    expect(alertText()).toContain('Não foi possível desativar')
    expect(block().textContent).toContain('continua recebendo avisos')
    expect(button().textContent).toBe(DISABLE)
    expect(heard).toEqual([])
    expect(calls.some((call) => call.startsWith('DELETE'))).toBe(false)
  })
})
