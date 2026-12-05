import { useEffect, useId, useState, type KeyboardEvent, type MouseEvent } from 'react'
import { comboboxKey } from './combobox'

/**
 * Wires a text box and the suggestion list under it up as an ARIA combobox.
 * Focus stays in the text box the whole time; the highlighted suggestion is
 * announced through aria-activedescendant, the way native autocompletes work.
 * The caller still owns when the list shows and what picking does.
 */
export function useCombobox<T>(props: {
  /** Suggestions for the current text, whether or not the list is showing. */
  options: readonly T[]
  /** Whether the caller is showing the list right now. */
  open: boolean
  optionKey: (option: T) => string | number
  /** The text the suggestions were found for. A new search clears the highlight even if its keys repeat. */
  query: string
  onOpen: () => void
  onClose: () => void
  onPick: (option: T) => void
}) {
  const { options, open, optionKey, query, onOpen, onClose, onPick } = props
  const listId = useId()
  const optionId = (index: number) => `${listId}-option-${index}`
  // The highlight belongs to one search's suggestions; a new search starts with nothing highlighted.
  const signature = [query, ...options.map(optionKey)].join('\u0000')
  const [highlight, setHighlight] = useState({ signature, index: -1 })
  const expanded = open && options.length > 0
  const active = expanded && highlight.signature === signature ? highlight.index : -1

  useEffect(() => {
    if (active >= 0) document.getElementById(optionId(active))?.scrollIntoView({ block: 'nearest' })
    // optionId only depends on listId, which never changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active])

  const pick = (index: number) => {
    const option = options[index]
    if (option !== undefined) onPick(option)
  }

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing || e.altKey || e.ctrlKey || e.metaKey) return
    const action = comboboxKey(e.key, { open: expanded, active, count: options.length })
    switch (action.type) {
      case 'none':
        return
      case 'open':
        e.preventDefault()
        onOpen()
        setHighlight({ signature, index: action.active })
        return
      case 'move':
        e.preventDefault()
        setHighlight({ signature, index: action.active })
        return
      case 'pick':
        // Picking a suggestion must not also submit the form around the text box.
        e.preventDefault()
        setHighlight({ signature, index: -1 })
        pick(action.index)
        return
      case 'close':
        e.preventDefault()
        setHighlight({ signature, index: -1 })
        onClose()
        return
    }
  }

  return {
    inputProps: {
      role: 'combobox' as const,
      'aria-autocomplete': 'list' as const,
      'aria-expanded': expanded,
      'aria-controls': expanded ? listId : undefined,
      'aria-activedescendant': active >= 0 ? optionId(active) : undefined,
      onKeyDown,
    },
    listProps: { id: listId, role: 'listbox' as const },
    optionProps: (index: number) => ({
      id: optionId(index),
      role: 'option' as const,
      'aria-selected': index === active,
      // Keep focus in the text box so the click lands before the box's blur closes the list.
      onMouseDown: (e: MouseEvent) => e.preventDefault(),
      onClick: () => pick(index),
    }),
  }
}
