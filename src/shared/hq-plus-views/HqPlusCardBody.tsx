// Custom build (hq-plus-card-offer): what a feed card says under its head, on the Mac and on the phone.
import { Fragment, useState, type JSX, type ReactNode } from 'react'
import type { HqPlusCardWords } from '../hq-plus-card-words'

/** An agent's markdown in this side's own names and links. */
type Line = (text: string, maxLines?: number) => ReactNode

/**
 * Custom build (hq-plus-cards): what a person wrote, as reading text — its paragraphs, lists and bold
 * kept, in the body size; a long message folds to a few lines with «Show all».
 */
export function HqPlusSaidText({
  text,
  line,
  more,
  less
}: {
  text: string
  line: Line
  more: string
  less: string
}): JSX.Element {
  const [all, setAll] = useState(false)
  const paragraphs = text.split(/\n\s*\n/).filter((part) => part.trim())
  const long = text.length > 600 || text.split('\n').length > 9
  return (
    <>
      <div className="hqp-said" data-folded={long && !all ? 'true' : undefined}>
        {paragraphs.map((part, index) => (
          <p key={index}>{line(part)}</p>
        ))}
      </div>
      {long ? (
        <button type="button" className="hqp-said-more" onClick={() => setAll(!all)}>
          {all ? less : more}
        </button>
      ) : null}
    </>
  )
}

export function HqPlusCardBody({
  words: { question, said, rows, context, body },
  line,
  onFiles,
  more,
  less
}: {
  words: HqPlusCardWords
  line: Line
  /** Opens the message the files came with; none when its link is not known. */
  onFiles: (() => void) | null
  more: string
  less: string
}): JSX.Element {
  return (
    <>
      {question === null ? null : said ? (
        <HqPlusSaidText text={question} line={line} more={more} less={less} />
      ) : (
        <p className="hqp-q">{line(question)}</p>
      )}
      {rows.length > 0 ? (
        <dl className="hqp-rep">
          {rows.map((row) => (
            <Fragment key={row.name}>
              <dt>{row.name}</dt>
              <dd>{row.words}</dd>
            </Fragment>
          ))}
        </dl>
      ) : null}
      {context?.files && onFiles ? (
        <button type="button" className="hqp-files" onClick={onFiles}>
          {context.files.label}
        </button>
      ) : null}
      {context ? (
        <p className="hqp-said-ctx">
          <span className="who">{context.who}</span>
          {line(context.asked, 2)}
        </p>
      ) : null}
      {context?.why ? <p className="hqp-convo-why">{context.why}</p> : null}
      {body ? <p className="hqp-text">{line(body)}</p> : null}
    </>
  )
}
