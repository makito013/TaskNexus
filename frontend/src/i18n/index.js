// The translation core: `t`, `Trans` and the language of the page. It is a leaf (imports nothing of src/ outside this
// folder) and the only door to i18next. On import it is ready, synchronously, in pt-BR, and reads neither the browser nor
// the storage: only initLanguage (called by the boot of the V3) picks another language.
//
// Changing the language reloads the page: lists copy their labels when a module loads, so a live switch would leave some of
// them behind. For the same reason `t` at module scope is fine in a V3 screen (loaded after the boot) and forbidden in
// utils, hooks, services and terminal, which the V2 shares and always shows in pt-BR.
import i18next from 'i18next'
import { Trans, initReactI18next } from 'react-i18next'
import { baseCatalog, loadCatalog, withManyForms } from './catalogs.js'
import { BASE_LANGUAGE } from './languages.js'
import { rememberLanguageForPush, writeLanguagePreference } from './languagePreference.js'

export { Trans }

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
  return instance.getResource(getLanguage(), 'common', 'missingText') ?? baseCatalog.common.missingText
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

// Adds the texts of a language. The page does not change language with it.
export function installCatalog(language, catalog) {
  for (const [namespace, texts] of Object.entries(catalog)) {
    instance.addResourceBundle(language, namespace, withManyForms(texts), true, true)
  }
}

// t('board:deleteCard.title', { count, name }). The key is always a literal (see checks/usage.test.js).
export function t(key, options) {
  return instance.t(key, options)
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
  await rememberLanguageForPush(language)
  if (reloading) reload()
  return { ok: true, reloading }
}
