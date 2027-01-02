// Reads a source file as a tree, for the rules of rules.js.
import { parse } from '@babel/parser'

const SKIPPED_KEYS = new Set(['loc', 'start', 'end', 'extra', 'errors', 'comments', 'tokens', 'leadingComments', 'trailingComments', 'innerComments'])

export function parseSource(source) {
  return parse(source, { sourceType: 'module', plugins: ['jsx'] })
}

// Calls visit(node, ancestors) for every node; `ancestors` goes from the closest to the root, each { node, key }, where `key`
// is the property of that node the path goes through.
export function walk(ast, visit) {
  const go = (node, ancestors) => {
    visit(node, ancestors)
    for (const [key, value] of Object.entries(node)) {
      if (SKIPPED_KEYS.has(key)) continue
      for (const child of Array.isArray(value) ? value : [value]) {
        if (typeof child?.type === 'string') go(child, [{ node, key }, ...ancestors])
      }
    }
  }
  go(ast.program, [])
}

// The text a node holds, or null: a string, a template (each expression becomes "{}") or the text between tags.
export function textOf(node) {
  if (node.type === 'StringLiteral') return node.value
  if (node.type === 'JSXText') return node.value.replace(/\s+/g, ' ').trim()
  if (node.type === 'TemplateLiteral') return node.quasis.map((part) => part.value.cooked ?? '').join('{}')
  return null
}

// The local names of what a file imports from the specifiers that `matches` accepts: Map local -> imported name.
export function importedNames(ast, matches) {
  const names = new Map()
  for (const statement of ast.program.body) {
    if (statement.type !== 'ImportDeclaration' || !matches(statement.source.value)) continue
    for (const item of statement.specifiers) names.set(item.local.name, item.imported?.name ?? '*')
  }
  return names
}
