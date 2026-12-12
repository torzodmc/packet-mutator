import { RuleValidationError } from '../util/errors.js'
import { asRecord } from '../util/object.js'

function decodeSegment(segment: string): string {
  return segment.replaceAll('~1', '/').replaceAll('~0', '~')
}

/**
 * Paths starting with `/` are JSON Pointers against the whole packet (`/params/stateId`).
 * Any other path is relative to `params` (`stateId`, `changedSlots/0/item`).
 */
export function pointerSegments(path: string): string[] {
  if (typeof path !== 'string' || path.length === 0) {
    throw new RuleValidationError('mutation path must be a non-empty string', { path })
  }
  const normalized = path.startsWith('/') ? path : `/params/${path}`
  return normalized
    .split('/')
    .slice(1)
    .map(decodeSegment)
}

type Container = Record<string, unknown> | unknown[]

function parentOf(
  root: Container,
  segments: readonly string[],
  create: boolean,
): { container: Container; key: string } {
  let container: Container = root
  for (let index = 0; index < segments.length - 1; index += 1) {
    const segment = segments[index]
    if (segment === undefined) break
    const record = asRecord(container) ?? (Array.isArray(container) ? container : null)
    if (record === null) {
      throw new RuleValidationError(`cannot traverse "${segments.slice(0, index).join('/')}"`)
    }
    let key: string
    if (Array.isArray(container)) {
      const numeric = Number(segment)
      if (!Number.isInteger(numeric) || numeric < 0) {
        throw new RuleValidationError(`array segment "${segment}" must be a non-negative integer`)
      }
      key = String(numeric)
    } else {
      key = segment
    }
    let next = (container as Record<string, unknown>)[key] as unknown
    if (next === undefined || next === null) {
      if (!create) {
        throw new RuleValidationError(`path segment "${segment}" does not exist`)
      }
      next = {}
      ;(container as Record<string, unknown>)[key] = next
    }
    if (typeof next !== 'object') {
      throw new RuleValidationError(`path segment "${segment}" is not an object`)
    }
    container = next as Container
  }
  const key = segments[segments.length - 1]
  if (key === undefined) throw new RuleValidationError('mutation path is empty')
  return { container, key }
}

export function pointerSet(root: object, path: string, value: unknown): void {
  const segments = pointerSegments(path)
  const { container, key } = parentOf(root as Container, segments, true)
  if (Array.isArray(container)) {
    const index = Number(key)
    if (!Number.isInteger(index) || index < 0) {
      throw new RuleValidationError(`array index "${key}" must be a non-negative integer`)
    }
    container[index] = value
    return
  }
  container[key] = value
}

export function pointerGet(root: object, path: string): unknown {
  const segments = pointerSegments(path)
  let current: unknown = root
  for (const segment of segments) {
    if (current === null || typeof current !== 'object') return undefined
    current = (current as Record<string, unknown>)[segment]
  }
  return current
}

export function pointerDelete(root: object, path: string): void {
  const segments = pointerSegments(path)
  const { container, key } = parentOf(root as Container, segments, false)
  if (Array.isArray(container)) {
    const index = Number(key)
    if (Number.isInteger(index) && index >= 0 && index < container.length) {
      container.splice(index, 1)
    }
    return
  }
  delete container[key]
}

function mergeInto(
  record: Record<string, unknown>,
  value: Record<string, unknown>,
  deep: boolean,
): void {
  for (const [key, entry] of Object.entries(value)) {
    if (deep) {
      const existing = asRecord(record[key])
      const incoming = asRecord(entry)
      if (existing && incoming) {
        mergeInto(existing, incoming, true)
        continue
      }
    }
    record[key] = entry
  }
}

export function pointerMerge(
  root: object,
  path: string,
  value: Record<string, unknown>,
  deep: boolean,
): void {
  const target = pointerGet(root, path)
  if (target === undefined) {
    pointerSet(root, path, value)
    return
  }
  const record = asRecord(target)
  if (!record) {
    throw new RuleValidationError(`merge target "${path}" is not an object`, { path })
  }
  mergeInto(record, value, deep)
}
