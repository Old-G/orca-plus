// Custom build (hq-plus-views): how HQ+'s stylesheet is switched — the root's class and the two attributes
// on <html>. The Mac and the phone page set them with the same calls.
import { HQ_PLUS_DECOR_ATTRIBUTE, type HqPlusDecor } from '../hq-plus-decor'
import { HQ_PLUS_PALETTE_ATTRIBUTE, type HqPlusPalette } from '../hq-plus-palette'

export function hqPlusRootClass(dark: boolean, extra?: string): string {
  return ['hq-plus', dark ? 'dark' : null, extra ?? null].filter(Boolean).join(' ')
}

/** Joins what is set, in order. Unlike the Mac's `cn` it settles no conflict: write one class or the other. */
export function hqPlusClasses(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(' ')
}

/** Custom build (hq-palette): the palette goes on <html>, not on the root, because menus portal out of the
 *  HQ+ root. Classic leaves no attribute at all, so nothing in hq-plus-palette.css or hq-plus-midnight.css matches. */
export function applyHqPlusPalette(
  root: Pick<Element, 'setAttribute' | 'removeAttribute'>,
  palette: HqPlusPalette
): void {
  if (palette === 'classic') {
    root.removeAttribute(HQ_PLUS_PALETTE_ATTRIBUTE)
  } else {
    root.setAttribute(HQ_PLUS_PALETTE_ATTRIBUTE, palette)
  }
}

/** Custom build (hq-decor): same as the palette — on <html>, `full` leaves no attribute. */
export function applyHqPlusDecor(
  root: Pick<Element, 'setAttribute' | 'removeAttribute'>,
  decor: HqPlusDecor
): void {
  if (decor === 'calm') {
    root.setAttribute(HQ_PLUS_DECOR_ATTRIBUTE, decor)
  } else {
    root.removeAttribute(HQ_PLUS_DECOR_ATTRIBUTE)
  }
}
