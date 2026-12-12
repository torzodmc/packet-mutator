import { asRecord, isInteger } from '../util/object.js'
import { RuleValidationError } from '../util/errors.js'
import { versionInRange } from './match.js'
import type { MutationRule } from './types.js'

export interface RuleFile {
  readonly schemaVersion: 1
  readonly profile: string
  readonly rules: readonly MutationRule[]
}

const EFFECT_OPS = new Set([
  'drop',
  'forward',
  'duplicate',
  'delay',
  'reorder',
  'set',
  'delete',
  'merge',
  'replace',
  'replacePacket',
  'setStateId',
  'setChangedSlots',
  'setCursorItem',
  'tap',
])

function fail(message: string, details?: Record<string, unknown>): never {
  throw new RuleValidationError(message, details)
}

function optionalBoolean(record: Record<string, unknown>, key: string, path: string): void {
  if (record[key] !== undefined && typeof record[key] !== 'boolean') {
    fail(`${path}.${key} must be a boolean`)
  }
}

function numberOrArray(value: unknown, path: string): void {
  if (isInteger(value)) return
  if (Array.isArray(value) && value.every((entry) => isInteger(entry))) return
  fail(`${path} must be an integer or an array of integers`)
}

function validateMatcher(matcher: unknown, path: string, allowCustom: boolean): void {
  if (matcher === undefined) return
  const record = asRecord(matcher)
  if (!record) fail(`${path} must be an object`)
  const known = new Set([
    'direction',
    'name',
    'windowId',
    'slot',
    'mode',
    'button',
    'stateId',
    'actionId',
    'versionRange',
    'custom',
  ])
  for (const key of Object.keys(record)) {
    if (!known.has(key)) fail(`unknown matcher field "${key}"`, { path })
  }
  if (record.direction !== undefined && record.direction !== 'serverbound' && record.direction !== 'clientbound') {
    fail(`${path}.direction must be serverbound or clientbound`)
  }
  if (record.name !== undefined) {
    const names = typeof record.name === 'string' ? [record.name] : record.name
    if (!Array.isArray(names) || !names.every((name) => typeof name === 'string')) {
      fail(`${path}.name must be a string or an array of strings`)
    }
  }
  for (const field of ['windowId', 'slot', 'mode', 'button', 'actionId'] as const) {
    if (record[field] !== undefined) numberOrArray(record[field], `${path}.${field}`)
  }
  if (record.stateId !== undefined) {
    if (!isInteger(record.stateId)) {
      const range = asRecord(record.stateId)
      if (!range) fail(`${path}.stateId must be an integer or a range object`)
      for (const [key, value] of Object.entries(range)) {
        if (!['lt', 'lte', 'gt', 'gte', 'neq'].includes(key) || !isInteger(value)) {
          fail(`${path}.stateId.${key} must be an integer range bound`)
        }
      }
    }
  }
  if (record.versionRange !== undefined) {
    if (typeof record.versionRange !== 'string') fail(`${path}.versionRange must be a string`)
    versionInRange('1.0.0', record.versionRange as string)
  }
  if (record.custom !== undefined) {
    if (!allowCustom) fail('custom predicates are only available in the JavaScript API')
    if (typeof record.custom !== 'function') fail(`${path}.custom must be a function`)
  }
}

function validateEffect(effect: unknown, path: string, allowFunctions: boolean): void {
  const record = asRecord(effect)
  if (!record) fail(`${path} must be an object`)
  const op = record.op ?? record.type
  if (typeof op !== 'string' || !EFFECT_OPS.has(op)) {
    fail(`${path}.op must be one of ${[...EFFECT_OPS].join(', ')}`, { op })
  }

  const requirePath = (): void => {
    if (typeof record.path !== 'string' || record.path.length === 0) {
      fail(`${path}.path must be a non-empty string`)
    }
  }
  const requireIntegerField = (field: string, optional = false): void => {
    const value = record[field]
    if (value === undefined && optional) return
    if (!isInteger(value) || (value as number) < 0) {
      fail(`${path}.${field} must be a non-negative integer`)
    }
  }
  const rejectFunction = (value: unknown): void => {
    if (!allowFunctions && typeof value === 'function') {
      fail(`${path} cannot contain functions in a JSON rule file`)
    }
  }

  switch (op) {
    case 'duplicate':
      requireIntegerField('count', true)
      requireIntegerField('spacingMs', true)
      if (record.count === 0) fail(`${path}.count must be at least 1`)
      break
    case 'delay':
      requireIntegerField('ms')
      break
    case 'reorder':
      requireIntegerField('from')
      requireIntegerField('to')
      break
    case 'set':
      requirePath()
      if (!('value' in record)) fail(`${path}.value is required`)
      rejectFunction(record.value)
      break
    case 'delete':
      requirePath()
      break
    case 'merge':
      requirePath()
      if (!asRecord(record.value)) fail(`${path}.value must be an object`)
      optionalBoolean(record, 'deep', path)
      break
    case 'replace':
    case 'replacePacket':
      if (record.name === undefined && record.params === undefined) {
        fail(`${path} requires a name and/or params`)
      }
      if (record.name !== undefined && typeof record.name !== 'string') {
        fail(`${path}.name must be a string`)
      }
      if (record.params !== undefined && !asRecord(record.params)) {
        fail(`${path}.params must be an object`)
      }
      break
    case 'setStateId':
      if (typeof record.value !== 'function' && !isInteger(record.value)) {
        fail(`${path}.value must be an integer or a function`)
      }
      rejectFunction(record.value)
      break
    case 'setChangedSlots':
      if (!Array.isArray(record.value) && typeof record.value !== 'function') {
        fail(`${path}.value must be an array or a function`)
      }
      rejectFunction(record.value)
      break
    case 'setCursorItem':
      if (!('value' in record)) fail(`${path}.value is required`)
      rejectFunction(record.value)
      break
    case 'tap':
      if (record.callback !== undefined && typeof record.callback !== 'function') {
        fail(`${path}.callback must be a function`)
      }
      if (!allowFunctions && record.callback !== undefined) {
        fail(`${path}.callback is only available in the JavaScript API`)
      }
      break
    default:
      break
  }
}

export function validateRules(
  rules: readonly MutationRule[],
  options: { allowCustom?: boolean; maxRules?: number } = {},
): readonly MutationRule[] {
  const allowCustom = options.allowCustom ?? true
  const maxRules = options.maxRules ?? 256
  if (!Array.isArray(rules)) fail('rules must be an array')
  if (rules.length > maxRules) fail(`too many rules: ${rules.length} > ${maxRules}`)
  const ids = new Set<string>()
  rules.forEach((rule, index) => {
    const path = `rules[${index}]`
    const record = asRecord(rule)
    if (!record) fail(`${path} must be an object`)
    if (typeof record.id !== 'string' || record.id.length === 0) {
      fail(`${path}.id must be a non-empty string`)
    }
    if (ids.has(record.id as string)) fail(`duplicate rule id "${String(record.id)}"`)
    ids.add(record.id as string)
    optionalBoolean(record, 'enabled', path)
    optionalBoolean(record, 'stop', path)
    validateMatcher(record.match, `${path}.match`, allowCustom)
    if (!Array.isArray(record.effects)) fail(`${path}.effects must be an array`)
    ;(record.effects as unknown[]).forEach((effect, effectIndex) =>
      validateEffect(effect, `${path}.effects[${effectIndex}]`, allowCustom),
    )
  })
  return rules
}

/** Parses and validates a proxy rule file (Appendix E). */
export function loadRules(value: unknown, options: { maxRules?: number } = {}): RuleFile {
  const record = asRecord(value)
  if (!record) fail('rule file must be an object')
  if (record.schemaVersion !== 1) {
    fail(`unsupported rule file schemaVersion ${String(record.schemaVersion)}`, {
      expected: 1,
    })
  }
  if (typeof record.profile !== 'string' || record.profile.length === 0) {
    fail('rule file profile must be a non-empty string')
  }
  const rules = validateRules(record.rules as readonly MutationRule[], {
    allowCustom: false,
    ...(options.maxRules === undefined ? {} : { maxRules: options.maxRules }),
  })
  return { schemaVersion: 1, profile: record.profile, rules }
}
