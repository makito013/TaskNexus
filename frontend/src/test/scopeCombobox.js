// Test helpers for the Projeto combobox (ScopeCombobox / ProjectScopeSelect): the trigger, the text it shows and a
// click-through choice. Options are matched by the START of their name, because a badge ("1 esperando você") is
// part of the accessible name of an option.
import { fireEvent, screen } from '@testing-library/react'

export const scopeCombobox = () => screen.getByRole('combobox', { name: /^Projeto/ })
export const findScopeCombobox = () => screen.findByRole('combobox', { name: /^Projeto/ })
export const scopeValue = (trigger = scopeCombobox()) => trigger.querySelector('.v3-scope-combobox__value')?.textContent ?? ''

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

export function chooseScope(name, trigger = scopeCombobox()) {
  fireEvent.click(trigger)
  fireEvent.click(screen.getByRole('option', { name: new RegExp(`^${escapeRegExp(name)}`) }))
}
