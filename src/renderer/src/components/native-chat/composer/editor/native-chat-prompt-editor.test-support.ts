// Custom build (chat-continue-new): upstream removed this test helper (#46786); native-chat-continue-new-ask-send.test.tsx still uses it.
import { act } from '@testing-library/react'
import type { Editor } from '@tiptap/react'
import { promptText } from './native-chat-prompt-document'
import { promptTextContent } from '@/store/native-chat/drafts/native-chat-prompt-document-text'

export function promptEditor(element: HTMLElement): Editor {
  return (element as HTMLElement & { editor: Editor }).editor
}

export function promptValue(element: HTMLElement): string {
  return promptText(promptEditor(element).state.doc)
}

export function changePrompt(element: HTMLElement, value: string): void {
  act(() => {
    promptEditor(element).commands.setContent(promptTextContent(value))
  })
}
