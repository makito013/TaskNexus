// frontend/src/utils/notifiedLedger.js
// ONE shared record of "this event already notified", used by every poller
// that can notify (V2 TerminalContext and V3 ProjectsSessionsProvider). With
// a private list per poller, V2 and V3 mounted together (or two tabs) would
// each play the sound for the same event.
//
// An event id is `sessionKey|kind` (utils/sessionNotifications.js eventId):
// a question followed by the end of the same chat are two events.
//
// Persistence is localStorage so other tabs of the same browser see it too;
// when storage is unavailable it degrades to a module-level copy (still
// shared by every poller of this tab). The read-modify-write across tabs is
// not atomic — two tabs ticking within the same millisecond can still both
// notify, which is accepted.
//
// Pollers don't see the same rows (V2 reads the terminal persisted list, V3
// merges chats + terminal), so a poller must NOT wipe what it never looked
// at: `commit` only forgets events of the session keys the poller OBSERVED
// and found no longer pending. Everything else is kept until it expires.

import { sessionKeyOfEvent } from './sessionNotifications.js';

export const NOTIFIED_LEDGER_STORAGE_KEY = 'tasknexus:notified-events';
// Safety net for events whose session never reappears (deleted chat).
const ENTRY_TTL_MS = 24 * 60 * 60 * 1000;

let memoryCopy = {};

function load(now) {
  let raw = memoryCopy;
  try {
    const stored = window.localStorage.getItem(NOTIFIED_LEDGER_STORAGE_KEY);
    if (stored) {
      const parsed = JSON.parse(stored);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) raw = parsed;
    }
  } catch {
    // Storage blocked or corrupt: keep the in-memory copy.
  }
  const fresh = {};
  for (const [id, at] of Object.entries(raw)) {
    if (typeof at === 'number' && now - at < ENTRY_TTL_MS) fresh[id] = at;
  }
  return fresh;
}

function store(entries) {
  memoryCopy = entries;
  try {
    window.localStorage.setItem(NOTIFIED_LEDGER_STORAGE_KEY, JSON.stringify(entries));
  } catch {
    // Storage blocked: the in-memory copy above is what's left.
  }
}

/** Event ids that already notified (what `decideSessionsToNotify` takes as `notifiedKeys`). */
export function readNotifiedEvents(now = Date.now()) {
  return Object.keys(load(now));
}

/**
 * Records this poller's decision.
 * @param {string[]} nextEvents `nextNotifiedKeys` from the decision (events pending right now)
 * @param {Iterable<string>} observedKeys every session key this poller looked at
 */
export function commitNotifiedEvents(nextEvents, observedKeys, now = Date.now()) {
  const observed = new Set(observedKeys);
  const next = new Set(nextEvents);
  const entries = load(now);
  for (const id of Object.keys(entries)) {
    if (observed.has(sessionKeyOfEvent(id)) && !next.has(id)) delete entries[id];
  }
  for (const id of next) if (!(id in entries)) entries[id] = now;
  store(entries);
}

/** Test helper: forgets everything. */
export function resetNotifiedLedger() {
  memoryCopy = {};
  try {
    window.localStorage.removeItem(NOTIFIED_LEDGER_STORAGE_KEY);
  } catch {
    // ignore
  }
}
