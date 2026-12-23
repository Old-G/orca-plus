// Custom build (paper-theme): HQ+ follows Orca's theme — the ice-blue HUD while Orca is dark, «Paper»
// (hq-plus-paper.css) while it is light. Every HQ+ root takes its class from here; the `dark` class also
// keeps shared components (native chat, menus) dark inside it.
import { useLayoutEffect } from 'react'
import { useDocumentDarkTheme } from '@/hooks/theme/use-document-dark-theme'
import { useAppStore } from '@/store'
import { hqPlusPalette } from '../../../../../shared/hq-plus-palette'
import { hqPlusDecor } from '../../../../../shared/hq-plus-decor'
import {
  applyHqPlusDecor,
  applyHqPlusPalette,
  hqPlusRootClass
} from '../../../../../shared/hq-plus-views/hq-plus-look'

export { applyHqPlusDecor, applyHqPlusPalette, hqPlusRootClass }

export function useHqPlusRootClass(extra?: string): string {
  const palette = useAppStore((s) => hqPlusPalette(s.settings))
  const decor = useAppStore((s) => hqPlusDecor(s.settings))
  // Why not undone on unmount: several HQ+ roots can be mounted at once, and the rules only match inside
  // `.hq-plus`; every mount syncs the attribute again.
  useLayoutEffect(() => {
    applyHqPlusPalette(document.documentElement, palette)
  }, [palette])
  useLayoutEffect(() => {
    applyHqPlusDecor(document.documentElement, decor)
  }, [decor])
  return hqPlusRootClass(useDocumentDarkTheme(), extra)
}
