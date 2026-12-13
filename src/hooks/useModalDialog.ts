import { useEffect, useRef, type RefObject } from 'react'

// Accessible dialog behavior shared by the home and map dialogs: move focus
// into the dialog on open, trap Tab within it, lock background scroll, close
// on Escape, and restore focus to the trigger element on close.
export function useModalDialog<T extends HTMLElement = HTMLDivElement>(
  isOpen: boolean,
  onClose: () => void,
  { modal = true, lockScroll = modal, returnFocus }: { modal?: boolean; lockScroll?: boolean; returnFocus?: RefObject<HTMLElement | null> } = {},
) {
  const dialogRef = useRef<T | null>(null)
  const onCloseRef = useRef(onClose)
  useEffect(() => {
    onCloseRef.current = onClose
  }, [onClose])

  useEffect(() => {
    if (!isOpen) return
    const dialog = dialogRef.current
    const trigger = document.activeElement as HTMLElement | null
    const restoreFocus = () => (returnFocus?.current ?? trigger)?.focus()

    const focusable = (): HTMLElement[] => {
      if (!dialog) return []
      const nodes = dialog.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), textarea, input, select, [tabindex]:not([tabindex="-1"])',
      )
      return Array.from(nodes).filter((el) => el.offsetParent !== null)
    }

    const firstFocusable = dialog?.querySelector<HTMLElement>('[data-dialog-focus]') ?? focusable()[0] ?? dialog
    if (!dialog?.contains(document.activeElement)) firstFocusable?.focus()

    const prevOverflow = document.body.style.overflow
    if (lockScroll) document.body.style.overflow = 'hidden'

    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || dialog?.closest('[inert]')) return
      if (e.key === 'Escape') {
        e.preventDefault()
        onCloseRef.current()
        return
      }
      if (!modal || e.key !== 'Tab') return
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
      } else if (e.shiftKey && (active === first || !active || !items.includes(active))) {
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
      if (lockScroll) document.body.style.overflow = prevOverflow
      restoreFocus()
    }
  }, [isOpen, modal, lockScroll, returnFocus])

  return dialogRef
}
