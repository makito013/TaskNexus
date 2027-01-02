import { expect, it } from 'vitest'
import { isComposingEvent } from './imeComposition.js'

it.each([
  ['a native event in composition', { key: 'Enter', isComposing: true }, true],
  ['a React event in composition', { key: 'Enter', nativeEvent: { isComposing: true } }, true],
  ['the key code of an input method', { nativeEvent: { isComposing: false, keyCode: 229 } }, true],
  ['a plain Enter', { nativeEvent: { isComposing: false, keyCode: 13 } }, false],
])('%s', (_, event, composing) => expect(isComposingEvent(event)).toBe(composing))
