import { PacketMutatorError } from './errors.js'

/**
 * Converts arbitrary decoded protocol data into JSON-safe values.
 *
 * Buffers become `{ $bytes: base64 }`, bigints become `{ $bigint: "..." }`, dates become ISO
 * strings, and non-finite numbers become tagged objects. The inverse is `fromJsonSafe`.
 */
export function toJsonSafe(value: unknown, seen = new WeakSet<object>()): unknown {
  if (value === null) return null

  switch (typeof value) {
    case 'string':
    case 'boolean':
      return value
    case 'number':
      if (Number.isNaN(value)) return { $number: 'NaN' }
      if (value === Infinity) return { $number: 'Infinity' }
      if (value === -Infinity) return { $number: '-Infinity' }
      if (Object.is(value, -0)) return { $number: '-0' }
      return value
    case 'bigint':
      return { $bigint: value.toString() }
    case 'undefined':
      return undefined
    case 'symbol':
    case 'function':
      return undefined
  }

  if (seen.has(value as object)) {
    throw new PacketMutatorError('Cannot serialize a cyclic value', { code: 'SERIALIZE_CYCLIC' })
  }

  if (Buffer.isBuffer(value)) return { $bytes: value.toString('base64') }
  if (value instanceof Uint8Array) {
    return { $bytes: Buffer.from(value).toString('base64') }
  }
  if (value instanceof ArrayBuffer) {
    return { $bytes: Buffer.from(value).toString('base64') }
  }
  if (value instanceof Date) return { $date: value.toISOString() }

  seen.add(value as object)
  try {
    if (Array.isArray(value)) {
      return value.map((entry) => toJsonSafe(entry, seen))
    }

    const record = value as Record<string, unknown>
    const output: Record<string, unknown> = {}
    for (const key of Object.keys(record)) {
      const entry = record[key]
      if (entry === undefined) continue
      output[key] = toJsonSafe(entry, seen)
    }
    return output
  } finally {
    seen.delete(value as object)
  }
}

/** Reverses the tagged values produced by `toJsonSafe`. Plain JSON passes through unchanged. */
export function fromJsonSafe(value: unknown): unknown {
  if (value === null || typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map(fromJsonSafe)

  const record = value as Record<string, unknown>
  const keys = Object.keys(record)

  if (keys.length === 1 && keys[0] === '$bytes') {
    const encoded = record.$bytes
    if (typeof encoded !== 'string') {
      throw new PacketMutatorError('$bytes must be a base64 string', { code: 'DESERIALIZE_INVALID' })
    }
    return Buffer.from(encoded, 'base64')
  }

  if (keys.length === 1 && keys[0] === '$bigint') {
    const encoded = record.$bigint
    if (typeof encoded !== 'string') {
      throw new PacketMutatorError('$bigint must be a string', { code: 'DESERIALIZE_INVALID' })
    }
    return BigInt(encoded)
  }

  if (keys.length === 1 && keys[0] === '$number') {
    switch (record.$number) {
      case 'NaN':
        return Number.NaN
      case 'Infinity':
        return Infinity
      case '-Infinity':
        return -Infinity
      case '-0':
        return -0
      default:
        throw new PacketMutatorError('Unknown $number tag', { code: 'DESERIALIZE_INVALID' })
    }
  }

  if (keys.length === 1 && keys[0] === '$date') {
    const encoded = record.$date
    if (typeof encoded !== 'string') {
      throw new PacketMutatorError('$date must be a string', { code: 'DESERIALIZE_INVALID' })
    }
    return new Date(encoded)
  }

  const output: Record<string, unknown> = {}
  for (const key of keys) output[key] = fromJsonSafe(record[key])
  return output
}
