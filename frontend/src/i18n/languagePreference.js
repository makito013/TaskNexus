// The only module that reads or writes the language of this device, and the only one that looks at the language of the
// browser. Nothing here runs on import: the tests (jsdom answers en-US) and the V2 depend on that.
import { AVAILABLE_LANGUAGES, BASE_LANGUAGE, LANGUAGES, PSEUDO_LANGUAGE } from './languages.js'

export const LANGUAGE_STORAGE_KEY = 'tasknexus.language'
export const PREVIEW_STORAGE_KEY = 'tasknexus.i18nPreview'
export const PREVIEW_PARAM = 'i18nPreview'
// Read by public/sw.js, which has no access to localStorage.
export const PREFS_CACHE = 'tasknexus-prefs'
export const LANGUAGE_CACHE_ENTRY = '/__language'

const DEFAULT_LANGUAGE = 'en'

function readItem(key) {
  try {
    return window.localStorage.getItem(key)
  } catch {
    // Site data blocked: the same as nothing stored.
    return null
  }
}

// `null` removes the key. False when the browser refused.
function writeItem(key, value) {
  try {
    if (value === null) window.localStorage.removeItem(key)
    else window.localStorage.setItem(key, value)
    return true
  } catch {
    return false
  }
}

export const isPreviewOn = () => readItem(PREVIEW_STORAGE_KEY) === '1'

// `?i18nPreview=1` (or `0`) turns the preview of the unreleased languages on (or off) on this device: phones and tablets
// have no console. Called before the first render, because the shell replaces the address.
export function applyPreviewFromAddress(search = window.location.search) {
  const value = new URLSearchParams(search).get(PREVIEW_PARAM)
  if (value === '1') writeItem(PREVIEW_STORAGE_KEY, '1')
  else if (value === '0') writeItem(PREVIEW_STORAGE_KEY, null)
}

export function allowedLanguages() {
  return isPreviewOn() ? [...LANGUAGES.map((language) => language.code), PSEUDO_LANGUAGE] : AVAILABLE_LANGUAGES
}

// What the person chose on this device, or null. Only the selector writes it: a detected language is never stored, so
// "never chose" stays distinguishable.
export const readLanguagePreference = () => readItem(LANGUAGE_STORAGE_KEY)
export const writeLanguagePreference = (language) => writeItem(LANGUAGE_STORAGE_KEY, language)

// A tag with no supported language gives null. The written norm of every pt region but Brazil is the European one, and
// there is a single Chinese.
function languageOfTag(tag) {
  const [primary, ...rest] = String(tag ?? '').trim().toLowerCase().split(/[-_]/)
  if (primary === 'pt') return rest.length === 0 || rest.includes('br') ? 'pt-BR' : 'pt-PT'
  if (primary === 'zh') return 'zh-CN'
  return ['en', 'es', 'fr', 'it'].includes(primary) ? primary : null
}

// The first supported language of a browser list, or null. Pure.
export function detectLanguage(languages) {
  for (const tag of languages ?? []) {
    const language = languageOfTag(tag)
    if (language) return language
  }
  return null
}

function browserLanguages() {
  const list = navigator.languages
  return list?.length ? list : [navigator.language]
}

// The language this device should open in: chosen, else detected, else English. While English is not allowed nothing is
// detected and everybody stays in pt-BR: that is what keeps the release (and its undoing) in one line of languages.js.
export function resolveLanguage() {
  const allowed = allowedLanguages()
  const chosen = readLanguagePreference()
  if (allowed.includes(chosen)) return chosen
  if (!allowed.includes(DEFAULT_LANGUAGE)) return BASE_LANGUAGE
  const detected = detectLanguage(browserLanguages())
  return allowed.includes(detected) ? detected : DEFAULT_LANGUAGE
}

// Tells the service worker which language the push of this device is written in. Optional: `caches` only exists in a secure
// context, and without an entry the worker shows the text of the server.
export async function rememberLanguageForPush(language) {
  if (typeof caches === 'undefined') return
  try {
    const cache = await caches.open(PREFS_CACHE)
    await cache.put(LANGUAGE_CACHE_ENTRY, new Response(language))
  } catch (error) {
    console.warn('[i18n] could not store the language of the notifications', error)
  }
}
