// While an input method composes (Chinese, Japanese, accents on some keyboards) the keys belong to it: Enter confirms the
// characters and must not send or save. `keyCode` 229 covers the browsers that end the composition before this keydown.
// Takes a React or a native keyboard event, and says nothing about which key it is.
export function isComposingEvent(event) {
  const native = event.nativeEvent ?? event
  return native.isComposing === true || native.keyCode === 229
}
