// The production sources of src/, for the checks.
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const SRC_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

const isProduction = (file) => /\.(js|jsx)$/.test(file)
  && !/\.test\.jsx?$/.test(file)
  && !file.startsWith('test/')
  && !file.startsWith('i18n/checks/')

let files = null

// [{ file, source }], with `file` relative to src/ and forward slashes.
export function productionSources() {
  files ??= readdirSync(SRC_DIR, { recursive: true })
    .map((file) => file.split(path.sep).join('/'))
    .filter(isProduction)
    .map((file) => ({ file, source: readFileSync(path.join(SRC_DIR, file), 'utf8') }))
  return files
}

export const isUnder = (file, folders) => folders.some((folder) => file === folder || file.startsWith(`${folder}/`))

// Runs a rule over files: ["file:line problem"].
export function problemsIn(sources, rule) {
  return sources.flatMap(({ file, source }) => rule(source).map(({ line, problem }) => `${file}:${line} ${problem}`))
}
