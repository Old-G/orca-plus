// Custom build (hq-board-fold, owner 02.12): a click on an Activity line opens the chat the message went
// to and shows that message there — found by its text in the opened chat, scrolled to and lit for a moment.
// Best effort: when the chat has not drawn the message (still loading, or far up), the chat stays at its end.
import { hqPlusCenterInside } from './hq-plus-scroll-inside'

const TRIES = 16
const EVERY_MS = 250
const LIT_MS = 2400
const SNIPPET_MAX = 48
const SNIPPET_MIN = 8

const flat = (text: string): string => text.replace(/\s+/g, ' ').trim().toLowerCase()

/** The words of an Activity line to look for in the chat: what came after «<chat> · », without the author.
 *  `message` (Codex 02.12): the text is the sent message itself, searched as it is. */
export function hqPlusRevealSnippet(text: string, message = false): string | null {
  const dot = message ? -1 : text.indexOf(' · ')
  const said = (dot !== -1 ? text.slice(dot + 3) : text)
    .replace(message ? /^$/ : /^[^:]{1,40}:\s+/, '')
    .replace(/…$/, '')
  const snippet = flat(said).slice(0, SNIPPET_MAX).trim()
  return snippet.length >= SNIPPET_MIN ? snippet : null
}

/** The deepest element under `root` whose text holds `snippet`. */
export function hqPlusFindText(root: ParentNode, snippet: string): HTMLElement | null {
  let best: HTMLElement | null = null
  for (const element of root.querySelectorAll<HTMLElement>('p, li, pre, blockquote, div, span')) {
    if (!flat(element.textContent ?? '').includes(snippet)) {
      continue
    }
    if (!best || best.contains(element)) {
      best = element
    }
  }
  return best
}

function scrollerOf(element: HTMLElement): HTMLElement | null {
  for (let node = element.parentElement; node; node = node.parentElement) {
    const { overflowY } = getComputedStyle(node)
    if ((overflowY === 'auto' || overflowY === 'scroll') && node.scrollHeight > node.clientHeight) {
      return node
    }
  }
  return null
}

/** After the chat opens on the right, finds the message in it, scrolls to it and lights it. */
export function hqPlusRevealInChat(text: string, message = false): void {
  const snippet = hqPlusRevealSnippet(text, message)
  if (!snippet) {
    return
  }
  let tries = 0
  const look = (): void => {
    tries += 1
    const pane = document.querySelector('.hqp-pane')
    const found = pane ? hqPlusFindText(pane, snippet) : null
    if (!found) {
      if (tries < TRIES) {
        window.setTimeout(look, EVERY_MS)
      }
      return
    }
    const scroller = scrollerOf(found)
    if (scroller) {
      hqPlusCenterInside(scroller, found)
    }
    found.classList.add('hqp-found')
    window.setTimeout(() => found.classList.remove('hqp-found'), LIT_MS)
  }
  // Why: the chat mounts in the next frames; the first look waits for it.
  window.setTimeout(look, EVERY_MS)
}
