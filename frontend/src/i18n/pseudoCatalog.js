// Turns the pt-BR catalog into the pseudo-language: "Salvar" -> "⟦Salvar lo⟧". The variables, tags and plural forms stay.
const FILLER = 'lorem ipsum dolor sit amet '
const EXTRA_LENGTH = 0.35

export function pseudoText(text) {
  const extra = Math.max(1, Math.round(text.replace(/\{\{.*?\}\}|<.*?>/g, '').length * EXTRA_LENGTH))
  return `⟦${text} ${FILLER.repeat(Math.ceil(extra / FILLER.length)).slice(0, extra).trim()}⟧`
}

export function pseudoCatalog(texts) {
  return Object.fromEntries(Object.entries(texts).map(([key, value]) => (
    [key, typeof value === 'string' ? pseudoText(value) : pseudoCatalog(value)]
  )))
}
