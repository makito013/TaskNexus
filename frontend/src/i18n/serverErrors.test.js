import { afterEach, describe, expect, it } from 'vitest'
import { installCatalog, showLanguage } from './index.js'
import { loadCatalog } from './catalogs.js'
import { commandDescription, toolLabel, variableLabel } from './serverCatalogs.js'
import { describeFolderProblem, describeServerError, readServerError } from './serverErrors.js'

installCatalog('en', await loadCatalog('en'))
installCatalog('en', {
  serverErrors: { codes: {
    column_name_in_use: 'There is already a column called “{{label}}”.',
    too_many_one: '{{count}} file is too big.',
    too_many_other: '{{count}} files are too big.',
  } },
  serverCatalogs: { tools: { Read: 'Read files' }, variables: { 'card.title': 'Card title' }, commands: { clear: 'Start over' } },
})

const failure = (body) => Object.assign(new Error('HTTP 400'), readServerError(body))

afterEach(() => showLanguage('pt-BR'))

describe('readServerError', () => {
  it.each([
    [{ detail: 'Nome em uso', code: 'in_use', params: { label: 'X' } }, { code: 'in_use', params: { label: 'X' }, serverMessage: 'Nome em uso' }],
    [{ detail: { code: 'not_found', message: 'Sumiu' } }, { code: 'not_found', params: {}, serverMessage: 'Sumiu' }],
    [{ detail: { reason: 'ultima_coluna', message: 'É a última' } }, { code: 'ultima_coluna', params: {}, serverMessage: 'É a última' }],
    [{ success: false, error: 'Binário', code: 'binary' }, { code: 'binary', params: {}, serverMessage: 'Binário' }],
    [{ detail: [{ msg: 'Field required' }] }, { code: null, params: {}, serverMessage: 'Field required' }],
    [{ detail: 'Só texto' }, { code: null, params: {}, serverMessage: 'Só texto' }],
    [null, { code: null, params: {}, serverMessage: null }],
  ])('reads %j', (body, expected) => expect(readServerError(body)).toEqual(expected))
})

describe('describeServerError', () => {
  it('translates a known code with its parameters', async () => {
    await showLanguage('en')
    expect(describeServerError(failure({ detail: 'pt', code: 'column_name_in_use', params: { label: '{{x}} $t(a)' } })))
      .toEqual({ text: 'There is already a column called “{{x}} $t(a)”.', serverDetail: null })
    expect(describeServerError(failure({ detail: 'pt', code: 'too_many', params: { count: 1 } })).text).toBe('1 file is too big.')
    expect(describeServerError(failure({ detail: 'pt', code: 'too_many', params: { count: 3 } })).text).toBe('3 files are too big.')
  })

  it('shows the message of the server for an unknown code in pt-BR', () => {
    expect(describeServerError(failure({ detail: 'Coluna em uso', code: 'new_code' }))).toEqual({ text: 'Coluna em uso', serverDetail: null })
  })

  it('shows the sentence of the screen and the original message in another language', async () => {
    await showLanguage('en')
    for (const code of ['new_code', 'constructor', 'codes.x', 'a:b']) {
      expect(describeServerError(failure({ detail: 'Coluna em uso', code }), { fallbackKey: 'serverErrors:generic' })).toEqual({
        text: 'Could not complete the action. Try again.',
        serverDetail: 'Server detail: Coluna em uso',
      })
    }
  })

  it('keeps the message of the server when a plural text comes without its count', async () => {
    await showLanguage('en')
    for (const params of [undefined, { count: '3' }]) {
      expect(describeServerError(failure({ detail: 'Arquivos grandes', code: 'too_many', params }))).toEqual({
        text: 'Could not complete the action. Try again.',
        serverDetail: 'Server detail: Arquivos grandes',
      })
    }
  })

  it('never shows a bare status, and survives anything', async () => {
    for (const error of [new Error('HTTP 500'), new Error(''), {}, null, undefined]) {
      expect(describeServerError(error)).toEqual({ text: 'Não foi possível concluir a ação. Tente de novo.', serverDetail: null })
    }
  })

  it('tells a network failure apart', async () => {
    const wrapped = Object.assign(new Error('Failed to fetch'), { code: 'network_error', status: 0 })
    for (const error of [new TypeError('Failed to fetch'), wrapped]) {
      expect(describeServerError(error)).toEqual({ text: 'Sem conexão com o servidor. Tente de novo.', serverDetail: null })
    }
    await showLanguage('en')
    expect(describeServerError(new TypeError('Failed to fetch')).text).toBe('Could not reach the server. Try again.')
  })
})

describe('describeFolderProblem', () => {
  it('writes the problem of a folder with its numbers, and keeps the message of an unknown one', async () => {
    await showLanguage('en')
    const problem = { path: 'x', code: 'too_long', message: 'Caminho muito longo', params: { max: 1024 } }
    expect(describeFolderProblem(problem)).toBe('The path is too long (maximum of 1024 characters).')
    expect(describeFolderProblem({ code: 'brand_new', message: 'Outro problema' })).toBe('Outro problema')
  })
})

describe('server catalogs', () => {
  it('translates by name and falls back to what the server sent', async () => {
    const label = 'Ler arquivos dentro das pastas do projeto'
    expect(toolLabel({ name: 'Read', label })).toBe(label)
    await showLanguage('en')
    expect(toolLabel({ name: 'Read', label })).toBe('Read files')
    expect(toolLabel({ name: 'toString', label: 'Outra' })).toBe('Outra')
    expect(variableLabel({ name: 'card.title', label: 'Nome do card' })).toBe('Card title')
  })

  it('translates the description of a command only when it is the default one', async () => {
    await showLanguage('en')
    expect(commandDescription({ name: 'clear', description: 'Recomeçar', description_is_default: true })).toBe('Start over')
    expect(commandDescription({ name: 'clear', description: 'Meu texto', description_is_default: false })).toBe('Meu texto')
  })
})
