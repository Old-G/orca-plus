import { hqSourceService } from '../../shared/hq-source-link'
import { verifyClickUpSource } from './hq-incoming-source-clickup'
import { verifyGitLabSource } from './hq-incoming-source-gitlab'
import { verifySlackSource } from './hq-incoming-source-slack'
import { hold, type IncomingSourceInput, type SourceResult } from './hq-incoming-source-types'

export type { IncomingSourceInput, SourceResult } from './hq-incoming-source-types'

export async function verifyIncomingSource(
  input: IncomingSourceInput,
  mode: 'match' | 'refresh' = 'match'
): Promise<SourceResult> {
  try {
    const { provider, waiting, intake, link, author, original, sourceAccount } = input
    if (
      !!waiting === !!intake ||
      !author.trim() ||
      !original.trim() ||
      !link.startsWith('https://') ||
      link.length > 2048 ||
      /[\\\s]/.test(link) ||
      hqSourceService(link) !== provider
    ) {
      return hold('The original message or its source link could not be identified.')
    }
    const url = new URL(link)
    if (
      url.username ||
      url.password ||
      url.port ||
      url.href !== link ||
      (waiting &&
        (!waiting.replyTs ||
          waiting.replyLink !== link ||
          waiting.replyAuthor !== author ||
          waiting.reply !== original ||
          !waiting.replyAuthorId ||
          (input.sourceAuthorId && input.sourceAuthorId !== waiting.replyAuthorId))) ||
      (intake &&
        (intake.pasted ||
          intake.wholeThread ||
          intake.forwardedBy ||
          intake.permalink !== link ||
          intake.author !== author ||
          intake.text !== original ||
          (intake.sourceAccount && sourceAccount && intake.sourceAccount !== sourceAccount) ||
          (provider !== 'slack' &&
            (intake.channel !== provider ||
              intake.threadTs ||
              intake.more?.length ||
              intake.dmParts?.length ||
              intake.authorSlackId))))
    ) {
      return hold('This card does not match a single original source and author.')
    }
    if (!(sourceAccount ?? intake?.sourceAccount)) {
      return hold('The original reader account was not recorded. Open the source to check it.')
    }
    switch (provider) {
      case 'slack':
        return await verifySlackSource(input, url, mode === 'refresh')
      case 'clickup':
        return await verifyClickUpSource(input, url, mode === 'refresh')
      case 'gitlab':
        return await verifyGitLabSource(input, url, mode === 'refresh')
      default:
        return hold('This source cannot be checked.')
    }
  } catch {
    return hold(
      'The original message could not be read. Check your connection and access, then retry.'
    )
  }
}
