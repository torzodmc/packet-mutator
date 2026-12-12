/**
 * Deep clone for decoded protocol data.
 *
 * Protodef produces plain objects, arrays, and binary views. Buffers are preserved as Buffers so
 * values can be re-encoded without a conversion step. Cycles are preserved.
 */
export function cloneValue<T>(value: T, seen = new Map<object, unknown>()): T {
  if (value === null || typeof value !== 'object') return value

  const object = value as object
  const existing = seen.get(object)
  if (existing !== undefined) return existing as T

  if (Buffer.isBuffer(value)) {
    const copy = Buffer.from(value)
    seen.set(object, copy)
    return copy as T
  }

  if (value instanceof Uint8Array) {
    const copy = new Uint8Array(value)
    seen.set(object, copy)
    return copy as T
  }

  if (value instanceof ArrayBuffer) {
    const copy = value.slice(0)
    seen.set(object, copy)
    return copy as T
  }

  if (value instanceof Date) {
    const copy = new Date(value.getTime())
    seen.set(object, copy)
    return copy as T
  }

  if (Array.isArray(value)) {
    const copy: unknown[] = []
    seen.set(object, copy)
    for (const entry of value) copy.push(cloneValue(entry, seen))
    return copy as T
  }

  if (value instanceof Map) {
    const copy = new Map<unknown, unknown>()
    seen.set(object, copy)
    for (const [key, entry] of value) copy.set(cloneValue(key, seen), cloneValue(entry, seen))
    return copy as T
  }

  if (value instanceof Set) {
    const copy = new Set<unknown>()
    seen.set(object, copy)
    for (const entry of value) copy.add(cloneValue(entry, seen))
    return copy as T
  }

  const prototype = Object.getPrototypeOf(value)
  if (prototype !== Object.prototype && prototype !== null) {
    // Unknown class instance: keep it as-is rather than silently changing its type.
    return value
  }

  const copy: Record<string, unknown> = {}
  seen.set(object, copy)
  for (const key of Object.keys(value as Record<string, unknown>)) {
    copy[key] = cloneValue((value as Record<string, unknown>)[key], seen)
  }
  return copy as T
}
