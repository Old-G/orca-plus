// Custom build (secret-put, C6): `hq.secretPut` — the owner types the value into the Orca+ window;
// this answers only written / cancelled / timeout. Its own file: hq-journal.ts is past its budget.
import { defineMethod } from '../core'
import { HqSecretPutParams } from '../../../../shared/rpc-contract/hq-journal-params'
import { getSecretPutService } from '../../../secret-put/secret-put-service'

export const HQ_SECRET_PUT_METHOD = defineMethod({
  name: 'hq.secretPut',
  callers: { phone: 'refused', teammate: 'refused' },

  permission: 'workspace',
  share: 'not-shared',
  params: HqSecretPutParams,
  handler: async ({ name, project, ...caller }) => {
    const service = getSecretPutService()
    if (!service) {
      throw new Error('Secrets cannot be asked on this host.')
    }
    return service.put({ ...caller, name, project })
  }
})
