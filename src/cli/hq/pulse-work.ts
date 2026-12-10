// Custom build (hx-work-mirror): `orca pulse work list|show` — the work cards, read-only.
import type { PulseWorkCard } from '../../shared/hq-work-plan'
import type { CommandHandler } from '../dispatch/dispatch'
import { getOptionalStringFlag, getRequiredStringFlag } from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { formatWorkList, formatWorkShow } from '../pulse-format'

const STATES = ['going', 'waiting', 'done', 'all'] as const

export const PULSE_WORK_HANDLERS: Record<string, CommandHandler> = {
  'pulse work list': async ({ flags, client, json }) => {
    const value = getOptionalStringFlag(flags, 'state')
    const state = STATES.find((candidate) => candidate === value)
    if (value !== undefined && state === undefined) {
      throw new Error(`--state must be one of: ${STATES.join(', ')}`)
    }
    const response = await client.call<PulseWorkCard[]>('pulse.listWorks')
    const shown = response.result.filter((card) =>
      state === undefined ? card.state !== 'done' : state === 'all' || card.state === state
    )
    printResult({ ...response, result: shown }, json, formatWorkList)
  },

  'pulse work show': async ({ flags, client, json }) => {
    const key = getRequiredStringFlag(flags, 'key')
    const response = await client.call<PulseWorkCard | null>('pulse.getWork', { key })
    if (!response.result) {
      throw new Error(`No work with key "${key}"; see \`orca pulse work list --state all\``)
    }
    printResult({ ...response, result: response.result }, json, formatWorkShow)
  }
}
