import type { KeyboardEvent } from 'react'

interface DisclosureOptions {
  expanded: boolean
  onToggle: () => void
  disabled?: boolean
}

// Makes a non-button container operable by keyboard and assistive technology:
// focusable, announced as an expandable button, and activated by Enter/Space.
export function disclosureProps({ expanded, onToggle, disabled = false }: DisclosureOptions) {
  return {
    role: 'button' as const,
    tabIndex: disabled ? -1 : 0,
    'aria-expanded': disabled ? undefined : expanded,
    'aria-disabled': disabled || undefined,
    onClick: () => {
      if (!disabled) onToggle()
    },
    onKeyDown: (e: KeyboardEvent<HTMLElement>) => {
      if (disabled || e.target !== e.currentTarget) return
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault()
        onToggle()
      }
    },
  }
}
