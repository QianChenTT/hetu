// What every Ariakit layer takes, so the layers of the window alone decide when one closes and where focus goes after
// it, and the page's own scrolling, style and what covers it stay as they are
export const held = {
  autoFocusOnHide: false,
  hideOnEscape: false,
  hideOnInteractOutside: false,
  preventBodyScroll: false,
  backdrop: false,
  unmountOnHide: true,
  portal: true,
} as const

// One drawn beside what opened it
export const beside = { ...held, fixed: true, gutter: 4 } as const
