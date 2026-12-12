import { EventEmitter } from 'node:events'

import { createBot } from 'mineflayer'
import type { Bot } from 'mineflayer'
import type { Client } from 'minecraft-protocol'
import registry from 'prismarine-registry'

export interface WrittenPacket {
  readonly name: string
  readonly params: Record<string, unknown>
}

/**
 * Minimal node-minecraft-protocol client stand-in.
 *
 * Implements the surface Mineflayer touches (`write`, `writeRaw`, `on`, `version`, `end`,
 * `registerChannel`, `writeChannel`) plus `receive()` to inject decoded clientbound packets.
 */
export class FakeClient extends EventEmitter {
  readonly version: string
  readonly writes: WrittenPacket[] = []
  readonly rawWrites: Buffer[] = []
  readonly channels: string[] = []
  state = 'play'
  wait_connect = false
  ended = false

  constructor(version: string) {
    super()
    this.version = version
  }

  write(name: string, params: Record<string, unknown>): void {
    this.writes.push({ name, params })
  }

  writeRaw(buffer: Uint8Array): void {
    this.rawWrites.push(Buffer.from(buffer))
  }

  registerChannel(name: string): void {
    this.channels.push(name)
  }

  writeChannel(): void {
    // Channel payloads are irrelevant for container tests.
  }

  supportFeature(feature: string): boolean {
    return registry(this.version).supportFeature(feature)
  }

  end(): void {
    this.ended = true
    this.emit('end')
  }

  /** Emits both the named event and the generic `packet` event, like nmp does. */
  receive(name: string, params: Record<string, unknown>): void {
    this.emit(name, params)
    this.emit('packet', params, { name })
  }

  packetsNamed(name: string): WrittenPacket[] {
    return this.writes.filter((packet) => packet.name === name)
  }
}

export function createFakeClient(options: { version: string }): FakeClient {
  return new FakeClient(options.version)
}

export interface FakeBot {
  readonly bot: Bot
  readonly client: FakeClient
  /** Resolves once internal plugins (including inventory) are injected. */
  readonly ready: Promise<void>
}

export function createMineflayerBotWithFakeClient(version: string): FakeBot {
  const client = createFakeClient({ version })
  const bot = createBot({
    username: 'differential',
    client: client as unknown as Client,
    auth: 'offline',
    version,
  })
  const ready = new Promise<void>((resolve) => {
    bot.once('inject_allowed', () => {
      setImmediate(resolve)
    })
  })
  return { bot, client, ready }
}

/** Two fake clients that forward each other's writes as inbound packets after a microtask. */
export function createLoopback(version: string): { a: FakeClient; b: FakeClient } {
  const a = new FakeClient(version)
  const b = new FakeClient(version)
  for (const [source, target] of [
    [a, b],
    [b, a],
  ] as const) {
    const originalWrite = source.write.bind(source)
    source.write = (name, params) => {
      originalWrite(name, params)
      queueMicrotask(() => target.receive(name, params))
    }
  }
  return { a, b }
}
