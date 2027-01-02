import {
  BATCH_OPTIONS,
  hasMetaExitFlag,
  parseBatchStepTokens
} from '../observation/agent-browser-passthrough-frame-scope'

// Commands whose first operand is an element, where agent-browser reads a bare `e2` as a ref.
const ELEMENT_FIRST_COMMANDS = new Set([
  'click',
  'dblclick',
  'tap',
  'hover',
  'focus',
  'check',
  'uncheck',
  'fill',
  'type',
  'select',
  'scrollintoview',
  'upload',
  'highlight',
  'download',
  'drag',
  'frame',
  'wait'
])

// `get` and `is` subcommands whose next operand is an element; `get count` queries CSS only.
const SUBCOMMAND_ELEMENTS = new Map<string, ReadonlySet<string>>([
  ['get', new Set(['text', 'html', 'value', 'attr', 'box', 'styles'])],
  ['is', new Set(['visible', 'enabled', 'checked'])]
])
const WAIT_VALUE_OPTIONS = new Set(
  '--timeout --state --text --url --load --fn --download -d'.split(' ')
)

function positionalOperands(
  operands: readonly string[],
  isValueOption?: (arg: string) => boolean
): string[] {
  const out: string[] = []
  for (let i = 0, literal = false; i < operands.length; i += 1) {
    const arg = operands[i]!
    if (!literal && arg === '--') {
      literal = true
    } else if (!literal && isValueOption?.(arg)) {
      i += 1
    } else if (literal || !arg.startsWith('-')) {
      out.push(arg)
    }
  }
  return out
}

function positionalElements(command: string | undefined, operands: readonly string[]): string[] {
  if (!command) {
    return []
  }
  if (ELEMENT_FIRST_COMMANDS.has(command)) {
    const isVal = command === 'wait' ? (arg: string) => WAIT_VALUE_OPTIONS.has(arg) : undefined
    return positionalOperands(operands, isVal).slice(0, command === 'drag' ? 2 : 1)
  }
  if (command === 'screenshot') {
    const flags = operands.includes('--') ? operands.slice(0, operands.indexOf('--')) : operands
    // Full-page screenshots take an output path, never a selector.
    return flags.includes('--full') || flags.includes('-f')
      ? []
      : positionalOperands(operands, (arg) => arg === '--threshold').slice(0, 1)
  }
  return SUBCOMMAND_ELEMENTS.get(command)?.has(operands[0] ?? '') && operands[1]
    ? [operands[1]]
    : []
}

// Free text such as `keyboard type e2` is not a ref; explicit `@e2`/`ref=e2` are refs anywhere.
export function passthroughElementArgs([command, ...operands]: readonly string[]): string[] {
  if (command === 'batch') {
    const elements: string[] = []
    for (const step of operands) {
      if (BATCH_OPTIONS.has(step)) {
        continue
      }
      const stepArgs = parseBatchStepTokens(step)
      if (stepArgs[0] === 'snapshot' && !hasMetaExitFlag(stepArgs)) {
        break
      }
      elements.push(...passthroughElementArgs(stepArgs))
    }
    return elements
  }
  const explicit = operands.filter((arg) => arg.startsWith('@') || arg.startsWith('ref='))
  return [...positionalElements(command, operands), ...explicit]
}
