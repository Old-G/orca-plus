import { defineMethod } from '../../../core'
import {
  Connect,
  ListRef,
  ListTasks,
  SearchTasks,
  SelectWorkspace,
  SpaceRef,
  TaskComment,
  TaskRef,
  TaskStatusUpdate,
  TaskTimeEstimateUpdate
} from '../../../../../../shared/rpc-contract/clickup-params'

export const CLICKUP_METHODS = [
  defineMethod({
    name: 'clickup.connect',
    callers: { phone: 'refused', teammate: 'refused' },

    permission: 'accounts-admin',
    share: 'not-shared',
    params: Connect,
    handler: async (params, { runtime }) => runtime.clickupConnect(params.apiToken.trim())
  }),
  defineMethod({
    name: 'clickup.disconnect',
    callers: { phone: 'refused', teammate: 'refused' },

    permission: 'accounts-admin',
    share: 'not-shared',
    params: null,
    handler: async (_params, { runtime }) => runtime.clickupDisconnect()
  }),
  defineMethod({
    name: 'clickup.status',
    callers: { phone: 'refused', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: null,
    handler: async (_params, { runtime }) => runtime.clickupStatus()
  }),
  defineMethod({
    name: 'clickup.testConnection',
    callers: { phone: 'refused', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: null,
    handler: async (_params, { runtime }) => runtime.clickupTestConnection()
  }),
  defineMethod({
    name: 'clickup.selectWorkspace',
    callers: { phone: 'refused', teammate: 'refused' },

    permission: 'accounts-admin',
    share: 'not-shared',
    params: SelectWorkspace,
    handler: async (params, { runtime }) =>
      runtime.clickupSelectWorkspace(params.workspaceId.trim())
  }),
  defineMethod({
    name: 'clickup.listTasks',
    callers: { phone: 'refused', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: ListTasks,
    handler: async (params, { runtime }) => runtime.clickupListTasks(params?.filter, params?.limit)
  }),
  defineMethod({
    name: 'clickup.searchTasks',
    callers: { phone: 'refused', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: SearchTasks,
    handler: async (params, { runtime, signal }) =>
      runtime.clickupSearchTasks(params.query, params.filter, params.limit, signal)
  }),
  defineMethod({
    name: 'clickup.getTask',
    callers: { phone: 'refused', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: TaskRef,
    handler: async (params, { runtime }) => runtime.clickupGetTask(params.taskId.trim())
  }),
  defineMethod({
    name: 'clickup.taskComments',
    callers: { phone: 'refused', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: TaskRef,
    handler: async (params, { runtime }) => runtime.clickupTaskComments(params.taskId.trim())
  }),
  defineMethod({
    name: 'clickup.updateTaskStatus',
    callers: { phone: 'refused', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: TaskStatusUpdate,
    handler: async (params, { runtime }) =>
      runtime.clickupUpdateTaskStatus(params.taskId.trim(), params.status)
  }),
  defineMethod({
    name: 'clickup.updateTaskTimeEstimate',
    callers: { phone: 'refused', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: TaskTimeEstimateUpdate,
    handler: async (params, { runtime }) =>
      runtime.clickupUpdateTaskTimeEstimate(params.taskId.trim(), params.hours)
  }),
  defineMethod({
    name: 'clickup.addTaskComment',
    callers: { phone: 'refused', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: TaskComment,
    handler: async (params, { runtime }) =>
      runtime.clickupAddTaskComment(params.taskId.trim(), params.body)
  }),
  defineMethod({
    name: 'clickup.listSpaces',
    callers: { phone: 'refused', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: null,
    handler: async (_params, { runtime }) => runtime.clickupListSpaces()
  }),
  defineMethod({
    name: 'clickup.listLists',
    callers: { phone: 'refused', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: SpaceRef,
    handler: async (params, { runtime }) => runtime.clickupListLists(params.spaceId.trim())
  }),
  defineMethod({
    name: 'clickup.listStatuses',
    callers: { phone: 'refused', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: ListRef,
    handler: async (params, { runtime }) => runtime.clickupListStatuses(params.listId.trim())
  })
]
