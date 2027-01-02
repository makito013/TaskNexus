// The languages of the interface. Pure data: the build script reads this file too.

// The language embedded in the app: what the module is born in, and the last fallback of every other one.
export const BASE_LANGUAGE = 'pt-BR'

// In the order of the selector. Each name is written in its own language and is never translated.
export const LANGUAGES = [
  { code: 'pt-BR', name: 'Português (Brasil)' },
  { code: 'pt-PT', name: 'Português (Portugal)' },
  { code: 'en', name: 'English' },
  { code: 'es', name: 'Español' },
  { code: 'fr', name: 'Français' },
  { code: 'it', name: 'Italiano' },
  { code: 'zh-CN', name: '中文（简体）' },
]

// pt-BR with every text marked and about 35% longer, to see what was not extracted and what does not fit. Only with the
// preview on. A real tag ("en-XA" is the one reserved for this), so `Intl` accepts it.
export const PSEUDO_LANGUAGE = 'en-XA'

// What the person can use. Releasing the translations is changing this line (all the languages at once: with only some
// of them, a device in Spanish would open in English). It also turns the detection on, see languagePreference.js.
export const AVAILABLE_LANGUAGES = ['pt-BR']

// The languages whose catalogs must be complete for the test suite to pass.
export const REQUIRED_LANGUAGES = ['pt-BR', 'en']

// Where a text missing from a language comes from, in order.
export const FALLBACK_LANGUAGES = {
  'pt-PT': ['pt-BR'],
  en: ['pt-BR'],
  es: ['en', 'pt-BR'],
  fr: ['en', 'pt-BR'],
  it: ['en', 'pt-BR'],
  'zh-CN': ['en', 'pt-BR'],
}

export function languageName(code) {
  return LANGUAGES.find((language) => language.code === code)?.name ?? code
}
