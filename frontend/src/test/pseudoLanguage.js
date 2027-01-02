// Puts a test file in the pseudo-language. Import it BEFORE the screen: the modules of a screen copy their texts on import.
// Then `expect(findUnmarkedTexts(document.body, { allow })).toEqual([])`, where `allow` lists the data of the fixture (and
// what `Intl` wrote).
import { baseCatalog } from '../i18n/catalogs.js'
import { getLanguage, installCatalog, showLanguage } from '../i18n/index.js'
import { PSEUDO_LANGUAGE } from '../i18n/languages.js'
import { pseudoCatalog } from '../i18n/pseudoCatalog.js'

// Not awaited: with the catalog installed the change is immediate, and the next import must already see it.
installCatalog(PSEUDO_LANGUAGE, pseudoCatalog(baseCatalog))
showLanguage(PSEUDO_LANGUAGE)
if (getLanguage() !== PSEUDO_LANGUAGE) throw new Error('the pseudo-language is not active')

const ATTRIBUTES = ['aria-label', 'aria-description', 'aria-roledescription', 'aria-valuetext', 'title', 'placeholder', 'alt']
const LETTER = /\p{L}/u

// What is outside the marks, and how many marks are still open after it (a sentence with a <strong> inside spans nodes).
function outsideMarks(text, open = 0) {
  let depth = open
  let outside = ''
  for (const character of text) {
    if (character === '⟦') depth += 1
    else if (character === '⟧') depth -= 1
    else if (depth === 0) outside += character
  }
  return { outside: outside.trim(), depth }
}

export function findUnmarkedTexts(root, { allow = [] } = {}) {
  const found = []
  const check = (text, where) => {
    const allowed = allow.some((item) => (typeof item === 'string' ? item === text : item.test(text)))
    if (LETTER.test(text) && !allowed) found.push(`${where}: ${text}`)
  }

  const nodes = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  let open = 0
  while (nodes.nextNode()) {
    const { parentElement, data } = nodes.currentNode
    if (parentElement?.closest('style, script')) continue
    const { outside, depth } = outsideMarks(data, open)
    open = depth
    check(outside, 'text')
  }
  if (open !== 0) found.push('text: a marked text was cut, what follows it was not checked')

  for (const element of [root, ...root.querySelectorAll('*')]) {
    for (const name of ATTRIBUTES) {
      const value = element.getAttribute?.(name)
      if (value) check(outsideMarks(value).outside, name)
    }
  }
  return found
}
