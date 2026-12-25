import { createContext, useContext } from 'react'

// push({ text, kind: 'info' | 'error', action?: { label, onSelect }, durationMs = 6000, quiet?, onClose? }) -> id
//   durationMs: null  it never expires, does not count for the limit of toasts and is never pushed out by newer ones
//   quiet: true       no live role: the caller says it through useAnnounce()
//   onClose()         the person pressed "Dispensar aviso" (neither the action nor dismiss(id) calls it)
// dismiss(id)
// Outside a <ToastHost> both are no-ops: a screen that reports through a toast
// still renders (and is testable) without the host.
const NOOP = Object.freeze({ push: () => null, dismiss: () => {} })

export const ToastContext = createContext(NOOP)

export function useToast() {
  return useContext(ToastContext)
}
