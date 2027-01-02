// The catalogs: pt-BR comes with the app, each other language is downloaded when it is used.
// A catalog is { [namespace]: texts }.

function byNamespace(modules) {
  return Object.fromEntries(Object.entries(modules).map(([path, texts]) => [/([^/]+)\.json$/.exec(path)[1], texts]))
}

export const baseCatalog = byNamespace(import.meta.glob('./locales/pt-BR/*.json', { eager: true, import: 'default' }))

const lazyFiles = import.meta.glob(['./locales/*/*.json', '!./locales/pt-BR/*.json'], { import: 'default' })

// Rejects when the language has no catalog or the download fails.
export async function loadCatalog(language) {
  const files = Object.keys(lazyFiles).filter((path) => path.startsWith(`./locales/${language}/`))
  if (files.length === 0) throw new Error(`no catalog for "${language}"`)
  const loaded = await Promise.all(files.map(async (path) => [path, await lazyFiles[path]()]))
  return byNamespace(Object.fromEntries(loaded))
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
