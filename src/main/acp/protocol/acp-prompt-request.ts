import { delayUnlessAborted } from '../../../shared/concurrency/abort-aware-delay'
import { AcpAgentError } from '../transport/acp-errors'
import type { PromptResponse } from '../generated/acp-protocol.generated'

const KIMI_BUSY_RETRY_BUDGET_MS = 30_000
const cancelledRefusals = new WeakMap<PromptResponse, AcpAgentError>()

/** Only local cancellation during backoff proves the agent never took the prompt. */
export function cancelledAcpPromptRefusal(result: PromptResponse): AcpAgentError | undefined {
  return cancelledRefusals.get(result)
}

/** Retain logical prompts; only an explicit busy refusal permits another wire attempt. */
export class AcpPromptRequest {
  private readonly active = new Set<AbortController>()
  private closedWith?: Error
  private waitingCount = 0

  constructor(
    private readonly busy: ((error: AcpAgentError) => boolean) | undefined,
    private readonly concurrent = false
  ) {}

  get waitingToRetry(): boolean {
    return this.waitingCount > 0
  }

  willRetry(error: unknown): boolean {
    return this.busyRefusal(error) !== undefined
  }

  private busyRefusal(error: unknown): AcpAgentError | undefined {
    return error instanceof AcpAgentError && this.busy?.(error) === true ? error : undefined
  }

  async run(request: (release: () => void) => Promise<PromptResponse>): Promise<PromptResponse> {
    if (!this.concurrent && this.active.size > 0) {
      throw new Error('ACP prompt already in progress')
    }
    const active = new AbortController()
    this.active.add(active)
    let waiting = false
    const setWaiting = (next: boolean): void => {
      if (waiting === next) {
        return
      }
      waiting = next
      this.waitingCount += next ? 1 : -1
    }
    // Synchronously release before a caller's received callback starts the next prompt.
    const release = (): void => {
      setWaiting(false)
      this.active.delete(active)
    }
    try {
      let delayMs = 1_000
      let backoffMs = 0
      let refusal: AcpAgentError | undefined
      for (;;) {
        if (this.closedWith) {
          throw this.closedWith
        }
        if (active.signal.aborted) {
          const result: PromptResponse = { stopReason: 'cancelled' }
          if (refusal) {
            cancelledRefusals.set(result, refusal)
          }
          return result
        }
        try {
          setWaiting(false)
          return await request(release)
        } catch (error) {
          const busy = this.busyRefusal(error)
          if (!busy) {
            throw error
          }
          // Kimi can start back-to-back goal turns. OMP's session_busy has no such limit.
          refusal = busy.code === -32600 ? busy : undefined
          if (
            refusal &&
            backoffMs + delayMs > KIMI_BUSY_RETRY_BUDGET_MS &&
            !active.signal.aborted
          ) {
            throw refusal
          }
        }
        setWaiting(true)
        await delayUnlessAborted(delayMs, active.signal)
        backoffMs += delayMs
        delayMs = Math.min(delayMs * 2, 5_000)
      }
    } finally {
      release()
    }
  }

  cancel(): void {
    for (const active of this.active) {
      active.abort()
    }
  }

  close(error: Error): void {
    this.closedWith = error
    this.cancel()
  }
}
