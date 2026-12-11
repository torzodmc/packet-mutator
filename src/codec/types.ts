import type { ComponentHasher } from '../item/types.js'
import type { ItemCodec } from '../item/item-codec.js'
import type { Direction, VersionProfile } from '../version/types.js'
import type { PacketValidationContext, ValidatablePacket } from './validation.js'

export interface PacketEnvelope {
  readonly direction: Direction
  readonly name: string
  readonly params: Record<string, unknown>
  readonly id?: number
  /** Unframed packet body: varint packet ID followed by the payload. */
  readonly raw?: Buffer
  readonly meta?: Record<string, unknown>
  readonly seq?: number
}

export interface EncodedPacket {
  readonly direction: Direction
  readonly name: string
  readonly id: number
  readonly payload: Buffer
  /** Varint packet ID followed by the payload, without a length prefix. */
  readonly buffer: Buffer
  readonly params: Record<string, unknown>
}

export interface EncodeOptions {
  readonly direction: Direction
  readonly name: string
  readonly params: Record<string, unknown>
  /** Window size used to range-check slot indices. */
  readonly slotCount?: number
  /** Set to false only for raw/diagnostic packets. Defaults to true. */
  readonly validate?: boolean
}

export interface DecodeOptions {
  readonly direction: Direction
  /** Read a varint length prefix before the packet body. */
  readonly framed?: boolean
}

export interface CodecOptions {
  readonly customPackets?: unknown
  /** Verify encode→decode field equality. Defaults to false. */
  readonly verify?: boolean
  readonly hasher?: ComponentHasher
}

export interface Codec {
  readonly profile: VersionProfile
  readonly items: ItemCodec
  encode(packet: EncodeOptions): EncodedPacket
  decode(buffer: Uint8Array, options: DecodeOptions): PacketEnvelope
  encodeFramed(packet: EncodeOptions): Buffer
  decodeFramed(
    buffer: Uint8Array,
    options: { direction: Direction; maxLength?: number },
  ): { packet: PacketEnvelope; rest: Buffer } | null
  validate(
    packet: ValidatablePacket,
    context?: PacketValidationContext,
  ): void
  packetId(name: string, direction: Direction): number
  packetName(id: number, direction: Direction): string | undefined
  packetNames(direction: Direction): string[]
}
