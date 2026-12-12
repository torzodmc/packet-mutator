import type { PacketEnvelope } from '../codec/types.js'
import type { EncodedPacket } from '../codec/types.js'

export interface PacketSource {
  /** Subscribes to decoded inbound packets. Returns an unsubscribe function. */
  onPacket(listener: (packet: PacketEnvelope) => void): () => void
}

/** The subset of a node-minecraft-protocol client the adapters rely on. */
export interface ProtocolClient {
  write(name: string, params: Record<string, unknown>): unknown
  writeRaw?(buffer: Uint8Array): unknown
  on(event: string, listener: (...args: unknown[]) => void): unknown
  removeListener?(event: string, listener: (...args: unknown[]) => void): unknown
  off?(event: string, listener: (...args: unknown[]) => void): unknown
  readonly version?: string
}

export interface MineflayerBotLike {
  readonly _client: ProtocolClient
  readonly version: string
}

export type { EncodedPacket, PacketEnvelope }
