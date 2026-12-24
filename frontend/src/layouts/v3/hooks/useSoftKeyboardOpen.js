import { useEffect, useState } from 'react'
import { KEYBOARD_VISIBLE_RATIO } from '../modules/chat/viewport.js'

// The visible height is multiplied by the zoom: a page zoomed in also shows less of itself, with no keyboard.
const isOpen = (viewport) => viewport.height * viewport.scale < window.innerHeight * KEYBOARD_VISIBLE_RATIO

// Whether the soft keyboard covers part of the screen, on any route. False where the browser cannot tell.
export function useSoftKeyboardOpen() {
  const [open, setOpen] = useState(() => Boolean(window.visualViewport && isOpen(window.visualViewport)))

  useEffect(() => {
    const viewport = window.visualViewport
    if (!viewport) return undefined
    const update = () => setOpen(isOpen(viewport))
    update()
    viewport.addEventListener('resize', update)
    viewport.addEventListener('scroll', update)
    return () => {
      viewport.removeEventListener('resize', update)
      viewport.removeEventListener('scroll', update)
    }
  }, [])

  return open
}
