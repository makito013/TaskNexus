import { topModal } from '../../components/Dialog/modalStack.js'

// Where the focus goes in the Dashboard. The ids carry the id of the widget: two widgets may be of the same kind.
export const widgetTitleId = (id) => `v3-dash-title-${id}`
export const widgetMenuId = (id) => `v3-dash-menu-${id}`

// The one "Adicionar" on the screen: in the header, or in the empty state.
export const ADD_BUTTON_ID = 'v3-dash-add'

export const isFocusLost = () => !document.activeElement || document.activeElement === document.body

// In order of preference. The way out of the dialog is always there.
const DIALOG_TARGETS = ['[data-autofocus]', '.v3-dialog__body input:not([disabled])', '.v3-dialog__close']

// For a toast button that is about to leave with its toast. The focus goes to the heading of whatever screen is open (the
// "Desfazer" works on all of them) or, with a modal on top, into it: the page behind is inert and refuses the focus.
// -> the element that now has the focus.
export function focusAwayFromToast() {
  const modal = topModal()
  const target = modal
    ? DIALOG_TARGETS.map((selector) => modal.querySelector(selector)).find(Boolean)
    : document.querySelector('.v3-shell__screen h1')
  target?.focus()
  return document.activeElement
}
