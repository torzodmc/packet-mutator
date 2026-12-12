import { createProfile, createSession } from '../../../src/index.js'
import type {
  ItemStack,
  PacketEnvelope,
  Session,
  SessionOptions,
  WindowSnapshotInput,
} from '../../../src/index.js'

export const stone = (count = 1): ItemStack => ({ itemId: 1, count, name: 'stone' })
export const dirt = (count = 1): ItemStack => ({ itemId: 2, count, name: 'dirt' })

export interface SnapshotOptions {
  readonly windowId?: number
  readonly type?: string
  readonly slotCount?: number
  readonly entries?: Readonly<Record<number, ItemStack>>
  readonly cursor?: ItemStack | null
  readonly gameMode?: 'survival' | 'creative' | 'adventure' | 'spectator'
  readonly stateId?: number
}

export function snapshot(options: SnapshotOptions = {}): WindowSnapshotInput {
  const windowId = options.windowId ?? 0
  const slotCount = options.slotCount ?? 46
  const slots = new Array<ItemStack | null>(slotCount).fill(null)
  for (const [slot, item] of Object.entries(options.entries ?? {})) {
    slots[Number(slot)] = item
  }
  return {
    windowId,
    type: options.type ?? (windowId === 0 ? 'minecraft:inventory' : 'minecraft:container'),
    slotCount,
    slots,
    cursor: options.cursor ?? null,
    gameMode: options.gameMode ?? 'survival',
    ...(options.stateId === undefined ? {} : { stateId: options.stateId }),
  }
}

export function sessionFor(
  version: string,
  options: SnapshotOptions & Partial<Omit<SessionOptions, 'profile' | 'window'>> = {},
): Session {
  return createSession({
    profile: createProfile(version),
    window: snapshot(options),
    ...(options.gameMode === undefined ? {} : { gameMode: options.gameMode }),
    ...(options.menu === undefined ? {} : { menu: options.menu }),
    ...(options.prediction === undefined ? {} : { prediction: options.prediction }),
    ...(options.closeAction === undefined ? {} : { closeAction: options.closeAction }),
    ...(options.hasher === undefined ? {} : { hasher: options.hasher }),
    ...(options.maxPendingActions === undefined
      ? {}
      : { maxPendingActions: options.maxPendingActions }),
  })
}

/** A clientbound `window_items` echoing the session's predicted state, confirming it. */
export function confirmWindowItems(session: Session): PacketEnvelope {
  const state = session.state
  const params: Record<string, unknown> = {
    windowId: state.windowId,
    items: state.slots.map((item) => session.items.toNotch(item, { scope: 'full' })),
  }
  if (session.profile.features.stateId) {
    params.stateId = (session.stateId ?? 0) + 1
    params.carriedItem = session.items.toNotch(state.cursor, { scope: 'full' })
  }
  return { direction: 'clientbound', name: 'window_items', params }
}

export function packet(name: string, params: Record<string, unknown>): PacketEnvelope {
  return { direction: 'clientbound', name, params }
}
