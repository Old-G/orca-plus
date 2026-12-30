import type { CustomCssSnapshot } from '#shared/custom-css'
import type { KeybindingActionId, KeybindingFileSnapshot } from '#shared/keybindings/types'
import type { BackgroundPickResult } from '#shared/custom-appearance-background'
import type {
  ImportedThemeSummary,
  InstalledThemeExtensionSummary,
  OpenThemeSourceResult,
  OpenVsxThemeSearchResult,
  ThemeSourceRequest
} from '#shared/vscode-theme/vscode-theme-ipc'
import type { ImportedVscodeTheme } from '#shared/vscode-theme/vscode-theme-types'
import type {
  WarpThemeImportPreview,
  WarpThemeImportSource
} from '#shared/terminal-themes/terminal-custom-themes'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import type { SettingsFileStatus } from '#shared/settings/settings-file/settings-file-types'
import type { PerfNoticeId } from '#shared/perf-notices/perf-notice-settings'
import type { AgentHookInstallStatus } from '#shared/agent-hook-listener/configuration/agent-hook-types'
import type {
  AgentHookEdit,
  AgentHookNotice
} from '#shared/agent-hook-listener/configuration/agent-hook-notice'
import type {
  TerminalConfigImportPreview,
  TerminalConfigImportSource
} from '#shared/terminal/appearance/terminal-config-import-preview'

/** present is null for agents whose plugin loads at launch, so the saved choice is the state. */
export type AgentHookRowState = { agent: string; present: boolean | null }

export type SettingsApi = {
  get: () => Promise<GlobalSettings>
  /** Blocking IPC for startup decisions that cannot wait for hydration; call sparingly. */
  getSync: () => GlobalSettings | null
  set: (args: Partial<GlobalSettings>) => Promise<GlobalSettings>
  setPerfNoticeOff: (args: { id: PerfNoticeId; off: boolean }) => Promise<void>
  /** Desktop only: one row of the Agent status hooks list. */
  setAgentHookEnabled?: (args: AgentHookEdit) => Promise<AgentHookInstallStatus[]>
  getAgentHookRows?: (agents: string[]) => Promise<AgentHookRowState[]>
  onAgentHookNotice?: (callback: (notice: AgentHookNotice) => void) => () => void
  /** A hook write settled, from any window, the CLI or startup; read the rows again. */
  onAgentHooksChanged?: (callback: () => void) => () => void
  /** Web only. Compare a confirmed server with the persisted choice before removal. */
  getWebDefaultRemovalState?: (environmentId: string) => 'default' | 'cleared' | 'changed'
  setActiveRuntimeEnvironmentPreference: (args: {
    environmentId: string | null
  }) => Promise<GlobalSettings>
  updatePRBotAuthorOverride: (args: { author: string; isBot: boolean }) => Promise<GlobalSettings>
  listFonts: () => Promise<string[]>
  /** Desktop only: rereads settings.json. `create` makes the file when there is none. */
  getFileStatus?: (args?: { create?: boolean }) => Promise<SettingsFileStatus | null>
  onFileStatusChanged?: (callback: (status: SettingsFileStatus) => void) => () => void
  previewGhosttyImport: (
    source?: TerminalConfigImportSource
  ) => Promise<TerminalConfigImportPreview>
  previewKittyImport: (source?: TerminalConfigImportSource) => Promise<TerminalConfigImportPreview>
  previewWarpThemeImport: (source: WarpThemeImportSource) => Promise<WarpThemeImportPreview>
  onChanged: (callback: (updates: Partial<GlobalSettings>) => void) => () => void
}

export type KeybindingsApi = {
  get: () => Promise<KeybindingFileSnapshot>
  ensureFile: () => Promise<KeybindingFileSnapshot>
  setAction: (args: {
    actionId: KeybindingActionId
    bindings: string[] | null
  }) => Promise<KeybindingFileSnapshot>
  reload: () => Promise<KeybindingFileSnapshot>
  openFile: () => Promise<KeybindingFileSnapshot>
  revealFile: () => Promise<KeybindingFileSnapshot>
  onChanged: (callback: (snapshot: KeybindingFileSnapshot) => void) => () => void
}

/** Custom build (appearance-background). */
export type CustomAppearanceBackgroundApi = {
  pick: () => Promise<BackgroundPickResult>
  read: (fileName: string) => Promise<Uint8Array | null>
  clear: () => Promise<void>
}

/** Custom build (vscode-theme-import). */
export type VscodeThemesApi = {
  listInstalled: () => Promise<InstalledThemeExtensionSummary[]>
  searchOpenVsx: (query: string) => Promise<OpenVsxThemeSearchResult[] | null>
  openSource: (request: ThemeSourceRequest) => Promise<OpenThemeSourceResult>
  importTheme: (token: string, label: string) => Promise<ImportedThemeSummary | null>
  listImported: () => Promise<ImportedThemeSummary[]>
  readImported: (id: string) => Promise<ImportedVscodeTheme | null>
  removeImported: (id: string) => Promise<void>
}

export type CustomCssApi = {
  get: () => Promise<CustomCssSnapshot>
  openFile: () => Promise<CustomCssSnapshot>
  revealFile: () => Promise<CustomCssSnapshot>
  onChanged: (callback: (snapshot: CustomCssSnapshot) => void) => () => void
}
