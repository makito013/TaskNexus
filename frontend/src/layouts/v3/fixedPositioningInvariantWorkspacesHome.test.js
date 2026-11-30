// Guard of the `position: fixed` invariant for the files the Workspaces track adds to the v3 chain
// (ADR-07): the Workspaces home, the level 2 header and the states they share are ancestors of the terminal
// panel's route, so none of them may declare a property that creates a containing block (transform,
// filter, will-change, contain, ...). Same scanner as fixedPositioningInvariantV3.test.js.
import { describe, it, expect } from 'vitest'
import {
  FORBIDDEN_PROPERTIES,
  declaredPropertyNames,
  readSourceRelativeTo,
} from '../../test/fixedPositioningScan.js'

const WORKSPACES_CHAIN_SOURCES = [
  './modules/projects/WorkspacesHome.jsx',
  './modules/projects/Workspaces.css',
  './modules/projects/WorkspaceHeader.jsx',
  './modules/projects/ProjectsStates.jsx',
  './modules/projects/ChatsTab.jsx',
]

const offendersIn = (source) =>
  declaredPropertyNames(source).filter((name) => FORBIDDEN_PROPERTIES.has(name))

describe('fixed-positioning invariant on the Workspaces files', () => {
  it.each(WORKSPACES_CHAIN_SOURCES)('declares no containing-block-creating property in %s', (relativePath) => {
    const offenders = offendersIn(readSourceRelativeTo(import.meta.url, relativePath))
    expect(
      offenders,
      `${relativePath} declares ${offenders.join(', ')}: it creates a containing block and would shift `
        + 'every position: fixed descendant.',
    ).toEqual([])
  })

  it('would flag a transform on a card (control)', () => {
    expect(offendersIn('.v3-ws-card:hover { transform: translateY(-1px); }')).toEqual(['transform'])
  })
})
