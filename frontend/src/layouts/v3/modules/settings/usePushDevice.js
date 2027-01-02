import { useCallback, useEffect, useRef, useState } from 'react'
import { registerServiceWorker } from '../../../../hooks/useServiceWorker.js'
import { api } from '../../../../services/api.js'
import { requestNotificationPermission } from '../../../../services/notifier.js'
import {
  broadcastPushSubscriptionChange,
  getCurrentRegistration,
  getExistingSubscription,
  getServiceWorkerRegistration,
  isIosOutsideInstalledApp,
  isPushSupported,
  serializeSubscription,
  subscribeToPush,
  unsubscribeFromPush,
  usesServerKey,
} from '../../../../services/pushSubscription.js'

export const PUSH_STATE = Object.freeze({
  CHECKING: 'checking',
  INSECURE: 'insecure',
  IOS_NOT_INSTALLED: 'iosNotInstalled',
  UNSUPPORTED: 'unsupported',
  DENIED: 'denied',
  SERVER_UNAVAILABLE: 'serverUnavailable',
  ACTIVE: 'active',
  GRANTED: 'granted', // allowed, but this device has no subscription the server can use
  NOT_ASKED: 'notAsked',
})

// Why an action failed. `limit`, `server` and `activation` are of turning on; `deactivation`, of turning off.
export const PUSH_ERROR = Object.freeze({
  LIMIT: 'limit',
  SERVER: 'server',
  ACTIVATION: 'activation',
  DEACTIVATION: 'deactivation',
})

const isKeyMissing = (key) => key.available === false || !key.public_key

// Reads the state without asking the person for anything. Only the first conditions are known without the network.
async function readPushState() {
  if (window.isSecureContext === false) return PUSH_STATE.INSECURE
  if (isIosOutsideInstalledApp()) return PUSH_STATE.IOS_NOT_INSTALLED
  if (!isPushSupported() || typeof Notification === 'undefined') return PUSH_STATE.UNSUPPORTED
  if (Notification.permission === 'denied') return PUSH_STATE.DENIED
  // A server out of reach is not a server without push: the button stays and reports the failure.
  const key = await api.fetchVapidPublicKey().catch(() => null)
  if (key && isKeyMissing(key)) return PUSH_STATE.SERVER_UNAVAILABLE
  if (Notification.permission !== 'granted') return PUSH_STATE.NOT_ASKED
  const subscription = await getExistingSubscription(await getCurrentRegistration())
  const usable = subscription && (!key || usesServerKey(subscription, key.public_key))
  return usable ? PUSH_STATE.ACTIVE : PUSH_STATE.GRANTED
}

// Runs a request to the server, turning its failure into one of PUSH_ERROR (in `reason`).
async function askServer(request) {
  try {
    return await request()
  } catch (cause) {
    const outOfReach = cause instanceof TypeError || cause?.status >= 500
    let reason = outOfReach ? PUSH_ERROR.SERVER : PUSH_ERROR.ACTIVATION
    if (cause?.status === 429) reason = PUSH_ERROR.LIMIT
    throw Object.assign(new Error('Push request failed', { cause }), { reason })
  }
}

// Subscribes this device and hands the subscription to the server; if anything fails, nothing stays subscribed.
// -> whether a subscription the server does not have survived the clean-up, in `leftover` of the error.
async function subscribeDevice(registration, publicKey) {
  const existing = await getExistingSubscription(registration)
  const isStale = Boolean(existing) && !usesServerKey(existing, publicKey)
  try {
    // The browser refuses a second subscription with another key (the database of the server was created again).
    if (isStale) await existing.unsubscribe()
    const subscription = existing && !isStale ? existing : await subscribeToPush(registration, publicKey)
    const serialized = serializeSubscription(subscription)
    if (!serialized) throw new Error('The browser returned an incomplete subscription')
    await askServer(() => api.registerPushSubscription(serialized))
  } catch (error) {
    await unsubscribeFromPush(registration)
    error.leftover = Boolean(await getExistingSubscription(registration))
    broadcastPushSubscriptionChange(false)
    throw error
  }
  broadcastPushSubscriptionChange(true)
  // The old row would hold one of the places the server keeps for devices. It is not worth undoing the rest.
  if (isStale) await api.deletePushSubscription(existing.endpoint).catch(() => {})
}

// Web Push on this device, for the block "Neste aparelho" of the settings.
//   state: one of PUSH_STATE
//   busy: null | 'enabling' | 'disabling'
//   error: null | one of PUSH_ERROR, of the last action
//   dismissed: the last request for permission was closed without an answer
//   enable(), disable(): -> Promise<boolean>, whether it worked. enable() must be called inside the click.
export function usePushDevice() {
  const [state, setState] = useState(PUSH_STATE.CHECKING)
  const [busy, setBusy] = useState(null)
  const [error, setError] = useState(null)
  const [dismissed, setDismissed] = useState(false)
  const busyRef = useRef(false)
  const readRef = useRef(0) // the last read started; an older one, or one from before an action, is discarded
  const leftoverRef = useRef(false) // the browser kept a subscription that the server does not have

  const refresh = useCallback(async () => {
    if (busyRef.current) return
    readRef.current += 1
    const read = readRef.current
    const next = await readPushState()
    if (read !== readRef.current) return
    setState(next === PUSH_STATE.ACTIVE && leftoverRef.current ? PUSH_STATE.GRANTED : next)
  }, [])

  // The permission and the subscription also change outside this screen: the settings of the browser, another tab, the
  // request of the first touch on the page.
  useEffect(() => {
    void refresh()
    const onVisible = () => {
      if (document.visibilityState === 'visible') void refresh()
    }
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      readRef.current += 1
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [refresh])

  // `action` resolves to the new state. -> that state, or null when it failed.
  const run = async (kind, fallbackReason, action) => {
    if (busyRef.current) return null
    busyRef.current = true
    readRef.current += 1
    setBusy(kind)
    setError(null)
    setDismissed(false)
    try {
      const next = await action()
      setState(next)
      return next
    } catch (failure) {
      console.warn('[push]', failure)
      setError(failure.reason ?? fallbackReason)
      return null
    } finally {
      busyRef.current = false
      setBusy(null)
    }
  }

  const enable = async () => {
    const reached = await run('enabling', PUSH_ERROR.ACTIVATION, async () => {
      // Before any wait: Safari only accepts the request inside the gesture.
      const permission = await requestNotificationPermission()
      if (permission !== 'granted') {
        setDismissed(permission !== 'denied')
        return permission === 'denied' ? PUSH_STATE.DENIED : PUSH_STATE.NOT_ASKED
      }
      setState(PUSH_STATE.GRANTED)
      const { error: workerError } = await registerServiceWorker()
      if (workerError) throw workerError
      const registration = await getServiceWorkerRegistration()
      if (!registration?.active) throw new Error('The service worker did not become active')
      const key = await askServer(() => api.fetchVapidPublicKey())
      if (isKeyMissing(key)) return PUSH_STATE.SERVER_UNAVAILABLE
      try {
        await subscribeDevice(registration, key.public_key)
      } catch (failure) {
        leftoverRef.current = failure.leftover
        throw failure
      }
      leftoverRef.current = false
      return PUSH_STATE.ACTIVE
    })
    return reached === PUSH_STATE.ACTIVE
  }

  const disable = async () => {
    const reached = await run('disabling', PUSH_ERROR.DEACTIVATION, async () => {
      const registration = await getCurrentRegistration()
      const endpoint = await unsubscribeFromPush(registration)
      // The browser may refuse, and then the device keeps receiving.
      if (await getExistingSubscription(registration)) throw new Error('The browser kept the subscription')
      broadcastPushSubscriptionChange(false)
      // Without the subscription nothing arrives any more; the server drops the row by itself on the next push.
      if (endpoint) await api.deletePushSubscription(endpoint).catch(() => {})
      return PUSH_STATE.GRANTED
    })
    return reached !== null
  }

  return { state, busy, error, dismissed, enable, disable }
}
