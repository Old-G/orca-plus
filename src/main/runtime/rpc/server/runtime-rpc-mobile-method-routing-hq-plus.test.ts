import { describe, expect, it } from 'vitest'
import { MOBILE_RPC_METHOD_ROUTES } from './runtime-rpc-mobile-method-routing'

// Custom build (hq-plus-phone): HQ+ on the phone reads and replies through the Mac; Approve stays there.
describe('mobile RPC method routing — HQ+ on the phone (custom build)', () => {
  it.each([
    'hq.feed',
    'hq.stoppedSeen',
    'hq.ownerAsks',
    'hq.askSeen',
    'hq.sendCardToProject',
    'hq.projectLeadStates',
    'hq.sendCardToProjects',
    'hq.cardParts',
    'hq.leaveCardPart',
    'chat.send',
    'pulse.markInboxDone',
    'hqProjects.askHqOnDesktop',
    'hqProjects.spaces',
    'hqProjects.chatList',
    'pulse.snapshot',
    'hq.workStages',
    'hq.liveChat',
    'hq.workDone',
    'hq.workReturn',
    'hqProjects.runsPage'
  ])('answers HQ+ %s on the paired desktop', (method) => {
    expect(MOBILE_RPC_METHOD_ROUTES.get(method)).toBe('paired-desktop')
  })

  it('keeps the numbers only the Mac reads off the phone', () => {
    expect(MOBILE_RPC_METHOD_ROUTES.has('hq.screenStats')).toBe(false)
  })

  it('keeps the read that can start the sweep off the phone', () => {
    expect(MOBILE_RPC_METHOD_ROUTES.has('hq.sessions')).toBe(false)
    expect(MOBILE_RPC_METHOD_ROUTES.has('hq.chatLinks')).toBe(false)
  })

  it('routes no way to decide an outgoing message from the phone', () => {
    const routed = [...MOBILE_RPC_METHOD_ROUTES.keys()]
    expect(
      routed.filter((method) => /^(pulse|outgoingApproval)\.(decide|.*[Dd]eliver)/.test(method))
    ).toEqual([])
  })
})
