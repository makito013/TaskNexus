import { describe, it, expect } from 'vitest'
import { legacyRedirectFor, moduleForPath, projectsMonitorPath, routeForPath } from './modules.js'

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

describe('routeForPath — Automações', () => {
  const base = { moduleId: 'automations', view: 'automations', sessionKey: null }

  it('resolves the three tabs, with or without a trailing slash', () => {
    expect(routeForPath('/automations')).toEqual({ ...base, tab: 'list', automationId: null })
    expect(routeForPath('/automations/')).toEqual({ ...base, tab: 'list', automationId: null })
    expect(routeForPath('/automations/runs')).toEqual({ ...base, tab: 'runs', automationId: null })
    expect(routeForPath('/automations/activity/')).toEqual({ ...base, tab: 'activity', automationId: null })
  })

  it('resolves the editor of a new automation and of an existing one', () => {
    expect(routeForPath('/automations/new')).toEqual({ ...base, tab: 'editor', automationId: null })
    expect(routeForPath('/automations/7')).toEqual({ ...base, tab: 'editor', automationId: 7 })
  })

  it('resolves the copy of an existing automation (card 410)', () => {
    expect(routeForPath('/automations/7/clone')).toEqual({ ...base, tab: 'editor', automationId: null, cloneFromId: 7 })
    expect(routeForPath('/automations/7/clone/')).toEqual({ ...base, tab: 'editor', automationId: null, cloneFromId: 7 })
  })

  it.each(['/automations/0/clone', '/automations/new/clone', '/automations/7/clone/x', '/automations/07/clone', '/automations/0', '/automations/-1', '/automations/07', '/automations/1.5', '/automations/abc', '/automations/7/runs', '/automations/99999999999999999999', '/automations/constructor', '/automations/__proto__'])(
    '%s is no route',
    (path) => {
      expect(routeForPath(path)).toBeNull()
    },
  )

  it('sends the address of a copy with a malformed id to the list, and leaves a valid one alone (card 410)', () => {
    for (const path of ['/automations/0/clone', '/automations/abc/clone/', '/automations/new/clone', '/automations/7/clone/x']) {
      expect(legacyRedirectFor(path)).toBe('/automations')
    }
    expect(legacyRedirectFor('/automations/7/clone')).toBeNull()
    expect(legacyRedirectFor('/automations/whatever')).toBeNull()
  })

  it('moduleForPath still owns /automations', () => {
    expect(moduleForPath('/automations').id).toBe('automations')
    expect(moduleForPath('/automations/runs')).toBeNull()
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

describe('routeForPath — monitor of a project (phase F)', () => {
  it('resolves /projects/monitor/<key> to the monitor of that project, decoding the key once', () => {
    expect(routeForPath('/projects/monitor/Pessoal')).toEqual({ moduleId: 'projects', view: 'monitor', sessionKey: null, workspaceKey: 'Pessoal' })
    expect(routeForPath('/projects/monitor/Meu%20Projeto/')).toMatchObject({ view: 'monitor', workspaceKey: 'Meu Projeto' })
    expect(routeForPath('/projects/monitor/a%2525b')).toMatchObject({ workspaceKey: 'a%25b' })
  })

  it('resolves the bare /projects/monitor to the monitor with no project chosen', () => {
    expect(routeForPath('/projects/monitor')).toEqual({ moduleId: 'projects', view: 'monitor', sessionKey: null, workspaceKey: '' })
  })

  it('is no route for a key the app could never make, nor for "Sem projeto"', () => {
    expect(routeForPath('/projects/monitor/..')).toBeNull()
    expect(routeForPath('/projects/monitor/a%2Fb')).toBeNull()
    expect(routeForPath('/projects/monitor/%E0%A4%A')).toBeNull()
    expect(routeForPath('/projects/monitor/__none')).toBeNull()
  })

  it('builds the path of the monitor of a project and of none', () => {
    expect(projectsMonitorPath('Meu Projeto')).toBe('/projects/monitor/Meu%20Projeto')
    expect(projectsMonitorPath('')).toBe('/projects/monitor')
    expect(routeForPath(projectsMonitorPath('a/b?c'))).toBeNull()
    expect(routeForPath(projectsMonitorPath('Finanças')).workspaceKey).toBe('Finanças')
  })
})
