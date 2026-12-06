import { describe, it, expect } from 'vitest'
import { buildRegistryIndex } from '../projects/registryIndex.js'
import { routeForPath } from '../../modules.js'
import { chatBackTarget, chatEntryOf } from './chatBackTarget.js'

const PLACE = { status: 'ready', workspace: { key: 'Pessoal', name: 'Meu workspace' }, path: '/projects/w/Pessoal' }
const NO_PLACE = { status: 'ready', workspace: null, path: '/projects' }

describe('chatBackTarget', () => {
  it('names "Todos os chats" and keeps its query string', () => {
    expect(chatBackTarget({ from: '/projects/chats?q=deploy', place: PLACE })).toEqual({ path: '/projects/chats?q=deploy', label: 'Todos os chats' })
  })

  it('names the workspace of the chat when the screen came from is that workspace', () => {
    expect(chatBackTarget({ from: '/projects/w/Pessoal', place: PLACE })).toEqual({ path: '/projects/w/Pessoal', label: 'Meu workspace' })
  })

  it('calls another workspace just "Workspace" (its name is not known here)', () => {
    expect(chatBackTarget({ from: '/projects/w/Outro', place: PLACE })).toEqual({ path: '/projects/w/Outro', label: 'Workspace' })
  })

  it('names the Workspaces home and the other modules', () => {
    expect(chatBackTarget({ from: '/projects', place: PLACE }).label).toBe('Workspaces')
    expect(chatBackTarget({ from: '/tasks', place: PLACE })).toEqual({ path: '/tasks', label: 'Tarefas' })
  })

  it('with no known screen falls back to the workspace of the chat, and without one to /projects', () => {
    expect(chatBackTarget({ from: null, place: PLACE })).toEqual({ path: '/projects/w/Pessoal', label: 'Meu workspace' })
    expect(chatBackTarget({ from: null, place: NO_PLACE })).toEqual({ path: '/projects', label: 'Workspaces' })
  })

  it('while the registry loads the fallback is the path of the place with a generic name', () => {
    const loading = { status: 'loading', workspace: null, path: '/projects', pendingName: 'Pessoal' }
    expect(chatBackTarget({ from: null, place: loading })).toEqual({ path: '/projects', label: 'Workspaces' })
  })
})

describe('chatEntryOf: the list scope and the arrow come from the same screen', () => {
  const entry = (path, search = '') => chatEntryOf({ route: routeForPath(path), path, search })

  it('a chat route changes nothing', () => {
    expect(entry('/projects/chat/Pessoal%2Ftn-sandbox%3A%3Aclaude%3A%3Ak3x9q2')).toEqual({ origin: undefined, from: undefined })
  })

  it('"Todos os chats" marks "all" and is the screen to go back to, with its filters', () => {
    expect(entry('/projects/chats', '?q=deploy')).toEqual({ origin: 'all', from: '/projects/chats?q=deploy' })
  })

  it('any other routed screen clears "all" and is the screen to go back to', () => {
    expect(entry('/projects/w/Pessoal')).toEqual({ origin: null, from: '/projects/w/Pessoal' })
    expect(entry('/tasks')).toEqual({ origin: null, from: '/tasks' })
  })

  it('an unrouted path (the "/" of a push link) clears both, so they never disagree', () => {
    expect(entry('/', '?session=abc')).toEqual({ origin: null, from: null })
  })
})

describe('chatBackTarget: the workspace the user came from is another one', () => {
  const readyRegistry = {
    status: 'ready',
    index: buildRegistryIndex({
      seeded: null,
      workspaces: [
        { id: 1, key: 'Pessoal', name: 'Meu workspace', origin: 'seed', archived: false, projects: [] },
        { id: 2, key: 'Outro', name: 'Time de dados', origin: 'seed', archived: false, projects: [] },
      ],
    }),
  }
  const FROM = '/projects/w/Outro'

  it('uses its name once the registry is ready', () => {
    expect(chatBackTarget({ from: FROM, place: PLACE, registry: readyRegistry })).toEqual({ path: FROM, label: 'Time de dados' })
  })

  it('keeps the stored path and a generic label while the registry loads or has failed', () => {
    for (const status of ['loading', 'failed']) {
      expect(chatBackTarget({ from: FROM, place: NO_PLACE, registry: { status, index: null } })).toEqual({ path: FROM, label: 'Workspace' })
    }
  })

  it('keeps the stored path and a generic label when the registry does not know that workspace', () => {
    expect(chatBackTarget({ from: '/projects/w/Sumiu', place: PLACE, registry: readyRegistry })).toEqual({ path: '/projects/w/Sumiu', label: 'Workspace' })
  })

  it('keeps the stored path when the chat has no workspace of its own (place.workspace is null)', () => {
    expect(chatBackTarget({ from: FROM, place: NO_PLACE, registry: readyRegistry })).toEqual({ path: FROM, label: 'Time de dados' })
  })

  it('names the workspace of the chat even with a trailing slash in the stored path', () => {
    expect(chatBackTarget({ from: '/projects/w/Pessoal/', place: PLACE, registry: readyRegistry })).toEqual({ path: '/projects/w/Pessoal/', label: 'Meu workspace' })
  })

  it('without a registry at all it still keeps the stored path', () => {
    expect(chatBackTarget({ from: FROM, place: PLACE })).toEqual({ path: FROM, label: 'Workspace' })
  })

  it('a stored path that is no screen of the app leads to the workspace of the chat instead', () => {
    expect(chatBackTarget({ from: '/nao-existe', place: PLACE })).toEqual({ path: '/projects/w/Pessoal', label: 'Meu workspace' })
    expect(chatBackTarget({ from: '/nao-existe', place: NO_PLACE })).toEqual({ path: '/projects', label: 'Workspaces' })
  })
})
