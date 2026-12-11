import { PacketValidationError } from '../util/errors.js'

export interface VarIntResult {
  readonly value: number
  readonly size: number
}

export interface FramedPacket {
  readonly body: Buffer
  readonly rest: Buffer
  readonly declaredLength: number
}

const MAX_VARINT_BYTES = 5
const DEFAULT_MAX_FRAME_LENGTH = 8 * 1024 * 1024

/** Reads an unsigned varint. Returns null when the buffer ends mid-varint. */
export function tryReadVarInt(buffer: Uint8Array, offset = 0): VarIntResult | null {
  let value = 0
  let shift = 0

  for (let i = 0; i < MAX_VARINT_BYTES; i += 1) {
    const index = offset + i
    if (index >= buffer.length) return null
    const byte = buffer[index]
    if (byte === undefined) return null
    value |= (byte & 0x7f) << shift
    if ((byte & 0x80) === 0) {
      return { value: value >>> 0, size: i + 1 }
    }
    shift += 7
  }

  throw new PacketValidationError('Varint is longer than 5 bytes', { offset })
}

export function readVarInt(buffer: Uint8Array, offset = 0): VarIntResult {
  const result = tryReadVarInt(buffer, offset)
  if (!result) {
    throw new PacketValidationError('Truncated varint', { offset, length: buffer.length })
  }
  return result
}

export function writeVarInt(value: number): Buffer {
  if (!Number.isInteger(value) || value < 0 || value > 0xffffffff) {
    throw new PacketValidationError('Varint value must be an unsigned 32-bit integer', { value })
  }

  const bytes: number[] = []
  let remaining = value
  do {
    let byte = remaining & 0x7f
    remaining >>>= 7
    if (remaining !== 0) byte |= 0x80
    bytes.push(byte)
  } while (remaining !== 0)

  return Buffer.from(bytes)
}

/** Splits an unframed packet body into its numeric ID and payload. */
export function splitPacketId(body: Uint8Array): { id: number; payload: Buffer } {
  const id = readVarInt(body, 0)
  return {
    id: id.value,
    payload: Buffer.from(body.subarray(id.size)),
  }
}

export function encodeFrame(body: Uint8Array): Buffer {
  return Buffer.concat([writeVarInt(body.length), Buffer.from(body)])
}

/** Reads one length-prefixed frame. Returns null when the buffer is incomplete. */
export function decodeFrame(
  buffer: Uint8Array,
  options: { maxLength?: number } = {},
): FramedPacket | null {
  const maxLength = options.maxLength ?? DEFAULT_MAX_FRAME_LENGTH
  const length = tryReadVarInt(buffer, 0)
  if (!length) return null

  if (length.value > maxLength) {
    throw new PacketValidationError('Frame exceeds the maximum allowed length', {
      declaredLength: length.value,
      maxLength,
    })
  }

  const start = length.size
  const end = start + length.value
  if (buffer.length < end) return null

  return {
    body: Buffer.from(buffer.subarray(start, end)),
    rest: Buffer.from(buffer.subarray(end)),
    declaredLength: length.value,
  }
}
