// Custom build (headquarters): never an approval or write capability.
export type BrainStep = {
  task: string
  step: 4 | 6 | 7
  status: string
  state: 'assigned' | 'checking' | 'blocked' | 'evidence_ready'
  action: string
  version: number
  flow: string
  readAt: number
}
