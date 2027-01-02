// The catalogs: pt-BR comes with the app, each other language is one chunk, downloaded when it is used, whose gaps the build
// already filled (scripts/vite-locale-plugin.mjs). A catalog is { [namespace]: texts }.

import { BASE_LANGUAGE, PSEUDO_LANGUAGE } from './languages.js'

const baseFiles = import.meta.glob('./locales/pt-BR/*.json', { eager: true, import: 'default' })

export const baseCatalog = Object.fromEntries(
  Object.entries(baseFiles).map(([path, texts]) => [/([^/]+)\.json$/.exec(path)[1], texts]),
)

const loaders = {
  // Embedded: going back to it downloads nothing.
  [BASE_LANGUAGE]: async () => ({ default: baseCatalog }),
  'pt-PT': () => import('virtual:i18n-catalog/pt-PT'),
  en: () => import('virtual:i18n-catalog/en'),
  es: () => import('virtual:i18n-catalog/es'),
  fr: () => import('virtual:i18n-catalog/fr'),
  it: () => import('virtual:i18n-catalog/it'),
  'zh-CN': () => import('virtual:i18n-catalog/zh-CN'),
  [PSEUDO_LANGUAGE]: async () => ({ default: (await import('./pseudoCatalog.js')).pseudoCatalog(baseCatalog) }),
}

// Rejects when the language has no catalog or the download fails.
export async function loadCatalog(language) {
  const load = loaders[language]
  if (!load) throw new Error(`no catalog for "${language}"`)
  return (await load()).default
}

// CLDR picks "many" for a million in pt, es, fr and it. The catalogs may leave it out: it reads as "other".
export function withManyForms(texts) {
  const result = {}
  for (const [key, value] of Object.entries(texts)) {
    result[key] = value !== null && typeof value === 'object' ? withManyForms(value) : value
    if (!key.endsWith('_other')) continue
    const many = key.replace(/_other$/, '_many')
    if (!(many in texts)) result[many] = value
  }
  return result
}
