import { useEffect, useRef } from 'react'

// Accessible dialog behavior shared by the home and map dialogs: move focus
// into the dialog on open, trap Tab within it, lock background scroll, close
// on Escape, and restore focus to the trigger element on close.
export function useModalDialog(isOpen: boolean, onClose: () => void) {
  const dialogRef = useRef<HTMLDivElement | null>(null)
  const onCloseRef = useRef(onClose)
  useEffect(() => {
    onCloseRef.current = onClose
  }, [onClose])

  useEffect(() => {
    if (!isOpen) return
    const dialog = dialogRef.current
    const trigger = document.activeElement as HTMLElement | null

    const focusable = (): HTMLElement[] => {
      if (!dialog) return []
      const nodes = dialog.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), textarea, input, select, [tabindex]:not([tabindex="-1"])',
      )
      return Array.from(nodes).filter((el) => el.offsetParent !== null)
    }

    const firstFocusable = focusable()[0] ?? dialog
    firstFocusable?.focus()

    const prevOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onCloseRef.current()
        return
      }
      if (e.key !== 'Tab') return
      const items = focusable()
      if (items.length === 0) {
        e.preventDefault()
        dialog?.focus()
        return
      }
      const first = items[0]
      const last = items[items.length - 1]
      const active = document.activeElement as HTMLElement | null
      if (!dialog || !dialog.contains(active)) {
        e.preventDefault()
        const target = e.shiftKey ? last : first
        target.focus()
      } else if (e.shiftKey && active === first) {
        e.preventDefault()
        last.focus()
      } else if (!e.shiftKey && active === last) {
        e.preventDefault()
        first.focus()
      }
    }

    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('keydown', onKey)
      document.body.style.overflow = prevOverflow
      if (trigger && typeof trigger.focus === 'function') trigger.focus()
    }
  }, [isOpen])

  return dialogRef
}
