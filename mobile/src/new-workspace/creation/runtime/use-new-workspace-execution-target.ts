import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ExecutionHostId } from '../../../../../src/shared/execution-host/execution-host'
import { translate } from '../../../i18n/mobile-i18n'
import { defineHostQuery, useHostQuery } from '../../../query/host-query'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import {
  localAgentDetectionRead,
  remoteAgentDetectionRead,
  sshRepoConnectRun,
  sshRepoStateRead
} from '../mobile-workspace-source-operations'
import {
  deriveWorkspaceSshGate,
  type WorkspaceSshGate,
  type WorkspaceSshRecord
} from '../workspace-ssh-gate'

const workspaceDetectedAgentsQuery = defineHostQuery({
  family: 'agents.newWorkspace',
  staleTime: 0,
  refetchOnWindowFocus: false,
  retry: false,
  fetch: async (client, { repo }, { connectionId }: { connectionId: string | null }) => {
    const detected = connectionId
      ? remoteAgentDetectionRead.interpret(
          await remoteAgentDetectionRead.request(client, { connectionId })
        )
      : localAgentDetectionRead.interpret(
          await (repo
            ? localAgentDetectionRead.request(client, { repoId: repo })
            : localAgentDetectionRead.request(client))
        )
    if (!detected.accepted) {
      throw new Error('workspace_agent_detection_unavailable')
    }
    return detected.value
  }
})

export type WorkspaceAgentDetection = {
  ids: Set<string> | null
  failed: boolean
  /** The last check failed, including while Retry is still running. */
  unconfirmed: boolean
  retry: () => void
}

type SshRequest = { client: RpcClient; targetId: string }

function findPendingConnect(requests: Iterable<SshRequest>, selection: SshRequest | null) {
  for (const request of requests) {
    if (request.client === selection?.client && request.targetId === selection.targetId) {
      return request
    }
  }
  return null
}

function fallbackSshState(
  targetId: string,
  status: WorkspaceSshRecord['status'],
  error: string | null
): WorkspaceSshRecord {
  return { targetId, status, error, reconnectAttempt: 0 }
}

export function useNewWorkspaceExecutionTarget(args: {
  client: RpcClient | null
  hostId: string | undefined
  executionHostId: ExecutionHostId
  connectionId: string | null
  visible: boolean
  repoId?: string | null
  /** Gate initial agent detection until repo auto-selection settles so it runs once with repoId. */
  ready?: boolean
}): {
  sshGate: WorkspaceSshGate
  agentDetection: WorkspaceAgentDetection
  connect: () => Promise<void>
} {
  const { client, hostId, executionHostId, connectionId, visible, repoId, ready = true } = args
  const selection = useMemo(
    () => (visible && client && connectionId ? { client, targetId: connectionId } : null),
    [client, connectionId, visible]
  )
  const active = useRef<{ selection: SshRequest; request: SshRequest } | null>(null)
  // The ref blocks repeat taps synchronously. Render from the snapshot of the same requests.
  const pendingConnections = useRef(new Set<SshRequest>())
  const [pending, setPending] = useState<SshRequest[]>([])
  const [result, setResult] = useState<{ selection: SshRequest; state: WorkspaceSshRecord } | null>(
    null
  )
  const connecting = findPendingConnect(pending, selection)
  const selectedState = result?.selection === selection ? result.state : null
  const sshGate = deriveWorkspaceSshGate({
    connectionId,
    state: connecting ? fallbackSshState(connecting.targetId, 'connecting', null) : selectedState,
    connecting: !!connecting
  })
  const canDetect = !!hostId && !!client && ready && !sshGate.requiresConnection
  const detection = useHostQuery(
    workspaceDetectedAgentsQuery,
    { hostId: hostId ?? '', client },
    { exec: executionHostId, ...(repoId ? { repo: repoId } : {}) },
    { connectionId },
    { enabled: visible && canDetect }
  )
  // React Query retains the last successful answer when the same target's refresh fails.
  const detectedAgents = canDetect ? detection.data : undefined
  const detectedAgentIds = useMemo(
    () => (detectedAgents ? new Set(detectedAgents) : null),
    [detectedAgents]
  )

  // A Connect supersedes the initial read, even for the same target.
  const settle = useCallback((request: SshRequest, state: WorkspaceSshRecord) => {
    if (active.current?.request === request) {
      setResult({ selection: active.current.selection, state })
    }
  }, [])

  useEffect(() => {
    if (!selection) {
      active.current = null
      return
    }
    // Returning to a target must follow its pending Connect, not freeze on a 'connecting' snapshot.
    const running = findPendingConnect(pendingConnections.current, selection)
    active.current = { selection, request: running ?? selection }
    if (running) {
      return
    }
    const { client, targetId: connectionId } = selection
    void sshRepoStateRead
      .request(client, { targetId: connectionId })
      .then((reply) => {
        const state = sshRepoStateRead.interpret(reply)
        settle(selection, state ?? fallbackSshState(connectionId, 'disconnected', null))
      })
      .catch((error) => {
        settle(
          selection,
          fallbackSshState(
            connectionId,
            'error',
            error instanceof Error
              ? error.message
              : translate(
                  'newWorkspace.errors.sshStateReadFailed',
                  'Failed to read SSH connection state.'
                )
          )
        )
      })
  }, [selection, settle])

  async function connect(): Promise<void> {
    if (
      !selection ||
      active.current?.selection !== selection ||
      findPendingConnect(pendingConnections.current, selection)
    ) {
      return
    }
    const request = { ...selection }
    active.current = { selection, request }
    pendingConnections.current.add(request)
    setPending([...pendingConnections.current])
    try {
      const reply = await sshRepoConnectRun.request(
        request.client,
        { targetId: request.targetId },
        { timeoutMs: 120_000 }
      )
      const state = sshRepoConnectRun.interpret(reply)
      settle(request, state ?? fallbackSshState(request.targetId, 'connected', null))
    } catch (error) {
      settle(
        request,
        fallbackSshState(
          request.targetId,
          'error',
          error instanceof Error
            ? error.message
            : translate(
                'newWorkspace.errors.sshConnectFailed',
                'Failed to connect to SSH repository.'
              )
        )
      )
    } finally {
      pendingConnections.current.delete(request)
      setPending([...pendingConnections.current])
    }
  }

  return {
    sshGate,
    agentDetection: {
      ids: detectedAgentIds,
      failed: canDetect && detection.isError && !detection.isFetching,
      // Retry resets an answerless query to pending, so read the last outcome from its timestamps.
      unconfirmed: canDetect && detection.errorUpdatedAt > detection.dataUpdatedAt,
      retry: () => void detection.refetch()
    },
    connect
  }
}
