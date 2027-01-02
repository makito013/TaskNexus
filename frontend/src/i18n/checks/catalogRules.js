// The rules over the catalogs. A catalog is { [namespace]: texts }; here it is read flat: "namespace:group.key" -> text.
import { BASE_LANGUAGE } from '../languages.js'

const PLURAL_SUFFIX = /_(zero|one|two|few|many|other)$/

export function flatten(texts, prefix = '') {
  return Object.entries(texts).flatMap(([key, value]) => (
    value !== null && typeof value === 'object'
      ? flatten(value, prefix === '' ? `${key}:` : `${prefix}${key}.`)
      : [[`${prefix}${key}`, value]]
  ))
}

// { base, form } of a key: a plural form only when the key has its "_other" too ("too_many" alone is a name, not a plural).
function splitKey(key, keys) {
  const suffix = PLURAL_SUFFIX.exec(key)
  const base = suffix && key.slice(0, suffix.index)
  return suffix && keys.has(`${base}_other`) ? { base, form: suffix[1] } : { base: key, form: '' }
}

// The keys of a catalog as the code writes them, without the plural forms.
export function codeKeys(catalog) {
  const keys = new Set(flatten(catalog).map(([key]) => key))
  return new Set([...keys].map((key) => splitKey(key, keys).base))
}

// Map base key -> Map form ('' when the text has no plural) -> text.
function groupForms(catalog) {
  const groups = new Map()
  const entries = flatten(catalog)
  const keys = new Set(entries.map(([key]) => key))
  for (const [key, text] of entries) {
    const { base, form } = splitKey(key, keys)
    if (!groups.has(base)) groups.set(base, new Map())
    groups.get(base).set(form, text)
  }
  return groups
}

// "many" is optional (see withManyForms). pt-BR needs "zero": CLDR says "0 pendente", and the app always said "0 pendentes".
export function requiredForms(language) {
  const { pluralCategories } = new Intl.PluralRules(language).resolvedOptions()
  return [...(language === BASE_LANGUAGE ? ['zero'] : []), ...pluralCategories.filter((form) => form !== 'many')]
}

const allMatches = (text, pattern) => [...String(text).matchAll(pattern)].map((match) => match[1].trim())
const partsOf = (forms, pattern) => [...new Set([...forms.values()].flatMap((text) => allMatches(text, pattern)))].sort().join(', ')
const VARIABLES = /\{\{([^}]+)\}\}/g
const TAGS = /<\/?(\w+)\s*\/?>/g

// What is wrong in a catalog, alone and against the base one: ["language key problem"].
export function catalogProblems(language, catalog, baseCatalog) {
  const problems = []
  const report = (key, problem) => problems.push(`${language} ${key} ${problem}`)
  const groups = groupForms(catalog)
  const baseGroups = groupForms(baseCatalog)
  for (const [key, forms] of groups) {
    for (const [form, text] of forms) {
      if (typeof text !== 'string' || text.trim() === '') report(form ? `${key}_${form}` : key, 'is empty')
    }
    if (!forms.has('') || forms.size > 1) {
      for (const form of requiredForms(language)) if (!forms.has(form)) report(key, `has no "${form}" form`)
    }
    const baseForms = baseGroups.get(key)
    if (!baseForms) {
      report(key, `does not exist in ${BASE_LANGUAGE}`)
      continue
    }
    if (forms.has('') !== baseForms.has('')) report(key, `is a plural in one language only`)
    if (partsOf(forms, VARIABLES) !== partsOf(baseForms, VARIABLES)) report(key, 'has other variables')
    if (partsOf(forms, TAGS) !== partsOf(baseForms, TAGS)) report(key, 'has other tags')
  }
  for (const key of baseGroups.keys()) if (!groups.has(key)) report(key, 'is missing')
  return problems
}
