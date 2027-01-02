// Proves that moving texts to the catalog did not change them: every pt-BR text that is new against the base must have
// existed there as a literal of the code. Usage: node scripts/verify-pt-br-catalog.mjs --base origin/main
// Prints the ones that did not and exits with 1. Sentences rebuilt on purpose, and new ones, go in the description of the PR.
import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { flatten } from '../src/i18n/checks/catalogRules.js'
import { parseSource, walk } from '../src/i18n/checks/ast.js'

const FRONTEND = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const CATALOG_DIR = 'src/i18n/locales/pt-BR'
const LETTER = /\p{L}/u
const squeeze = (text) => text.replace(/\s+/g, ' ')

// Every piece of text written in a source.
export function literalsOf(source) {
  const literals = []
  walk(parseSource(source), (node) => {
    if (node.type === 'StringLiteral' || node.type === 'JSXText') literals.push(squeeze(node.value))
    if (node.type === 'TemplateElement') literals.push(squeeze(node.value.cooked ?? ''))
  })
  return literals.filter((text) => LETTER.test(text))
}

// The parts of a catalog text that are in none of the literals. Variables and tags split it.
export function unknownParts(text, literals) {
  return text
    .split(/\{\{.*?\}\}|<\/?\w+\s*\/?>/)
    .map((part) => squeeze(part).trim())
    .filter((part) => LETTER.test(part) && !literals.some((literal) => literal.includes(part)))
}

const git = (...args) => execFileSync('git', args, { cwd: FRONTEND, encoding: 'utf8', maxBuffer: 2 ** 28 })

function filesAt(ref, folder) {
  return git('ls-tree', '-r', '--name-only', ref, '--', folder).split('\n').filter(Boolean)
}

function baseLiterals(ref) {
  return filesAt(ref, 'src')
    .filter((file) => /\.jsx?$/.test(file) && !/\.test\.jsx?$/.test(file))
    .flatMap((file) => literalsOf(git('show', `${ref}:./${file}`)))
}

const readTexts = (files, read) => flatten(Object.fromEntries(
  files.filter((file) => file.endsWith('.json')).map((file) => [path.basename(file, '.json'), JSON.parse(read(file))]),
))

function main() {
  const option = process.argv.indexOf('--base')
  const base = option === -1 ? 'origin/main' : process.argv[option + 1]
  const before = new Set(readTexts(filesAt(base, CATALOG_DIR), (file) => git('show', `${base}:./${file}`)).map(([, text]) => text))
  const folder = path.join(FRONTEND, CATALOG_DIR)
  const added = readTexts(readdirSync(folder), (file) => readFileSync(path.join(folder, file), 'utf8'))
    .filter(([, text]) => !before.has(text))
  const literals = added.length > 0 ? baseLiterals(base) : []
  const unknown = added.flatMap(([key, text]) => unknownParts(text, literals).map((part) => `${key}: "${part}"`))
  console.log(`${added.length} new pt-BR texts against ${base}, ${unknown.length} parts not found there`)
  for (const line of unknown) console.log(`  ${line}`)
  process.exitCode = unknown.length > 0 ? 1 : 0
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main()
