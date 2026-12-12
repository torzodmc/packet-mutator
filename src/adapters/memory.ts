import type { EncodedPacket, PacketEnvelope } from '../codec/types.js'
import type { PacketSink } from '../journal/types.js'
import { TypedEmitter } from '../util/emitter.js'
import type { PacketSource } from './types.js'

/** Collects sent packets in memory for tests, replays, and differential comparisons. */
export class MemoryPacketSink implements PacketSink {
  readonly packets: EncodedPacket[] = []

  send(packet: EncodedPacket): void {
    this.packets.push(packet)
  }

  sendMany(packets: readonly EncodedPacket[]): void {
    for (const packet of packets) this.send(packet)
  }

  get length(): number {
    return this.packets.length
  }

  /** Unframed packet bodies (id + payload) in send order. */
  get raw(): readonly Buffer[] {
    return this.packets.map((packet) => packet.buffer)
  }

  clear(): void {
    this.packets.length = 0
  }

  toJSON(): readonly Record<string, unknown>[] {
    return this.packets.map((packet) => ({
      direction: packet.direction,
      name: packet.name,
      id: packet.id,
      params: packet.params,
      buffer: packet.buffer.toString('base64'),
    }))
  }
}

/** Scriptable in-memory packet source for tests. */
export class MemoryPacketSource implements PacketSource {
  private readonly emitter = new TypedEmitter<{ packet: PacketEnvelope }>()

  onPacket(listener: (packet: PacketEnvelope) => void): () => void {
    this.emitter.on('packet', listener)
    return () => {
      this.emitter.off('packet', listener)
    }
  }

  emit(packet: PacketEnvelope): void {
    this.emitter.emit('packet', packet)
  }
}

export function createMemorySink(): MemoryPacketSink {
  return new MemoryPacketSink()
}

export function createMemorySource(): MemoryPacketSource {
  return new MemoryPacketSource()
}
