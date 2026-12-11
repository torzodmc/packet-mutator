function isBinary(value: unknown): value is Uint8Array {
  return value instanceof Uint8Array
}

function binaryEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false
  for (let i = 0; i < a.byteLength; i += 1) {
    if (a[i] !== b[i]) return false
  }
  return true
}

/**
 * Structural equality for decoded protocol data.
 *
 * Handles arrays, plain objects, binary views, dates, NaN, and bigint. Object key order is
 * irrelevant. This is intentionally stricter than JSON equality: `undefined` is distinct from a
 * missing key, which matters for validation.
 */
export function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (a === null || b === null || a === undefined || b === undefined) return false

  if (isBinary(a) || isBinary(b)) {
    return isBinary(a) && isBinary(b) && a.constructor === b.constructor && binaryEqual(a, b)
  }

  if (a instanceof Date || b instanceof Date) {
    return a instanceof Date && b instanceof Date && a.getTime() === b.getTime()
  }

  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
    for (let i = 0; i < a.length; i += 1) {
      if (!deepEqual(a[i], b[i])) return false
    }
    return true
  }

  if (typeof a !== 'object' || typeof b !== 'object') return false

  const aRecord = a as Record<string, unknown>
  const bRecord = b as Record<string, unknown>
  const aKeys = Object.keys(aRecord)
  const bKeys = Object.keys(bRecord)
  if (aKeys.length !== bKeys.length) return false

  for (const key of aKeys) {
    if (!Object.prototype.hasOwnProperty.call(bRecord, key)) return false
    if (!deepEqual(aRecord[key], bRecord[key])) return false
  }
  return true
}

function stableStringifyInner(value: unknown, seen: WeakSet<object>): string {
  if (value === null) return 'null'
  if (value === undefined) return '"$undefined"'
  if (typeof value === 'string') return JSON.stringify(value)
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  if (typeof value === 'number') {
    if (Number.isNaN(value)) return '"$NaN"'
    if (value === Infinity) return '"$Infinity"'
    if (value === -Infinity) return '"$-Infinity"'
    if (Object.is(value, -0)) return '"-0"'
    return String(value)
  }
  if (typeof value === 'bigint') return `{"$bigint":${JSON.stringify(value.toString())}}`
  if (isBinary(value)) {
    return `{"$bytes":${JSON.stringify(Buffer.from(value).toString('hex'))}}`
  }
  if (value instanceof Date) return `{"$date":${JSON.stringify(value.toISOString())}}`
  if (typeof value !== 'object') return JSON.stringify(String(value))

  if (seen.has(value)) throw new Error('Cannot stringify a cyclic structure')
  seen.add(value)

  let output: string
  if (Array.isArray(value)) {
    output = `[${value.map((entry) => stableStringifyInner(entry, seen)).join(',')}]`
  } else {
    const record = value as Record<string, unknown>
    const keys = Object.keys(record).sort()
    const entries: string[] = []
    for (const key of keys) {
      const entry = record[key]
      if (entry === undefined) continue
      entries.push(`${JSON.stringify(key)}:${stableStringifyInner(entry, seen)}`)
    }
    output = `{${entries.join(',')}}`
  }

  seen.delete(value)
  return output
}

/** Deterministic JSON-like serialization used for fingerprints and fixtures. */
export function stableStringify(value: unknown): string {
  return stableStringifyInner(value, new WeakSet())
}
