import { getAppEnvironment } from '../../shared/app-lifecycle/app-environment'

// Why: orca-profiles/profile-storage-paths reaches a CLI chunk, which the integrations chunk must not require.
export function getProfileUserDataPath(): string {
  return getAppEnvironment().getPath('userData')
}
