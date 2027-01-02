// frontend/src/services/pushSubscription.test.js
// Every browser API here is a STUB passed by injection — no test in this
// file relies on jsdom providing a real PushManager/ServiceWorkerRegistration
// (it doesn't provide either).

import { describe, it, expect, vi } from 'vitest';
import {
  urlBase64ToUint8Array,
  serializeSubscription,
  isPushSupported,
  getServiceWorkerRegistration,
  getExistingSubscription,
  subscribeToPush,
  unsubscribeFromPush,
  onOpenSessionMessage,
  getCurrentRegistration,
  showWorkerNotification,
  isIosOutsideInstalledApp,
  usesServerKey,
} from './pushSubscription.js';

function fakeSubscription({
  endpoint = 'https://push.example/device-a',
  p256dh = 'p256dh-value',
  auth = 'auth-value',
  unsubscribe = vi.fn().mockResolvedValue(true),
} = {}) {
  return {
    endpoint,
    unsubscribe,
    toJSON: () => ({ endpoint, keys: { p256dh, auth } }),
  };
}

function fakeRegistration({ existing = null, subscribed = fakeSubscription() } = {}) {
  return {
    pushManager: {
      getSubscription: vi.fn().mockResolvedValue(existing),
      subscribe: vi.fn().mockResolvedValue(subscribed),
    },
  };
}

describe('urlBase64ToUint8Array', () => {
  it('decodes an unpadded base64url string', () => {
    // 'AQID' is base64 for the bytes 1, 2, 3.
    expect(Array.from(urlBase64ToUint8Array('AQID'))).toEqual([1, 2, 3]);
  });

  it('restores the missing padding', () => {
    expect(Array.from(urlBase64ToUint8Array('AQ'))).toEqual([1]);
  });

  it('translates the url-safe alphabet back to standard base64', () => {
    // The VAPID public key routinely contains '-' and '_'; treating them as
    // literal characters produces a key the browser rejects.
    const urlSafe = '-_8';
    expect(Array.from(urlBase64ToUint8Array(urlSafe))).toEqual([251, 255]);
  });

  it('returns a Uint8Array, not a string', () => {
    expect(urlBase64ToUint8Array('AQID')).toBeInstanceOf(Uint8Array);
  });
});

describe('serializeSubscription', () => {
  it('extracts endpoint and both keys', () => {
    expect(serializeSubscription(fakeSubscription())).toEqual({
      endpoint: 'https://push.example/device-a',
      keys: { p256dh: 'p256dh-value', auth: 'auth-value' },
    });
  });

  it('returns null for a subscription without keys', () => {
    expect(serializeSubscription({ toJSON: () => ({ endpoint: 'https://x' }) })).toBeNull();
  });

  it('returns null for null/undefined', () => {
    expect(serializeSubscription(null)).toBeNull();
    expect(serializeSubscription(undefined)).toBeNull();
  });
});

describe('isPushSupported', () => {
  it('is false without a navigator', () => {
    expect(isPushSupported(null)).toBe(false);
  });

  it('is false when the browser has no service worker support', () => {
    expect(isPushSupported({})).toBe(false);
  });

  it('is false when PushManager is missing (iOS Safari without an installed PWA)', () => {
    const original = globalThis.PushManager;
    delete globalThis.PushManager;
    try {
      expect(isPushSupported({ serviceWorker: {} })).toBe(false);
    } finally {
      if (original !== undefined) globalThis.PushManager = original;
    }
  });

  it('is true when both APIs are present', () => {
    const original = globalThis.PushManager;
    globalThis.PushManager = function PushManagerStub() {};
    try {
      expect(isPushSupported({ serviceWorker: {} })).toBe(true);
    } finally {
      if (original === undefined) delete globalThis.PushManager;
      else globalThis.PushManager = original;
    }
  });
});

describe('getServiceWorkerRegistration', () => {
  it('resolves with the ready registration', async () => {
    const registration = fakeRegistration();
    const nav = { serviceWorker: { ready: Promise.resolve(registration) } };
    expect(await getServiceWorkerRegistration({ nav })).toBe(registration);
  });

  it('returns null without a navigator', async () => {
    expect(await getServiceWorkerRegistration({ nav: null })).toBeNull();
  });

  it('returns null instead of hanging forever when ready never resolves', async () => {
    // `navigator.serviceWorker.ready` never settles when registration
    // silently failed (an insecure context is the usual cause) — without the
    // timeout the Settings button would sit on "activating…" forever.
    const nav = { serviceWorker: { ready: new Promise(() => {}) } };
    expect(await getServiceWorkerRegistration({ nav, timeoutMs: 5 })).toBeNull();
  });

  it('returns null when ready rejects', async () => {
    const nav = { serviceWorker: { ready: Promise.reject(new Error('nope')) } };
    expect(await getServiceWorkerRegistration({ nav, timeoutMs: 50 })).toBeNull();
  });
});

describe('getExistingSubscription', () => {
  it('returns the existing subscription', async () => {
    const existing = fakeSubscription();
    const registration = fakeRegistration({ existing });
    expect(await getExistingSubscription(registration)).toBe(existing);
  });

  it('returns null when there is none', async () => {
    expect(await getExistingSubscription(fakeRegistration())).toBeNull();
  });

  it('returns null without a registration', async () => {
    expect(await getExistingSubscription(null)).toBeNull();
  });

  it('returns null when the browser throws', async () => {
    const registration = {
      pushManager: { getSubscription: vi.fn().mockRejectedValue(new Error('boom')) },
    };
    expect(await getExistingSubscription(registration)).toBeNull();
  });
});

describe('subscribeToPush', () => {
  it('subscribes with userVisibleOnly and the decoded key', async () => {
    const registration = fakeRegistration();
    await subscribeToPush(registration, 'AQID');
    const options = registration.pushManager.subscribe.mock.calls[0][0];
    // userVisibleOnly is not optional: Chromium rejects a subscription
    // without it outright.
    expect(options.userVisibleOnly).toBe(true);
    expect(Array.from(options.applicationServerKey)).toEqual([1, 2, 3]);
  });

  it('returns the new subscription', async () => {
    const subscribed = fakeSubscription();
    const registration = fakeRegistration({ subscribed });
    expect(await subscribeToPush(registration, 'AQID')).toBe(subscribed);
  });

  it('throws when the registration cannot subscribe', async () => {
    // The caller is an explicit button press and needs to report failure —
    // swallowing this would leave the button looking inert.
    await expect(subscribeToPush(null, 'AQID')).rejects.toThrow();
  });

  it('propagates a permission rejection from the browser', async () => {
    const registration = fakeRegistration();
    registration.pushManager.subscribe.mockRejectedValue(new Error('NotAllowedError'));
    await expect(subscribeToPush(registration, 'AQID')).rejects.toThrow('NotAllowedError');
  });
});

describe('unsubscribeFromPush', () => {
  it('unsubscribes and returns the endpoint so the backend row can go too', async () => {
    const subscription = fakeSubscription();
    const registration = fakeRegistration({ existing: subscription });
    const endpoint = await unsubscribeFromPush(registration);
    expect(subscription.unsubscribe).toHaveBeenCalled();
    expect(endpoint).toBe('https://push.example/device-a');
  });

  it('returns null when there is nothing to unsubscribe', async () => {
    expect(await unsubscribeFromPush(fakeRegistration())).toBeNull();
  });

  it('still returns the endpoint when the browser refuses to unsubscribe', async () => {
    // The backend row has to go regardless — otherwise the server keeps
    // pushing to a device the user asked to be left alone.
    const subscription = fakeSubscription({
      unsubscribe: vi.fn().mockRejectedValue(new Error('boom')),
    });
    const registration = fakeRegistration({ existing: subscription });
    expect(await unsubscribeFromPush(registration)).toBe('https://push.example/device-a');
  });
});

describe('onOpenSessionMessage', () => {
  const message = (data, ports = []) => Object.assign(new Event('message'), { data, ports });
  const openSession = (extra = {}) => ({
    type: 'open-session', session_key: 'p::a', expires_at: Date.now() + 3000, ...extra,
  });

  it('answers before it runs the handler, and stops when asked to', () => {
    const container = new EventTarget();
    const order = [];
    const port = { postMessage: () => order.push('answer') };
    const stop = onOpenSessionMessage((key) => order.push(key), { serviceWorker: container });
    container.dispatchEvent(message(openSession(), [port]));
    expect(order).toEqual(['answer', 'p::a']);
    stop();
    container.dispatchEvent(message(openSession(), [port]));
    expect(order).toHaveLength(2);
  });

  it('ignores a late message and any other one', () => {
    const container = new EventTarget();
    const handler = vi.fn();
    onOpenSessionMessage(handler, { serviceWorker: container });
    container.dispatchEvent(message(openSession({ expires_at: Date.now() - 1 })));
    container.dispatchEvent(message({ type: 'other', session_key: 'p::a' }));
    container.dispatchEvent(message(null));
    expect(handler).not.toHaveBeenCalled();
  });

  it('does nothing without a service worker container that has events', () => {
    expect(() => onOpenSessionMessage(vi.fn(), null)()).not.toThrow();
    expect(() => onOpenSessionMessage(vi.fn(), { serviceWorker: { register: vi.fn() } })()).not.toThrow();
  });
});

describe('getCurrentRegistration', () => {
  it('returns the registration of the app, without waiting for `ready`', async () => {
    const registration = fakeRegistration();
    const getRegistration = vi.fn().mockResolvedValue(registration);
    const nav = { serviceWorker: { getRegistration, ready: new Promise(() => {}) } };
    expect(await getCurrentRegistration(nav)).toBe(registration);
    expect(getRegistration).toHaveBeenCalledWith('/');
  });

  it.each([
    ['there is no navigator', null],
    ['the container is partial', { serviceWorker: { register: vi.fn() } }],
    ['nothing is registered', { serviceWorker: { getRegistration: vi.fn().mockResolvedValue(undefined) } }],
    ['the browser refuses', { serviceWorker: { getRegistration: vi.fn().mockRejectedValue(new Error('no')) } }],
  ])('is null when %s', async (_name, nav) => {
    expect(await getCurrentRegistration(nav)).toBeNull();
  });
});

describe('showWorkerNotification', () => {
  it.each([null, { active: null }])('rejects without an active worker (%o)', async (registration) => {
    await expect(
      showWorkerNotification({ title: 't', body: 'b', tag: 'k' }, { getRegistration: async () => registration }),
    ).rejects.toThrow();
  });
});

describe('isIosOutsideInstalledApp', () => {
  const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)';
  const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)';
  const displayed = (standalone) => ({ matchMedia: () => ({ matches: standalone }) });

  it.each([
    ['an iPhone in Safari', { userAgent: IPHONE }, displayed(false), true],
    ['an iPad that says it is a Mac', { userAgent: MAC, maxTouchPoints: 5 }, displayed(false), true],
    ['a Mac', { userAgent: MAC, maxTouchPoints: 0 }, displayed(false), false],
    ['the installed app, by navigator.standalone', { userAgent: IPHONE, standalone: true }, {}, false],
    ['the installed app, by display-mode', { userAgent: IPHONE }, displayed(true), false],
    ['another system', { userAgent: 'Mozilla/5.0 (Windows NT 10.0)', maxTouchPoints: 10 }, displayed(false), false],
  ])('%s', (_name, nav, win, expected) => {
    expect(isIosOutsideInstalledApp(nav, win)).toBe(expected);
  });
});

describe('usesServerKey', () => {
  const withKey = (bytes) => ({ options: { applicationServerKey: new Uint8Array(bytes).buffer } });

  it('compares the key of the subscription with the one of the server', () => {
    expect(usesServerKey(withKey([1, 2, 3]), 'AQID')).toBe(true);
    expect(usesServerKey(withKey([1, 2, 4]), 'AQID')).toBe(false);
    expect(usesServerKey(withKey([1, 2]), 'AQID')).toBe(false);
  });

  it('trusts a subscription whose browser does not tell the key', () => {
    expect(usesServerKey({}, 'AQID')).toBe(true);
  });
});
