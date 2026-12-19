import { expect, it } from 'vitest'
import { projectAutomationList } from '../../../../../shared/automations/ownership/automation-list-scope'
import { makeAutomation } from '../automations-page-fixtures'
import { createAutomationHostQueryController } from './automation-host-cache-controller'
import { buildAutomationHostCatalog } from './automation-host-catalog'
import { resolveAutomationHostFilter } from './automation-host-filter-resolution'
import { resolveAutomationHostListRows } from './automation-host-list-rows'

function catalogWithCount(orphanCount?: number) {
  return buildAutomationHostCatalog({
    desktop: {
      label: 'Desktop',
      orphanCount,
      ssh: {
        targetsHydrated: true,
        targets: [{ targetId: 'build', label: 'Build', generation: 1 }],
        removedTargetLabels: new Map(),
        connectionStatusByTargetId: new Map()
      }
    },
    runtimes: [],
    runtimeCatalogSettled: true
  })
}

it.each(['self', 'ssh'])(
  'loads the slower %s list when the first reply adds the unassigned group',
  async (slow) => {
    const records = [
      makeAutomation({ id: 'local' }),
      makeAutomation({ id: 'remote', executionTargetType: 'ssh', executionTargetId: 'build' }),
      makeAutomation({ id: 'unassigned', executionTargetType: 'ssh', executionTargetId: 'gone' })
    ]
    const delayed = Promise.withResolvers<void>()
    const controller = createAutomationHostQueryController({
      eventTarget: null,
      legacyPartitionContext: () => ({ projectsAuthoritative: true, repoConnectionId: () => null }),
      transport: {
        async listScoped(_authority, selector) {
          const result = projectAutomationList(
            records,
            {
              sshTargetGeneration: (id) => (id === 'build' ? 1 : undefined),
              repoConnectionId: () => null
            },
            selector
          )
          if (selector.kind === slow) {
            await delayed.promise
          }
          return { ...result, invalidRows: 0 }
        }
      }
    })
    const initial = catalogWithCount()
    const first = controller.applyCatalog(initial)
    const fast = initial.entries.find((entry) => entry.kind !== slow)!
    await controller.cache.pendingRequest(fast.stableRef)
    const catalog = catalogWithCount(
      controller.authorityOrphanCount({ kind: 'desktop' }) ?? undefined
    )
    const second = controller.applyCatalog(catalog)
    delayed.resolve()
    await Promise.all([first, second])

    const { automations } = resolveAutomationHostListRows({
      catalog,
      resolution: resolveAutomationHostFilter({ catalog, filter: { kind: 'all' } }),
      entry: controller.cache.getByKey
    })
    expect(automations.map((row) => row.id)).toEqual(['local', 'remote', 'unassigned'])
    controller.dispose()
  }
)
