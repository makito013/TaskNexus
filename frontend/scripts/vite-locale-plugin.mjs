// Serves each language other than pt-BR as one module, `virtual:i18n-catalog/<language>`: its namespaces joined and its gaps
// filled from the fallback languages. A device downloads a single chunk, which already has every text.
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { FALLBACK_LANGUAGES } from '../src/i18n/languages.js'

const LOCALES_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'i18n', 'locales')
const PUBLIC_PREFIX = 'virtual:i18n-catalog/'
const RESOLVED_PREFIX = '\0i18n-catalog/'
const PLURAL_SUFFIX = /_(zero|one|two|few|many|other)$/

const isGroup = (value) => value !== null && typeof value === 'object'

// `texts` plus what only `fallback` has. The plural forms of a key go together: with `_other` the language has the key, and a
// form it does not list is one it does not need (copying the fallback's would show that language for that count alone).
export function fillGaps(texts, fallback) {
  const result = { ...texts }
  for (const [key, value] of Object.entries(fallback)) {
    if (isGroup(value)) {
      result[key] = fillGaps(isGroup(texts[key]) ? texts[key] : {}, value)
      continue
    }
    const suffix = PLURAL_SUFFIX.exec(key)
    const has = key in texts || (suffix !== null && `${key.slice(0, suffix.index)}_other` in texts)
    if (!has) result[key] = value
  }
  return result
}

function catalogFiles(language, localesDir) {
  let names
  try {
    names = readdirSync(path.join(localesDir, language))
  } catch (error) {
    // Not translated yet: everything comes from the fallback.
    if (error.code === 'ENOENT') return []
    throw error
  }
  return names.filter((name) => name.endsWith('.json')).map((name) => path.join(localesDir, language, name))
}

function readCatalog(language, localesDir) {
  return Object.fromEntries(catalogFiles(language, localesDir).map((file) => (
    [path.basename(file, '.json'), JSON.parse(readFileSync(file, 'utf8'))]
  )))
}

// { [namespace]: texts } with no gap left.
export function buildCatalog(language, localesDir = LOCALES_DIR) {
  return FALLBACK_LANGUAGES[language].reduce(
    (catalog, fallback) => fillGaps(catalog, readCatalog(fallback, localesDir)),
    readCatalog(language, localesDir),
  )
}

export function localePlugin({ localesDir = LOCALES_DIR } = {}) {
  return {
    name: 'tasknexus-locales',
    resolveId(id) {
      return id.startsWith(PUBLIC_PREFIX) ? RESOLVED_PREFIX + id.slice(PUBLIC_PREFIX.length) : null
    },
    load(id) {
      if (!id.startsWith(RESOLVED_PREFIX)) return null
      const language = id.slice(RESOLVED_PREFIX.length)
      if (!Object.hasOwn(FALLBACK_LANGUAGES, language)) throw new Error(`unknown language in ${PUBLIC_PREFIX}${language}`)
      for (const source of [language, ...FALLBACK_LANGUAGES[language]]) {
        for (const file of catalogFiles(source, localesDir)) this.addWatchFile(file)
      }
      return `export default ${JSON.stringify(buildCatalog(language, localesDir))}`
    },
  }
}
