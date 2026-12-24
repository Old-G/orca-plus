// Custom build (hq-plus-phone): the views the desktop keeps on its right — on the phone they slide in
// from the right as tabs of one panel.
export const HQP_VIEWS = [
  { id: 'agents', label: 'Agents', note: 'MAP' },
  { id: 'people', label: 'People', note: 'WHO' },
  { id: 'reports', label: 'Reports', note: 'HQ' },
  { id: 'browser', label: 'Browser', note: 'WEB' },
  { id: 'deferred', label: 'Deferred', note: 'QUIET' }
] as const

// Why the two more: nothing opens River or Graph any more, but their code is still here (T51b removes it).
export type HqpView = (typeof HQP_VIEWS)[number]['id'] | 'river' | 'graph'
