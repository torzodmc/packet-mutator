import { normalizePacketName } from '../version/profile.js'
import { RuleValidationError } from '../util/errors.js'
import { isInteger } from '../util/object.js'
import type { MutablePacket, MutationContext, PacketMatcher, StateIdRange } from './types.js'

function versionParts(version: string): number[] {
  const match = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?/.exec(version.trim())
  if (!match) {
    throw new RuleValidationError(`invalid version "${version}"`, { version })
  }
  return [Number(match[1]), Number(match[2] ?? 0), Number(match[3] ?? 0)]
}

export function compareVersions(a: string, b: string): number {
  const left = versionParts(a)
  const right = versionParts(b)
  for (let index = 0; index < 3; index += 1) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0)
    if (difference !== 0) return difference < 0 ? -1 : 1
  }
  return 0
}

const COMPARATOR = /^(>=|<=|>|<|==|=)?\s*v?(\d+(?:\.\d+){0,2})(\.[x*])?$/

/** Small semver-like range: `>=1.17.1 <1.21`, `1.8.x`, or an exact version. */
export function versionInRange(version: string, range: string): boolean {
  const terms = range.trim().split(/\s+/).filter(Boolean)
  if (terms.length === 0) {
    throw new RuleValidationError('versionRange must not be empty', { range })
  }
  for (const term of terms) {
    const match = COMPARATOR.exec(term)
    if (!match) {
      throw new RuleValidationError(`invalid versionRange term "${term}"`, { range })
    }
    const operator = match[1] ?? '='
    const target = match[2] as string
    const wildcard = match[3] !== undefined
    const comparison = compareVersions(version, target)
    if (wildcard) {
      if (operator !== '=' && operator !== '==') {
        throw new RuleValidationError(`wildcards only support equality: "${term}"`, { range })
      }
      const left = versionParts(version)
      const right = versionParts(target)
      const segments = target.split('.').length
      for (let index = 0; index < segments; index += 1) {
        if (left[index] !== right[index]) return false
      }
      continue
    }
    switch (operator) {
      case '>=':
        if (comparison < 0) return false
        break
      case '<=':
        if (comparison > 0) return false
        break
      case '>':
        if (comparison <= 0) return false
        break
      case '<':
        if (comparison >= 0) return false
        break
      default:
        if (comparison !== 0) return false
    }
  }
  return true
}

function anyOf(value: number | undefined, expected: number | readonly number[] | undefined): boolean {
  if (expected === undefined) return true
  if (value === undefined) return false
  return typeof expected === 'number' ? value === expected : expected.includes(value)
}

function numberField(packet: MutablePacket, field: string): number | undefined {
  const value = packet.params[field]
  return isInteger(value) ? value : undefined
}

function stateIdMatches(actual: number | undefined, expected: number | StateIdRange): boolean {
  if (typeof expected === 'number') return actual === expected
  if (actual === undefined) return false
  if (expected.lt !== undefined && actual >= expected.lt) return false
  if (expected.lte !== undefined && actual > expected.lte) return false
  if (expected.gt !== undefined && actual <= expected.gt) return false
  if (expected.gte !== undefined && actual < expected.gte) return false
  if (expected.neq !== undefined && actual === expected.neq) return false
  return true
}

export function matchesPacket(
  matcher: PacketMatcher | undefined,
  packet: MutablePacket,
  ctx: MutationContext,
): boolean {
  if (!matcher) return true
  if (matcher.direction !== undefined && packet.direction !== matcher.direction) return false
  if (matcher.name !== undefined) {
    const name = normalizePacketName(packet.name)
    const names = typeof matcher.name === 'string' ? [matcher.name] : matcher.name
    if (!names.some((candidate) => normalizePacketName(candidate) === name)) return false
  }
  if (!anyOf(numberField(packet, 'windowId'), matcher.windowId)) return false
  if (!anyOf(numberField(packet, 'slot'), matcher.slot)) return false
  if (!anyOf(numberField(packet, 'mode'), matcher.mode)) return false
  if (!anyOf(numberField(packet, 'mouseButton'), matcher.button)) return false
  if (matcher.stateId !== undefined && !stateIdMatches(numberField(packet, 'stateId'), matcher.stateId)) {
    return false
  }
  if (matcher.actionId !== undefined) {
    const action = numberField(packet, 'action')
    if (!anyOf(action, matcher.actionId)) return false
  }
  if (matcher.versionRange !== undefined) {
    if (!versionInRange(ctx.profile.resolvedVersion, matcher.versionRange)) return false
  }
  if (matcher.custom !== undefined && !matcher.custom(packet, ctx)) return false
  return true
}
