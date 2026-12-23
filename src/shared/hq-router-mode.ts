// Custom build (hq-router mode): Auto / Manual, the one answer to «may the router send by itself».

/** `pause` has no button yet; written by hand it sends nothing and cards come as in Manual. */
export const HQ_ROUTER_MODES = ['auto', 'manual', 'pause'] as const
export type HqRouterMode = (typeof HQ_ROUTER_MODES)[number]

export type HqRouterModeSettings = {
  hqRouter?: 'off' | 'trial'
  hqRouterMode?: HqRouterMode
  hqRouterModeAt?: number
}

/** `off`: the old switch, only while no mode was picked. `unreadable`: nothing goes out. */
export type HqRouterModeState = {
  mode: HqRouterMode | 'off' | 'unreadable'
  /** When the mode was picked, ms; 0 when it never was. */
  at: number
}

/** The old switch, read only here: nothing is routed. A picked mode outranks it. */
export function hqRouterOff(settings: HqRouterModeSettings): boolean {
  return hqRouterModeOf(settings).mode === 'off'
}

export function hqRouterModeOf(settings: HqRouterModeSettings): HqRouterModeState {
  const { hqRouterMode: picked, hqRouterModeAt: at } = settings
  const known = HQ_ROUTER_MODES.find((mode) => mode === picked)
  const valid =
    (picked === undefined || known !== undefined) && (at === undefined || Number.isFinite(at))
  if (!valid) {
    return { mode: 'unreadable', at: 0 }
  }
  return {
    mode: known ?? (settings.hqRouter === 'off' ? 'off' : 'auto'),
    at: at ?? 0
  }
}

/** The settings a press writes. The same mode again keeps its time. */
export function hqRouterModeUpdate(
  settings: HqRouterModeSettings,
  mode: HqRouterMode,
  now: number
): HqRouterModeSettings {
  const before = hqRouterModeOf(settings)
  return {
    hqRouterMode: mode,
    hqRouterModeAt: before.mode === mode ? before.at : now
  }
}
