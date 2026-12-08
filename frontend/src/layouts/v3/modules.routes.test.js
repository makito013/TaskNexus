import { describe, it, expect } from 'vitest'
import { legacyRedirectFor, moduleForPath, routeForPath } from './modules.js'

const KEY = 'Pessoal/tn-sandbox::claude::k3x9q2'

describe('routeForPath — retired all-chats screen', () => {
  it('no longer resolves /projects/chats (it is only a redirect now)', () => {
    expect(routeForPath('/projects/chats')).toBeNull()
    expect(routeForPath('/projects/chats/')).toBeNull()
    expect(routeForPath('/projects/chatsx')).toBeNull()
  })

  it('redirects /projects/chats (with or without a trailing slash) to /projects', () => {
    expect(legacyRedirectFor('/projects/chats')).toBe('/projects')
    expect(legacyRedirectFor('/projects/chats/')).toBe('/projects')
    expect(legacyRedirectFor('/projects')).toBeNull()
  })

  it('leaves the chat route alone', () => {
    expect(routeForPath('/projects/chat/abc')).toEqual({ moduleId: 'projects', view: 'chat', sessionKey: 'abc' })
  })
})

describe('routeForPath — Artefatos', () => {
  it('resolves /artifacts (with or without a trailing slash) to the Artefatos screen', () => {
    const artifacts = { moduleId: 'artifacts', view: 'artifacts', sessionKey: null }
    expect(routeForPath('/artifacts')).toEqual(artifacts)
    expect(routeForPath('/artifacts/')).toEqual(artifacts)
  })

  it('creates no sub-route and no legacy redirect', () => {
    expect(routeForPath('/artifacts/abc')).toBeNull()
    expect(legacyRedirectFor('/artifacts')).toBeNull()
  })
})

describe('routeForPath — Todos', () => {
  it('resolves /projects (with or without a trailing slash) to the project screen scoped to every project', () => {
    const todos = { moduleId: 'projects', view: 'workspace', sessionKey: null, workspaceKey: '' }
    expect(routeForPath('/projects')).toEqual(todos)
    expect(routeForPath('/projects/')).toEqual(todos)
  })
})

describe('routeForPath', () => {
  it('resolves the chat route and decodes the key once', () => {
    expect(routeForPath(`/projects/chat/${encodeURIComponent(KEY)}`)).toEqual({
      moduleId: 'projects',
      view: 'chat',
      sessionKey: KEY,
    })
  })

  it('ignores a trailing slash', () => {
    expect(routeForPath('/projects/chat/abc/')).toEqual({ moduleId: 'projects', view: 'chat', sessionKey: 'abc' })
    expect(routeForPath('/projects/chat/abc///')).toMatchObject({ sessionKey: 'abc' })
  })

  it('does not decode a second time', () => {
    expect(routeForPath('/projects/chat/a%2520b').sessionKey).toBe('a%20b')
  })

  it('keeps raw slashes of the key', () => {
    expect(routeForPath('/projects/chat/Pessoal/tn::claude').sessionKey).toBe('Pessoal/tn::claude')
  })

  it('is null for an empty key', () => {
    expect(routeForPath('/projects/chat/')).toBeNull()
    expect(routeForPath('/projects/chat')).toBeNull()
    expect(routeForPath('/projects/chat//')).toBeNull()
  })

  it('is null for a malformed escape', () => {
    expect(routeForPath('/projects/chat/%E0%A4%A')).toBeNull()
  })

  it('answers like moduleForPath for every other path', () => {
    expect(routeForPath('/tasks')).toEqual({ moduleId: 'tasks', view: 'screen', sessionKey: null })
    for (const path of ['/', '/tarefas', '/dev/gallery', '/projects/chatty', '/projects/other', '/chat/abc']) {
      expect(routeForPath(path)).toBeNull()
      expect(moduleForPath(path)).toBeNull()
    }
  })

  it('leaves moduleForPath untouched: the chat path is not a module path', () => {
    expect(moduleForPath('/projects/chat/abc')).toBeNull()
  })
})
