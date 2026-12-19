import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { expect, it } from 'vitest'
import { useTerminalLiveInputCommit } from './use-terminal-live-input-commit'

it('keeps the new terminal’s preedit when a paste for the previous terminal finishes reading', async () => {
  const activeHandleRef = { current: 'first' }
  const delivered: [string, string][] = []
  let input!: ReturnType<typeof useTerminalLiveInputCommit>
  function Session() {
    input = useTerminalLiveInputCommit({
      activeHandle: activeHandleRef.current,
      activeHandleRef,
      activeSessionTabType: 'terminal',
      activeSessionTabTypeRef: { current: 'terminal' },
      connected: true,
      liveInputRef: { current: null },
      sendLiveTerminalInputRef: {
        current: async (handle, bytes) => {
          delivered.push([handle, bytes])
          return true
        }
      },
      setLiveInputCapture: () => {}
    })
    return null
  }

  let view!: ReactTestRenderer
  act(() => {
    view = create(createElement(Session))
  })
  try {
    const finishPaste = input.flushPendingLiveInputBeforeExternalSend
    act(() => {
      activeHandleRef.current = 'second'
      view.update(createElement(Session))
    })
    act(() => {
      input.handleLiveInputChange({ nativeEvent: { text: '東京', isComposing: true } })
    })

    const flushed = await finishPaste('first')
    await input.handleLiveInputSubmit()
    expect(delivered).toEqual([
      ['second', '東京'],
      ['second', '\r']
    ])
    expect(flushed).toBe(false)
  } finally {
    act(() => view.unmount())
  }
})
