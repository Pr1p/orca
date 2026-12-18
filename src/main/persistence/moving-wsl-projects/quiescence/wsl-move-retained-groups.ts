import { isLocalWslMoveRow, wslMoveHiddenScope } from './wsl-move-scope-guard'

type HostedRow = { connectionId?: string | null; executionHostId?: string | null }
type GroupMember = HostedRow & { id: string; projectGroupId?: string | null }

/** Hide local groups left with only retained rows, keeping groups with visible members or host-owned rows. */
export function withoutWslMovedProjectGroups<T extends HostedRow & { id: string }>(
  projectGroups: T[],
  repos: readonly GroupMember[],
  folderWorkspaces: readonly GroupMember[]
): T[] {
  const hidden = wslMoveHiddenScope()
  if (!hidden || projectGroups.length === 0) {
    return projectGroups
  }
  const hiddenGroups = new Set<string>()
  const visibleGroups = new Set<string>()
  const note = (row: GroupMember, retained: boolean): void => {
    const groupId = row.projectGroupId
    if (groupId) {
      ;(retained ? hiddenGroups : visibleGroups).add(groupId)
    }
  }
  for (const repo of repos) {
    note(repo, isLocalWslMoveRow(repo) && hidden.repoIds.has(repo.id))
  }
  for (const folder of folderWorkspaces) {
    note(folder, isLocalWslMoveRow(folder) && hidden.folderWorkspaceIds.has(folder.id))
  }
  return projectGroups.filter(
    (group) =>
      !isLocalWslMoveRow(group) || !hiddenGroups.has(group.id) || visibleGroups.has(group.id)
  )
}
