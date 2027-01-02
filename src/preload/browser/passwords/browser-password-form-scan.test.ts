// @vitest-environment happy-dom
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  BrowserPasswordLoginTracker,
  type BrowserPasswordSucceededLogin
} from '../../../main/browser-passwords/browser-password-login-tracker'
import {
  dispatchTrusted,
  fillAndSubmit,
  installFlowDetector,
  isElementHidden,
  typeInto
} from './browser-password-login-flow.test-support'

describe('external form-associated submit buttons', () => {
  let activeTracker: BrowserPasswordLoginTracker | null = null
  let activeOffer: BrowserPasswordSucceededLogin | null = null
  const offeredCreds = (): [string | null | undefined, string | null | undefined] => [
    activeOffer?.username,
    activeOffer?.capture.newPassword ?? activeOffer?.capture.password
  ]
  const tick = (ms: number) => vi.advanceTimersByTimeAsync(ms)

  beforeAll(async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement
    ) {
      const hidden = !this.isConnected || isElementHidden(this)
      return new DOMRect(0, 0, hidden ? 0 : 200, hidden ? 0 : 32)
    })
    installFlowDetector(
      () => activeTracker,
      () => false
    )
    await vi.advanceTimersByTimeAsync(1000)
  })

  afterAll(() => {
    Reflect.deleteProperty(window, 'navigation')
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  beforeEach(() => {
    vi.setSystemTime(Date.now() + 60_000)
    document.body.innerHTML = ''
    activeOffer = null
    activeTracker = new BrowserPasswordLoginTracker({
      onLoginSucceeded: (login) => void (activeOffer = login),
      onLoginRetracted: () => void (activeOffer = null),
      schedule: (delayMs, run) => {
        const timer = setTimeout(run, delayMs)
        return () => clearTimeout(timer)
      },
      now: Date.now
    })
  })

  afterEach(async () => {
    activeTracker?.dispose()
    activeTracker = null
    document.body.innerHTML = ''
    await vi.advanceTimersByTimeAsync(15_000)
  })

  it('offers save for an SPA login submitted via an external button with form="id"', async () => {
    const app = document.body.appendChild(document.createElement('div'))
    app.innerHTML = `
      <div class="unrelated"><input type="password" name="other"></div>
      <div class="dialog-body">
        <form id="dialog-login">
          <input type="email" name="email" autocomplete="username">
          <input type="password" name="password" autocomplete="current-password">
        </form>
      </div>
      <div class="dialog-footer">
        <button id="dialog-submit" type="button" form="dialog-login">Sign in</button>
      </div>
    `
    typeInto(app.querySelector<HTMLInputElement>('.unrelated input')!, 'unrelated-pass')
    typeInto(
      app.querySelector<HTMLInputElement>('#dialog-login input[type="email"]')!,
      'alice@example.com'
    )
    typeInto(
      app.querySelector<HTMLInputElement>('#dialog-login input[type="password"]')!,
      'dialog-pass'
    )
    dispatchTrusted(
      app.querySelector<HTMLButtonElement>('#dialog-submit')!,
      new MouseEvent('click', { bubbles: true, composed: true })
    )
    app.innerHTML = '<main>Dashboard</main>'
    await tick(4000)
    expect(offeredCreds()).toEqual(['alice@example.com', 'dialog-pass'])
  })

  it('captures step-1 username from a visible external button while keeping icon-only buttons picker-only', async () => {
    const app = document.body.appendChild(document.createElement('div'))
    app.innerHTML = `
      <form id="step1">
        <input type="text" name="account">
      </form>
      <div class="footer">
        <button id="step1-next" type="button" form="step1">Continue</button>
      </div>
    `
    typeInto(app.querySelector<HTMLInputElement>('#step1 input')!, 'bob@example.com')
    dispatchTrusted(
      app.querySelector<HTMLButtonElement>('#step1-next')!,
      new MouseEvent('click', { bubbles: true, composed: true })
    )
    app.innerHTML = `<form><input type="password" name="password"><button type="submit">Sign in</button></form>`
    fillAndSubmit(app.querySelector('form')!, null, 'step2-pass')
    app.innerHTML = '<main>Signed in</main>'
    await tick(4000)
    expect(offeredCreds()).toEqual(['bob@example.com', 'step2-pass'])

    await tick(10_000)
    activeOffer = null
    app.innerHTML = `
      <form id="icon-step">
        <input type="text" name="account">
      </form>
      <button id="icon-next" type="button" form="icon-step" aria-label="Sign in"></button>
    `
    typeInto(app.querySelector<HTMLInputElement>('#icon-step input')!, 'carol@example.com')
    dispatchTrusted(
      app.querySelector<HTMLButtonElement>('#icon-next')!,
      new MouseEvent('click', { bubbles: true, composed: true })
    )
    app.innerHTML = `<form><input type="password" name="password"><button type="submit">Sign in</button></form>`
    fillAndSubmit(app.querySelector('form')!, null, 'icon-step2-pass')
    app.innerHTML = '<main>Signed in</main>'
    await tick(4000)
    expect(offeredCreds()).toEqual([null, 'icon-step2-pass'])
  })
})
