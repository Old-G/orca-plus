import {
  renderConversationNamePrompt,
  sanitizeGeneratedConversationName,
  type ConversationNameContext
} from '../../../shared/source-control/ai/generation/conversation-name-generation'
import type { ResolvedSourceControlAiGenerationParams } from '../../../shared/source-control/ai/source-control-ai-operation-resolution'
import { chatNamingFailure } from '../../../shared/text-generation/chat-naming-failure-copy'
import { captureAgentGenerationFailureOutput } from '../failures/agent-failure-output'
import { runGenerationRequest } from '../agent-generation-request'
import { NO_SESSION_PERSISTENCE } from '../failures/no-session-persistence'
import type {
  CommitMessageGenerationTarget,
  GenerateConversationNameResult,
  SpawnSourceControlAgent
} from '../source-control-text-generation-types'

// Custom build (aux-transcripts): naming a chat is one throwaway `claude -p`; its transcript (one
// per chat ever named) is read by nobody, so Claude is told not to write it.
export function conversationNameAgentArgs(
  params: Pick<ResolvedSourceControlAiGenerationParams, 'agentId' | 'agentArgs'>
): string | undefined {
  if (params.agentId !== 'claude') {
    return params.agentArgs
  }
  const args = params.agentArgs?.trim() ?? ''
  return args.split(/\s+/).includes(NO_SESSION_PERSISTENCE)
    ? args
    : `${args} ${NO_SESSION_PERSISTENCE}`.trim()
}

export async function generateConversationName(input: {
  context: ConversationNameContext
  params: ResolvedSourceControlAiGenerationParams
  target: CommitMessageGenerationTarget
  spawnAgent: SpawnSourceControlAgent
  shouldExecute?: () => boolean
}): Promise<GenerateConversationNameResult> {
  const { context, params } = input
  const prompt = renderConversationNamePrompt(context, params)

  // Custom build (aux-transcripts): upstream's Claude spec now passes --no-session-persistence to every
  // generation run and drops it once on a CLI that refuses it, so the name run needs nothing of ours.
  const result = await runGenerationRequest({
    ...input,
    prompt,
    operation: 'conversation-name'
  })
  if (!result.success) {
    return result
  }

  const name = sanitizeGeneratedConversationName(result.rawOutput)
  return name
    ? { success: true, name, agentLabel: result.agentLabel }
    : {
        success: false,
        ...chatNamingFailure('chatNameEmptyAfterSanitization'),
        failureOutput:
          captureAgentGenerationFailureOutput(
            result.agentLabel ?? params.agentId,
            0,
            result.rawOutput,
            ''
          ) ?? undefined
      }
}
