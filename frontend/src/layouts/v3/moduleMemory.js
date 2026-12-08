import { moduleById } from './modules.js'

// The "alt+tab" memory of the shell: where each module was last left, so that clicking its item on the rail brings the
// person back to the same screen. Memory only (a reload opens every module on its entry). Pure: AppV3 keeps the record.

// What the shell remembers about the screen it is on: path + query string, or null when it is not to be remembered
// (no route, and a chat: a conversation is never a place to come back to from the rail; the chat has its own "‹" arrow).
export function locationToRemember({ route, path, search }) {
  if (!route || route.view === 'chat') return null
  return path + search
}

// Where clicking a module of the rail goes: { to, arrival }. With a remembered location the arrival is 'restore' (the
// screen was left on purpose: nothing saved on the device is applied over it); without one it is the module's own entry
// ('entry': Projetos applies the scope saved on this device). `memory` maps moduleId to a remembered address.
// Null for a module that does not exist.
export function moduleEntryTarget({ moduleId, memory }) {
  const target = moduleById(moduleId)
  if (!target) return null
  const remembered = memory?.[moduleId]
  return remembered ? { to: remembered, arrival: 'restore' } : { to: target.path, arrival: 'entry' }
}
