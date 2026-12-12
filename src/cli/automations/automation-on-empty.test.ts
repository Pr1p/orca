import { describe, expect, it } from 'vitest'
import { REPEATED_FLAG_SEPARATOR } from '../arguments/args'
import { getEventTriggersFlag } from './automation-event-triggers-cli'

// A blank repeatable --on (`--on "$EVENT"`, unset var) used to be dropped, so the automation was saved
// with only the events that survived and still printed a successful save.
describe('automations --on blank entries', () => {
  it('fails on a blank entry instead of saving fewer events', () => {
    const flags = new Map<string, string | boolean>([
      ['on', `slack.mentioned${REPEATED_FLAG_SEPARATOR}`]
    ])
    expect(() => getEventTriggersFlag(flags)).toThrow('Missing value for --on')
  })

  it('fails on a whitespace-only entry', () => {
    const flags = new Map<string, string | boolean>([
      ['on', `slack.mentioned${REPEATED_FLAG_SEPARATOR}   `]
    ])
    expect(() => getEventTriggersFlag(flags)).toThrow('Missing value for --on')
  })

  it('keeps every entry when all are given', () => {
    const flags = new Map<string, string | boolean>([
      ['on', `slack.mentioned${REPEATED_FLAG_SEPARATOR}github.ci_failed`]
    ])
    expect(
      getEventTriggersFlag(flags)?.map((trigger) => `${trigger.source}.${trigger.event}`)
    ).toEqual(['slack.mentioned', 'github.ci_failed'])
  })

  it('still reads --on none as removing every event, and no --on as absent', () => {
    expect(getEventTriggersFlag(new Map([['on', 'none']]))).toEqual([])
    expect(getEventTriggersFlag(new Map())).toBeUndefined()
  })
})
