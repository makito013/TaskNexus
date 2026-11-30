import { describe, it, expect } from 'vitest'
import { PROJECTS_HOME_PATH, UNASSIGNED_PATH, routeForPath, workspacePath } from './modules.js'

const workspaceRoute = (workspaceKey) => ({ moduleId: 'projects', view: 'workspace', sessionKey: null, workspaceKey })

describe('routeForPath: the workspace routes of Projetos', () => {
  it.each([
    ['/projects/w/Pessoal', 'Pessoal'],
    ['/projects/w/.w12', '.w12'],
    ['/projects/w/RD_Station/', 'RD_Station'],
    ['/projects/w/Meu%20Trabalho', 'Meu Trabalho'],
    ['/projects/w/' + 'a'.repeat(200), 'a'.repeat(200)],
    ['/projects/w/' + 'a'.repeat(512), 'a'.repeat(512)],
    ['/projects/w/Projetos..antigos', 'Projetos..antigos'],
    ['/projects/w/a..', 'a..'],
    ['/projects/w/..a', '..a'],
    ['/projects/w/...', '...'],
  ])('accepts %s', (pathname, key) => {
    expect(routeForPath(pathname)).toEqual(workspaceRoute(key))
  })

  it('maps /projects/unassigned to the "outside every workspace" scope', () => {
    expect(routeForPath('/projects/unassigned')).toEqual(workspaceRoute('__none'))
    expect(routeForPath('/projects/unassigned/')).toEqual(workspaceRoute('__none'))
  })

  it.each([
    ['no key', '/projects/w'],
    ['an empty key', '/projects/w/'],
    ['an encoded slash', '/projects/w/a%2Fb'],
    ['an encoded backslash', '/projects/w/a%5Cb'],
    ['a dot-dot segment', '/projects/w/..'],
    ['a single dot segment', '/projects/w/.'],
    ['an encoded single dot', '/projects/w/%2E'],
    ['an encoded dot-dot', '/projects/w/%2E%2E'],
    ['an encoded question mark', '/projects/w/a%3Fb'],
    ['an encoded hash', '/projects/w/a%23b'],
    ['a control character', '/projects/w/a%00b'],
    ['a newline', '/projects/w/a%0Ab'],
    ['a broken escape', '/projects/w/%E0%A4%A'],
    ['a key over 512 characters', '/projects/w/' + 'a'.repeat(513)],
  ])('refuses %s', (_label, pathname) => {
    expect(routeForPath(pathname)).toBeNull()
  })

  it('keeps /projects exactly as before (the screen route with three fields)', () => {
    expect(routeForPath('/projects')).toEqual({ moduleId: 'projects', view: 'screen', sessionKey: null })
    expect(routeForPath('/projects/')).toEqual({ moduleId: 'projects', view: 'screen', sessionKey: null })
  })

  it('keeps the chat route working beside the workspace ones', () => {
    expect(routeForPath('/projects/chat/Pessoal%2Fa%3A%3Aclaude')).toEqual({
      moduleId: 'projects', view: 'chat', sessionKey: 'Pessoal/a::claude',
    })
  })

  it('does not take other paths under /projects/ for a workspace', () => {
    expect(routeForPath('/projects/whatever')).toBeNull()
    expect(routeForPath('/projectsw/x')).toBeNull()
  })
})

describe('workspacePath', () => {
  it('is the inverse of the route for plain, spaced and slashed keys', () => {
    for (const key of ['Pessoal', '.w12', 'Meu Trabalho', 'Ação & café', 'Projetos..antigos', 'a'.repeat(512)]) {
      expect(routeForPath(workspacePath(key))).toEqual(workspaceRoute(key))
    }
  })

  it('encodes the key as a single segment', () => {
    expect(workspacePath('a/b')).toBe('/projects/w/a%2Fb')
    expect(workspacePath('Meu Trabalho')).toBe('/projects/w/Meu%20Trabalho')
  })

  it('sends the "outside every workspace" scope to /projects/unassigned', () => {
    expect(workspacePath('__none')).toBe(UNASSIGNED_PATH)
    expect(routeForPath(workspacePath('__none'))).toEqual(workspaceRoute('__none'))
  })

  it('exports the home path of the level 1', () => {
    expect(PROJECTS_HOME_PATH).toBe('/projects')
  })
})
