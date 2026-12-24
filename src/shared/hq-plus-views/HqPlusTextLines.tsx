// Custom build (hq-plus-ui-v2): an agent's markdown shown as clean feed text (see hq-plus-text), on the Mac
// and on the phone. What a task id or a link does is each side's own.
import type { JSX, ReactNode } from 'react'
import { hqPlusTextLines, type HqPlusSpan } from '../hq-plus-text'

export type HqPlusTextParts = {
  words: (text: string) => ReactNode
  link: (href: string, text: string) => ReactNode
}

function Span({ span, words, link }: HqPlusTextParts & { span: HqPlusSpan }): JSX.Element {
  switch (span.kind) {
    case 'bold':
      return <b>{words(span.text)}</b>
    case 'code':
      return <code className="hqp-chip">{span.text}</code>
    case 'link':
      return <>{link(span.href, span.text)}</>
    case 'text':
      return <>{words(span.text)}</>
  }
}

export function HqPlusTextLines({
  text,
  maxLines,
  numbers,
  ...parts
}: HqPlusTextParts & { text: string; maxLines?: number; numbers?: boolean }): JSX.Element {
  return (
    <span className="hqp-txt">
      {hqPlusTextLines(text, maxLines, numbers).map((line, index) => (
        <span
          key={index}
          className="hqp-txt-l"
          data-bullet={line.bullet ? 'true' : undefined}
          data-label={line.label?.kind}
        >
          {/* Custom build (hq-plus-map): «Done», «Question» as a small label, the line in its own tone. */}
          {line.label ? <span className="hqp-txt-k">{line.label.text}</span> : null}
          {line.spans.map((span, at) => (
            <Span key={at} span={span} {...parts} />
          ))}
        </span>
      ))}
    </span>
  )
}
