// Guard of the `position: fixed` invariant for the files the "Todos os chats" track adds to the v3 chain: the
// screen, its list, the row and the navigation sit under the shell, so none of them may declare a property that
// creates a containing block (transform, filter, will-change, contain, ...). Same scanner as
// fixedPositioningInvariantWorkspacesHome.test.js. Later phases append their own files to the list.
import { describe, it, expect } from 'vitest'
import {
  FORBIDDEN_PROPERTIES,
  declaredPropertyNames,
  readSourceRelativeTo,
} from '../../test/fixedPositioningScan.js'

const ALL_CHATS_CHAIN_SOURCES = [
  './modules/projects/AllChatsScreen.jsx',
  './modules/projects/AllChatsNav.jsx',
  './modules/projects/ChatDirectory.jsx',
  './modules/projects/ChatRowItem.jsx',
  './modules/projects/ChatFilterBar.jsx',
  './modules/projects/ChatsTab.jsx',
  './modules/projects/NewChatPlus.jsx',
  './modules/projects/workspaceChats.js',
  './modules/projects/useNewChatLauncher.js',
  './modules/projects/chatDirectory.js',
  './modules/projects/chatDirectoryQuery.js',
  './modules/projects/Workspaces.css',
  './modules/projects/WorkspaceChatColumn.jsx',
  './modules/projects/columnState.js',
  './modules/projects/ProjectsScreen.css',
]

const offendersIn = (source) =>
  declaredPropertyNames(source).filter((name) => FORBIDDEN_PROPERTIES.has(name))

describe('fixed-positioning invariant on the "Todos os chats" files', () => {
  it.each(ALL_CHATS_CHAIN_SOURCES)('declares no containing-block-creating property in %s', (relativePath) => {
    const offenders = offendersIn(readSourceRelativeTo(import.meta.url, relativePath))
    expect(
      offenders,
      `${relativePath} declares ${offenders.join(', ')}: it creates a containing block and would shift `
        + 'every position: fixed descendant.',
    ).toEqual([])
  })

  it('would flag a transform on a chip (control)', () => {
    expect(offendersIn('.v3-allchats__chip:hover { transform: translateY(-1px); }')).toEqual(['transform'])
  })
})
