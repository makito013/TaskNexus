// Click handler of a real link (`<a href>`) that stays inside the app: a plain left click calls `go(path)`
// instead of reloading the page; a modified click (Ctrl/Cmd/Shift/Alt, middle button) is left to the browser,
// so "open in a new tab" and "copy link" keep working. `before` runs just before `go` (optional).
export function internalLinkHandler(go, path, before) {
  return (event) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    event.preventDefault()
    if (before) before()
    go(path)
  }
}
