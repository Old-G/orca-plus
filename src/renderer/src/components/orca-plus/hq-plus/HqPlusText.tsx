// Custom build (hq-plus-ui-v2): the feed's text on the Mac — Slack names as names, and a task id or an MR
// that opens Brain; the lines themselves are drawn in shared/hq-plus-views.
import { splitHqBrainEntities } from '../../../../../shared/hq-brain'
import { HqPlusTextLines } from '../../../../../shared/hq-plus-views/HqPlusTextLines'
import { useHqPlusSlackText } from './use-hq-plus-slack-text'
import { HqPlusBrainLink } from './HqPlusBrainLink'

/** Custom build (hq-plus-brain): a task id or an MR in the text opens Brain on it. */
function Mentions({ text }: { text: string }): React.JSX.Element {
  return (
    <>
      {splitHqBrainEntities(text).map((part, at) =>
        part.kind === 'entity' ? (
          <HqPlusBrainLink key={at} entity={part.entity}>
            {part.text}
          </HqPlusBrainLink>
        ) : (
          part.text
        )
      )}
    </>
  )
}

export function HqPlusText({
  text,
  maxLines
}: {
  text: string
  maxLines?: number
}): React.JSX.Element {
  return (
    <HqPlusTextLines
      text={useHqPlusSlackText(text)}
      maxLines={maxLines}
      words={(words) => <Mentions text={words} />}
      link={(href, words) => (
        <a href={href} target="_blank" rel="noreferrer">
          {words}
        </a>
      )}
    />
  )
}
