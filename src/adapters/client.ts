import type { ActionPlan } from '../actions/types.js'
import { createActionQueue } from '../actions/queue.js'
import type { ActionQueue } from '../actions/queue.js'
import type { PacketIntent } from '../actions/types.js'
import type { EncodedPacket, PacketEnvelope } from '../codec/types.js'
import { createSession } from '../state/session.js'
import type { Session } from '../state/session.js'
import type { ApplyResult, WindowSnapshotInput } from '../state/types.js'
import type { VersionProfile } from '../version/types.js'
import type { ProtocolClient } from './types.js'

export interface ClientAdapterOptions {
  readonly profile: VersionProfile
  /** Initial window for a new session. Ignored when `session` is supplied. */
  readonly window?: WindowSnapshotInput
  readonly session?: Session
}

function defaultWindow(): WindowSnapshotInput {
  return {
    windowId: 0,
    type: 'minecraft:inventory',
    slotCount: 46,
    slots: new Array(46).fill(null),
    cursor: null,
  }
}

/**
 * Bridges a node-minecraft-protocol-style client to a session and action queue.
 *
 * Inbound decoded packets update the session and legacy transaction replies are written back
 * automatically. Outbound plans are queued (one unconfirmed action by default) and written with
 * `client.write`. Nothing is monkey-patched: `dispose()` removes every listener the adapter added.
 */
export class MinecraftProtocolAdapter {
  readonly client: ProtocolClient
  readonly session: Session
  readonly queue: ActionQueue

  private readonly inbound: (data: unknown, meta: unknown) => void
  private disposed = false

  constructor(client: ProtocolClient, options: ClientAdapterOptions) {
    this.client = client
    this.session =
      options.session ??
      createSession({
        profile: options.profile,
        window: options.window ?? defaultWindow(),
      })
    this.queue = createActionQueue(this.session)
    this.queue.on('dispatch', ({ plan }) => {
      for (const intent of plan.intents) this.writeIntent(intent)
    })

    this.inbound = (data, meta) => {
      const name = (meta as { name: string }).name
      const params = data as Record<string, unknown>
      const result = this.session.apply({ direction: 'clientbound', name, params })
      for (const reply of result.replies) {
        this.client.write(reply.name, reply.params)
      }
    }
    this.client.on('packet', this.inbound)
  }

  /** Queues a plan; its intents are written as soon as earlier actions settle. */
  send(plan: ActionPlan): void {
    this.queue.enqueue(plan)
  }

  /** Commits and writes a plan immediately, bypassing the queue. */
  sendNow(plan: ActionPlan): void {
    plan.commit()
    for (const intent of plan.intents) this.writeIntent(intent)
  }

  writeIntent(intent: PacketIntent): void {
    this.client.write(intent.name, intent.params)
  }

  /** Uses `writeRaw` when available so mutated bytes are sent verbatim. */
  sendEncoded(packet: EncodedPacket): void {
    if (this.client.writeRaw) this.client.writeRaw(packet.buffer)
    else this.client.write(packet.name, packet.params)
  }

  /** Feeds a decoded clientbound packet manually (useful for tests and custom transports). */
  apply(packet: PacketEnvelope): ApplyResult {
    return this.session.apply(packet)
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    if (this.client.off) this.client.off('packet', this.inbound)
    else this.client.removeListener?.('packet', this.inbound)
    this.queue.dispose()
  }
}

export function createMinecraftProtocolAdapter(
  client: ProtocolClient,
  options: ClientAdapterOptions,
): MinecraftProtocolAdapter {
  return new MinecraftProtocolAdapter(client, options)
}
