import type { EncodedPacket } from '../codec/types.js'
import type { PacketSink } from '../journal/types.js'

/** Collects sent packets in memory for tests, replays, and differential comparisons. */
export class MemoryPacketSink implements PacketSink {
  readonly packets: EncodedPacket[] = []

  send(packet: EncodedPacket): void {
    this.packets.push(packet)
  }

  get length(): number {
    return this.packets.length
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
