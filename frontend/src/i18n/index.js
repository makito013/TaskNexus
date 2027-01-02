// The translation core: `t`, `Trans` and the language of the page. It is a leaf (imports nothing of src/ outside this
// folder) and the only door to i18next. On import it is ready, synchronously, in pt-BR, and reads neither the browser nor
// the storage: only initLanguage (called by the boot of the V3) picks another language.
//
// Changing the language reloads the page: lists copy their labels when a module loads, so a live switch would leave some of
// them behind. For the same reason `t` at module scope is fine in a V3 screen (loaded after the boot) and forbidden in
// utils, hooks, services and terminal, which the V2 shares and always shows in pt-BR.
import i18next from 'i18next'
import { createElement } from 'react'
import { Trans as I18nTrans, initReactI18next } from 'react-i18next'
import { baseCatalog, loadCatalog, withManyForms } from './catalogs.js'
import { BASE_LANGUAGE } from './languages.js'
import { applyPreviewFromAddress, rememberLanguageForPush, resolveLanguage, writeLanguagePreference } from './languagePreference.js'

const MISSING_TEXT_KEY = 'common:missingText'
const MISSING_VALUE = '—'
const instance = i18next.createInstance()
const reported = new Set()

function reportOnce(problem) {
  if (reported.has(problem)) return
  reported.add(problem)
  console.error(`[i18n] ${problem}`)
}

// A text that exists in no catalog: never the key on the screen.
function missingText(key) {
  reportOnce(`missing text: ${key}`)
  return instance.getResource(getLanguage(), ...MISSING_TEXT_KEY.split(':')) ?? baseCatalog.common.missingText
}

instance.use(initReactI18next).init({
  lng: BASE_LANGUAGE,
  fallbackLng: BASE_LANGUAGE,
  resources: {},
  ns: Object.keys(baseCatalog),
  defaultNS: 'common',
  initAsync: false,
  showSupportNotice: false,
  // React escapes what it renders.
  interpolation: { escapeValue: false },
  returnedObjectHandler: missingText,
  parseMissingKeyHandler: missingText,
  missingInterpolationHandler: (text, [placeholder], options) => {
    // `Trans` interpolates the finished sentence a second time, with no options: a `{{x}}` left there was written by the
    // person, inside a value, and stays as it is.
    if (!options) return placeholder
    reportOnce(`missing variable ${placeholder} in "${text}"`)
    return MISSING_VALUE
  },
})
installCatalog(BASE_LANGUAGE, baseCatalog)

// i18next prints a null variable as nothing, and only calls the handler above for an undefined one.
function nullsAsMissing(values) {
  if (!values) return values
  return Object.fromEntries(Object.entries(values).map(([name, value]) => [name, value === null ? undefined : value]))
}

// Done in the interpolator, after the plural form was picked from the original count, and for `t` and `Trans` alike.
const { interpolator } = instance.services
const interpolate = interpolator.interpolate.bind(interpolator)
interpolator.interpolate = (text, values, ...rest) => interpolate(text, nullsAsMissing(values), ...rest)

// Adds the texts of a language. The page does not change language with it.
export function installCatalog(language, catalog) {
  for (const [namespace, texts] of Object.entries(catalog)) {
    instance.addResourceBundle(language, namespace, withManyForms(texts), true, true)
  }
}

// t('board:deleteCard.title', { count, name }). The key is always a literal (see checks/usage.test.js).
export function t(key, options) {
  // A lookup in a map of keys that found nothing: i18next would answer with an empty text.
  if (!key) return missingText(key)
  return instance.t(key, options)
}

export function Trans({ i18nKey, ...props }) {
  if (!i18nKey) return missingText(i18nKey)
  return createElement(I18nTrans, { i18nKey, ...props })
}

// The texts of a group of a namespace, in the language on the screen ({} when there is none). For names that come from the
// server: the caller looks one up with Object.hasOwn, never by building a key from it.
export function textsOf(namespace, group) {
  return instance.getResource(getLanguage(), namespace, group) ?? {}
}

// The language on the screen (which is not the one chosen when its catalog failed to load).
export function getLanguage() {
  return instance.language
}

// Shows the page in a language whose catalog is installed.
export async function showLanguage(language) {
  await instance.changeLanguage(language)
  document.documentElement.lang = language
}

// How long the page may stay blank waiting for a catalog. The appearance request shares the same limit (bootV3.jsx).
export const LANGUAGE_TIMEOUT_MS = 3000

let languageBoot = { language: BASE_LANGUAGE, failed: false, elapsedMs: 0 }

// How the language of this page was decided: { language (the one intended), failed, elapsedMs (spent on the catalog) }.
// With `failed` the page is in pt-BR.
export const getLanguageBoot = () => languageBoot

async function loadInTime(language) {
  let timer
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`no answer in ${LANGUAGE_TIMEOUT_MS} ms`)), LANGUAGE_TIMEOUT_MS)
  })
  return Promise.race([loadCatalog(language), timeout]).finally(() => clearTimeout(timer))
}

// Opens the page in the language of this device. Called once, by the boot of the V3, before any screen loads. Never rejects:
// a catalog that fails, or comes late, leaves the page in pt-BR and the stored choice as it was.
export async function initLanguage() {
  applyPreviewFromAddress()
  const language = resolveLanguage()
  // Not awaited: the notifications do not hold the screen. The language intended goes there even when its catalog fails.
  rememberLanguageForPush(language)
  const startedAt = Date.now()
  let failed = false
  if (language !== BASE_LANGUAGE) {
    try {
      installCatalog(language, await loadInTime(language))
      await showLanguage(language)
    } catch (error) {
      console.warn(`[i18n] could not open in "${language}"`, error)
      failed = true
    }
  }
  languageBoot = { language, failed, elapsedMs: Date.now() - startedAt }
  return languageBoot
}

// Back to pt-BR, for the V2, which is not translated. Neither the choice nor the language of the push changes.
export const resetLanguage = () => showLanguage(BASE_LANGUAGE)

let lastChange = 0

// The choice of the person. Resolves to { ok: true, reloading } or { ok: false, reason }, where reason is:
//   'load_failed'  the catalog did not arrive        'cancelled'   beforeReload() resolved to false
//   'not_saved'    the browser refused the storage   'superseded'  another choice came after this one
// Nothing changes on any failure. Choosing the language already on the screen stores it without reloading and supersedes
// a change in progress.
export async function changeLanguage(language, { beforeReload, reload = () => window.location.reload() } = {}) {
  lastChange += 1
  const change = lastChange
  const reloading = language !== getLanguage()
  if (reloading) {
    try {
      await loadCatalog(language)
    } catch (error) {
      if (change !== lastChange) return { ok: false, reason: 'superseded' }
      console.warn(`[i18n] could not load "${language}"`, error)
      return { ok: false, reason: 'load_failed' }
    }
    if (change !== lastChange) return { ok: false, reason: 'superseded' }
    if (beforeReload && (await beforeReload()) === false) return { ok: false, reason: 'cancelled' }
    if (change !== lastChange) return { ok: false, reason: 'superseded' }
  }
  // Without the stored choice the reload would come back in the old language.
  if (!writeLanguagePreference(language)) return { ok: false, reason: 'not_saved' }
  // Not awaited: while a slow cache held the reload another choice could come, and the next boot writes this entry again.
  rememberLanguageForPush(language)
  if (reloading) reload()
  return { ok: true, reloading }
}
