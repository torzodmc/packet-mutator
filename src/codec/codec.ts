import minecraftProtocol from 'minecraft-protocol'

import { deepEqual } from '../util/deep-equal.js'
import { PacketNotFoundError, PacketValidationError } from '../util/errors.js'
import { asArray, asRecord } from '../util/object.js'
import { createItemCodec } from '../item/item-codec.js'
import { normalizePacketName } from '../version/profile.js'
import type { Direction, VersionProfile } from '../version/types.js'
import { decodeFrame, encodeFrame, splitPacketId } from './framing.js'
import type {
  Codec,
  CodecOptions,
  DecodeOptions,
  EncodeOptions,
  EncodedPacket,
  PacketEnvelope,
} from './types.js'
import { validatePacket } from './validation.js'
import type { PacketValidationContext, ValidatablePacket } from './validation.js'

const { createSerializer, createDeserializer } = minecraftProtocol

interface ProtocolSerializer {
  createPacketBuffer(packet: { name: string; params: Record<string, unknown> }): Buffer
}

interface ProtocolDeserializer {
  parsePacketBuffer(buffer: Buffer): {
    data: { name: string; params: Record<string, unknown> }
    metadata?: { size?: number }
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function asBuffer(value: unknown): Buffer {
  if (Buffer.isBuffer(value)) return value
  if (value instanceof Uint8Array) return Buffer.from(value)
  throw new PacketValidationError('Protocol serializer returned a non-buffer value', {
    valueType: typeof value,
  })
}

function validateDecoded(
  packet: { name: string; params: Record<string, unknown> },
  context: string,
): { name: string; params: Record<string, unknown> } {
  if (typeof packet.name !== 'string' || packet.name.length === 0) {
    throw new PacketValidationError(`Decoded packet has no name (${context})`)
  }
  if (!asRecord(packet.params)) {
    throw new PacketValidationError(`Decoded packet has no params object (${context})`, {
      name: packet.name,
    })
  }
  return packet
}

/**
 * protodef decodes an absent `option<T>` as undefined. The public API uses null for the empty
 * hashed click slot, so normalize those fields as soon as they come off the wire.
 */
function normalizeDecodedPacket(
  profile: VersionProfile,
  packet: { name: string; params: Record<string, unknown> },
): { name: string; params: Record<string, unknown> } {
  if (packet.name !== 'window_click' || !profile.features.hashedClick) return packet

  const params: Record<string, unknown> = { ...packet.params }
  if (params.cursorItem === undefined) params.cursorItem = null

  const changedSlots = asArray(params.changedSlots)
  if (changedSlots) {
    params.changedSlots = changedSlots.map((entry) => {
      const record = asRecord(entry)
      if (!record || record.item !== undefined) return entry
      return { ...record, item: null }
    })
  }

  return { name: packet.name, params }
}

function verifySubset(
  original: Record<string, unknown>,
  decoded: Record<string, unknown>,
  name: string,
): void {
  for (const key of Object.keys(original)) {
    if (!Object.prototype.hasOwnProperty.call(decoded, key)) {
      throw new PacketValidationError(`Encode/decode verification lost field "${key}"`, {
        packet: name,
        field: key,
      })
    }
    if (!deepEqual(original[key], decoded[key])) {
      throw new PacketValidationError(`Encode/decode verification changed field "${key}"`, {
        packet: name,
        field: key,
        before: original[key],
        after: decoded[key],
      })
    }
  }
}

export function createCodec(profile: VersionProfile, options: CodecOptions = {}): Codec {
  const items = createItemCodec(profile, options.hasher ? { hasher: options.hasher } : {})

  const serializers = new Map<Direction, ProtocolSerializer>()
  const deserializers = new Map<Direction, ProtocolDeserializer>()

  function getSerializer(direction: Direction): ProtocolSerializer {
    const cached = serializers.get(direction)
    if (cached) return cached

    const serializer = createSerializer({
      state: 'play',
      isServer: direction === 'clientbound',
      version: profile.resolvedVersion,
      ...(options.customPackets === undefined ? {} : { customPackets: options.customPackets }),
    } as unknown as Parameters<typeof createSerializer>[0]) as unknown as ProtocolSerializer

    serializers.set(direction, serializer)
    return serializer
  }

  function getDeserializer(direction: Direction): ProtocolDeserializer {
    const cached = deserializers.get(direction)
    if (cached) return cached

    const deserializer = createDeserializer({
      state: 'play',
      isServer: direction === 'serverbound',
      version: profile.resolvedVersion,
      ...(options.customPackets === undefined ? {} : { customPackets: options.customPackets }),
    } as unknown as Parameters<typeof createDeserializer>[0]) as unknown as ProtocolDeserializer

    deserializers.set(direction, deserializer)
    return deserializer
  }

  function encode(packet: EncodeOptions): EncodedPacket {
    const direction = packet.direction
    const name = normalizePacketName(packet.name)
    if (!profile.hasPacket(name, direction)) {
      throw new PacketNotFoundError(name, direction, profile.version)
    }

    if (packet.validate !== false) {
      validatePacket(
        profile,
        { direction, name, params: packet.params },
        packet.slotCount === undefined ? {} : { slotCount: packet.slotCount },
      )
    }

    let raw: Buffer
    try {
      raw = asBuffer(getSerializer(direction).createPacketBuffer({ name, params: packet.params }))
    } catch (error) {
      if (error instanceof PacketValidationError) throw error
      throw new PacketValidationError(`Failed to encode ${name}`, {
        packet: name,
        direction,
        reason: errorMessage(error),
      })
    }

    const { id, payload } = splitPacketId(raw)
    const expectedId = profile.packetId(name, direction)
    if (id !== expectedId) {
      throw new PacketValidationError(`Encoded packet ID does not match the profile`, {
        packet: name,
        direction,
        encodedId: id,
        expectedId,
      })
    }

    const encoded: EncodedPacket = {
      direction,
      name,
      id,
      payload,
      buffer: raw,
      params: packet.params,
    }

    if (options.verify && packet.validate !== false) {
      const decoded = decode(raw, { direction })
      verifySubset(packet.params, decoded.params, name)
    }

    return encoded
  }

  function decode(buffer: Uint8Array, decodeOptions: DecodeOptions): PacketEnvelope {
    const direction = decodeOptions.direction
    let body = asBuffer(buffer)

    if (decodeOptions.framed) {
      const frame = decodeFrame(body)
      if (!frame) {
        throw new PacketValidationError('Incomplete framed packet', {
          direction,
          length: body.length,
        })
      }
      body = frame.body
    }

    let parsed: { name: string; params: Record<string, unknown> }
    try {
      const result = getDeserializer(direction).parsePacketBuffer(body)
      parsed = normalizeDecodedPacket(profile, validateDecoded(result.data, direction))
    } catch (error) {
      if (error instanceof PacketValidationError) throw error
      throw new PacketValidationError(`Failed to decode packet`, {
        direction,
        reason: errorMessage(error),
      })
    }

    const { id } = splitPacketId(body)
    return {
      direction,
      name: parsed.name,
      params: parsed.params,
      id,
      raw: body,
    }
  }

  function validate(
    packet: ValidatablePacket,
    context: PacketValidationContext = {},
  ): void {
    validatePacket(profile, packet, context)
  }

  return {
    profile,
    items,
    encode,
    decode,
    encodeFramed(packet: EncodeOptions): Buffer {
      return encodeFrame(encode(packet).buffer)
    },
    decodeFramed(buffer, decodeOptions) {
      const frame = decodeFrame(buffer, decodeOptions)
      if (!frame) return null
      return {
        packet: decode(frame.body, { direction: decodeOptions.direction }),
        rest: frame.rest,
      }
    },
    validate,
    packetId(name: string, direction: Direction): number {
      return profile.packetId(name, direction)
    },
    packetName(id: number, direction: Direction): string | undefined {
      return profile.packetName(id, direction)
    },
    packetNames(direction: Direction): string[] {
      return profile.packetNames(direction)
    },
  }
}
