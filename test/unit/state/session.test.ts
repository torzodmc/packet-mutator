import { describe, expect, it, vi } from 'vitest'

import {
  DesyncError,
  MutationLimitError,
  PacketValidationError,
  StateNotSyncedError,
  createProfile,
  createSession,
  deserializeSnapshot,
  serializeSnapshot,
} from '../../../src/index.js'
import type {
  ItemStack,
  PacketEnvelope,
  Session,
  SessionOptions,
  WindowSnapshot,
  WindowSnapshotInput,
} from '../../../src/index.js'

const stone = (count = 1): ItemStack => ({ itemId: 1, count, name: 'stone' })
const dirt = (count = 1): ItemStack => ({ itemId: 2, count, name: 'dirt' })

function rawSlot(version: string, itemId: number, count = 1): Record<string, unknown> {
  const profile = createProfile(version)
  switch (profile.features.slotEncoding) {
    case 'legacy':
      return { blockId: itemId, itemCount: count, itemDamage: 0 }
    case 'present':
      return { present: true, itemId, itemCount: count }
    case 'components':
      return { itemId, itemCount: count, components: [], removeComponents: [] }
  }
}

function emptySlot(version: string): Record<string, unknown> {
  return createProfile(version).emptySlot('full') as Record<string, unknown>
}

function rawWindow(
  version: string,
  entries: Readonly<Record<number, number>>,
  slotCount = 46,
): Record<string, unknown>[] {
  const items = new Array<Record<string, unknown>>(slotCount)
  for (let slot = 0; slot < slotCount; slot += 1) items[slot] = emptySlot(version)
  for (const [slot, itemId] of Object.entries(entries)) {
    items[Number(slot)] = rawSlot(version, itemId)
  }
  return items
}

function inventory(
  entries: Readonly<Record<number, ItemStack>> = {},
): WindowSnapshotInput {
  const slots = new Array<ItemStack | null>(46).fill(null)
  for (const [slot, item] of Object.entries(entries)) slots[Number(slot)] = item
  return {
    windowId: 0,
    type: 'minecraft:inventory',
    slotCount: 46,
    slots,
    gameMode: 'survival',
  }
}

function packet(name: string, params: Record<string, unknown>): PacketEnvelope {
  return { direction: 'clientbound', name, params }
}

function sessionFor(
  version: string,
  entries: Readonly<Record<number, ItemStack>> = {},
  options: Partial<Omit<SessionOptions, 'profile' | 'window'>> = {},
): Session {
  return createSession({
    profile: createProfile(version),
    window: inventory(entries),
    ...options,
  })
}

describe('session snapshots', () => {
  it('exposes normalized state and JSON-safe snapshots', () => {
    const session = sessionFor('1.20.4', { 36: stone(3) })
    expect(session.windowId).toBe(0)
    expect(session.revision).toBe(0)
    expect(session.state.slots).toHaveLength(46)
    expect(session.state.slots[36]).toEqual(stone(3))
    expect(session.pending).toEqual([])

    const snapshot = session.snapshot()
    expect(snapshot.slots[36]).not.toBe(session.state.slots[36])
    ;(snapshot.slots as (ItemStack | null)[])[36] = dirt()
    expect(session.state.slots[36]).toEqual(stone(3))
  })

  it('round-trips serialized snapshots including binary NBT', () => {
    const item: ItemStack = {
      itemId: 1,
      count: 1,
      name: 'stone',
      nbt: {
        type: 'compound',
        name: '',
        value: { payload: { type: 'byteArray', value: Buffer.from([1, 2, 3]) } },
      },
    }

    const session = sessionFor('1.16.5', { 36: item })
    session.apply(
      packet('held_item_slot', { slot: 4 }),
    )
    session.apply(
      packet('game_state_change', { reason: 'change_game_mode', gameMode: 1 }),
    )

    const json = JSON.parse(JSON.stringify(session.serialize())) as unknown
    const restored = deserializeSnapshot(json)

    expect(restored.selectedHotbar).toBe(4)
    expect(restored.gameMode).toBe('creative')
    expect(restored.slots[36]?.nbt).toEqual(item.nbt)
    const restoredBuffer = (
      restored.slots[36]?.nbt as {
        value: { payload: { value: Buffer } }
      }
    ).value.payload.value
    expect(Buffer.isBuffer(restoredBuffer)).toBe(true)
    expect([...restoredBuffer]).toEqual([1, 2, 3])

    expect(serializeSnapshot(restored).windowId).toBe(0)
  })

  it('rejects non-clientbound packets', () => {
    const session = sessionFor('1.20.4')
    expect(() =>
      session.apply({
        direction: 'serverbound',
        name: 'window_click',
        params: {},
      }),
    ).toThrow(PacketValidationError)
  })
})

describe('legacy transactions', () => {
  it('settles a predicted click when the server accepts its transaction', () => {
    const session = sessionFor('1.16.5', { 36: stone(1) })
    const settled = vi.fn()
    session.on('settled', settled)

    const action = session.commitAction({
      expected: {
        slots: [
          { slot: 36, item: null },
          { slot: 37, item: stone(1) },
        ],
      },
    })

    expect(action).toMatchObject({
      kind: 'click',
      windowId: 0,
      confirmation: 'transaction',
      legacyActionId: 1,
      status: 'pending',
    })
    expect(session.pending).toHaveLength(1)
    expect(session.state.slots[36]).toBeNull()
    expect(session.state.slots[37]).toEqual(stone(1))

    const first = session.apply(
      packet('set_slot', { windowId: 0, slot: 37, item: rawSlot('1.16.5', 1) }),
    )
    expect(first.settled).toHaveLength(0)
    session.apply(
      packet('set_slot', { windowId: 0, slot: 36, item: emptySlot('1.16.5') }),
    )
    expect(session.pending).toHaveLength(1)

    const result = session.apply(
      packet('transaction', { windowId: 0, action: 1, accepted: true }),
    )

    expect(result.handled).toBe(true)
    expect(result.replies).toEqual([])
    expect(result.settled.map((entry) => entry.id)).toEqual([action.id])
    expect(result.rejected).toEqual([])
    expect(session.pending).toHaveLength(0)
    expect(session.state.slots[36]).toBeNull()
    expect(session.state.slots[37]).toEqual(stone(1))
    expect(session.state.actionId).toBe(1)
    expect(settled).toHaveBeenCalledTimes(1)
    expect(settled.mock.calls[0]?.[0]).toMatchObject({
      action: { id: action.id, status: 'settled' },
      accepted: true,
    })
  })

  it('rolls back the prediction when the server rejects the transaction', () => {
    const session = sessionFor('1.8.9', { 36: stone(1) })
    const rejected = vi.fn()
    session.on('rejected', rejected)

    const action = session.commitAction({
      expected: {
        slots: [
          { slot: 36, item: null },
          { slot: 37, item: stone(1) },
        ],
      },
    })
    expect(action.legacyActionId).toBe(1)
    expect(session.state.slots[36]).toBeNull()

    const result = session.apply(
      packet('transaction', { windowId: 0, action: 1, accepted: false }),
    )

    expect(result.rejected.map((entry) => entry.id)).toEqual([action.id])
    expect(result.replies).toEqual([])
    expect(session.pending).toHaveLength(0)
    expect(session.state.slots[36]).toEqual(stone(1))
    expect(session.state.slots[37]).toBeNull()
    expect(rejected).toHaveBeenCalledTimes(1)
  })

  it('acknowledges unknown transactions without desyncing', () => {
    const session = sessionFor('1.16.5')

    const result = session.apply(
      packet('transaction', { windowId: 0, action: 99, accepted: true }),
    )

    expect(result.handled).toBe(true)
    expect(result.replies).toEqual([
      {
        direction: 'serverbound',
        name: 'transaction',
        params: { windowId: 0, action: 99, accepted: true },
      },
    ])
    expect(result.warnings).toHaveLength(1)
  })

  it('settles earlier actions when a later transaction arrives first', () => {
    const session = sessionFor('1.16.5', { 36: stone(2) })

    const first = session.commitAction({
      expected: { slots: [{ slot: 36, item: stone(1) }, { slot: 37, item: stone(1) }] },
    })
    const second = session.commitAction({
      expected: { slots: [{ slot: 37, item: dirt(1) }] },
    })

    expect(first.legacyActionId).toBe(1)
    expect(second.legacyActionId).toBe(2)

    const result = session.apply(
      packet('transaction', { windowId: 0, action: 2, accepted: true }),
    )

    expect(result.settled.map((entry) => entry.id)).toEqual([first.id, second.id])
    expect(session.pending).toHaveLength(0)
    expect(session.state.slots[36]).toEqual(stone(1))
    expect(session.state.slots[37]).toEqual(dirt(1))
  })

  it('keeps action IDs out of non-action eras', () => {
    const session = sessionFor('1.20.4')
    expect(session.allocateActionId()).toBeUndefined()

    const action = session.commitAction({
      expected: { slots: [{ slot: 36, item: stone(1) }] },
    })
    expect(action.confirmation).toBe('update')
    expect(action.legacyActionId).toBeUndefined()
  })
})

describe('state ID flow', () => {
  it('applies a window_items resync and uses the new state ID', () => {
    const session = sessionFor('1.20.4')

    const result = session.apply(
      packet('window_items', {
        windowId: 0,
        stateId: 5,
        items: rawWindow('1.20.4', { 36: 1 }),
        carriedItem: emptySlot('1.20.4'),
      }),
    )

    expect(result.handled).toBe(true)
    expect(result.stateChanged).toBe(true)
    expect(result.resync?.reason).toBe('window-items')
    expect(session.stateId).toBe(5)
    expect(session.state.slots[36]).toMatchObject({ itemId: 1, count: 1 })
  })

  it('settles a click after every changed slot is confirmed', () => {
    const session = sessionFor('1.20.4', { 36: stone(1) })
    session.apply(
      packet('window_items', {
        windowId: 0,
        stateId: 5,
        items: rawWindow('1.20.4', { 36: 1 }),
        carriedItem: emptySlot('1.20.4'),
      }),
    )

    const action = session.commitAction({
      expected: {
        slots: [
          { slot: 36, item: null },
          { slot: 37, item: stone(1) },
        ],
      },
    })
    expect(action.confirmation).toBe('update')

    const first = session.apply(
      packet('set_slot', {
        windowId: 0,
        stateId: 6,
        slot: 37,
        item: rawSlot('1.20.4', 1),
      }),
    )
    expect(first.settled).toHaveLength(0)
    expect(session.stateId).toBe(6)

    const second = session.apply(
      packet('set_slot', {
        windowId: 0,
        stateId: 7,
        slot: 36,
        item: emptySlot('1.20.4'),
      }),
    )
    expect(second.settled.map((entry) => entry.id)).toEqual([action.id])
    expect(session.pending).toHaveLength(0)
    expect(session.stateId).toBe(7)
    expect(session.state.slots[36]).toBeNull()
    expect(session.state.slots[37]).toMatchObject({ itemId: 1, count: 1 })
  })

  it('settles a predicted cursor when matching slots arrive without a cursor echo', () => {
    const session = sessionFor('1.20.4', { 36: stone(64) })
    session.apply(
      packet('window_items', {
        windowId: 0,
        stateId: 5,
        items: rawWindow('1.20.4', { 36: 64 }),
        carriedItem: emptySlot('1.20.4'),
      }),
    )

    const action = session.commitAction({
      expected: { slots: [{ slot: 36, item: null }], cursor: stone(64) },
    })
    const result = session.apply(
      packet('set_slot', {
        windowId: 0,
        stateId: 6,
        slot: 36,
        item: emptySlot('1.20.4'),
      }),
    )

    expect(result.settled.map((entry) => entry.id)).toEqual([action.id])
    expect(session.pending).toHaveLength(0)
    expect(session.state.cursor).toEqual(stone(64))
    // No cursor packet arrived; the server snapshot remains authoritative for
    // what was actually observed while the client prediction stays visible.
    expect(session.serverState.cursor).toBeNull()
  })

  it('resyncs and adopts content when the server sends a stale state ID', () => {
    const session = sessionFor('1.20.4')
    session.apply(
      packet('window_items', {
        windowId: 0,
        stateId: 9,
        items: rawWindow('1.20.4', {}),
        carriedItem: emptySlot('1.20.4'),
      }),
    )

    const result = session.apply(
      packet('set_slot', {
        windowId: 0,
        stateId: 8,
        slot: 36,
        item: rawSlot('1.20.4', 2),
      }),
    )

    expect(result.warnings.some((warning) => warning.includes('stale stateId'))).toBe(true)
    expect(result.resync?.reason).toBe('state-id')
    expect(session.state.slots[36]).toMatchObject({ itemId: 2, count: 1 })
  })

  it('emits a structured desync and adopts the server state', () => {
    const session = sessionFor('1.20.4', { 36: stone(1) })
    session.apply(
      packet('window_items', {
        windowId: 0,
        stateId: 5,
        items: rawWindow('1.20.4', { 36: 1 }),
        carriedItem: emptySlot('1.20.4'),
      }),
    )

    session.commitAction({
      expected: {
        slots: [
          { slot: 36, item: null },
          { slot: 37, item: stone(1) },
        ],
      },
    })

    const desync = vi.fn()
    session.on('desync', desync)

    const result = session.apply(
      packet('set_slot', {
        windowId: 0,
        stateId: 6,
        slot: 37,
        item: rawSlot('1.20.4', 2),
      }),
    )

    expect(result.desync?.slots).toHaveLength(1)
    expect(result.desync?.slots[0]).toMatchObject({
      slot: 37,
      expected: stone(1),
      actual: { itemId: 2, count: 1 },
    })
    expect(result.settled).toEqual([])
    expect(session.pending).toHaveLength(0)
    expect(session.state.slots[36]).toMatchObject({ itemId: 1, count: 1 })
    expect(session.state.slots[37]).toMatchObject({ itemId: 2, count: 1 })
    expect(desync).toHaveBeenCalledTimes(1)
  })

  it('can throw on desync after adopting the server state', () => {
    const session = sessionFor(
      '1.20.4',
      { 36: stone(1) },
      { onDesync: 'throw' },
    )
    session.commitAction({
      expected: { slots: [{ slot: 36, item: dirt(1) }] },
    })

    expect(() =>
      session.apply(
        packet('set_slot', {
          windowId: 0,
          stateId: 2,
          slot: 36,
          item: rawSlot('1.20.4', 1),
        }),
      ),
    ).toThrow(DesyncError)
    expect(session.pending).toHaveLength(0)
    expect(session.state.slots[36]).toMatchObject({ itemId: 1, count: 1 })
  })

  it('settles a pending click from a full window_items resync', () => {
    const session = sessionFor('1.20.4', { 36: stone(1) })

    const action = session.commitAction({
      expected: {
        slots: [
          { slot: 36, item: null },
          { slot: 37, item: stone(1) },
        ],
      },
    })

    const result = session.apply(
      packet('window_items', {
        windowId: 0,
        stateId: 6,
        items: rawWindow('1.20.4', { 37: 1 }),
        carriedItem: emptySlot('1.20.4'),
      }),
    )

    expect(result.settled.map((entry) => entry.id)).toEqual([action.id])
    expect(result.resync?.reason).toBe('window-items')
    expect(session.pending).toHaveLength(0)
    expect(session.state.slots[36]).toBeNull()
    expect(session.state.slots[37]).toMatchObject({ itemId: 1, count: 1 })
  })
})

describe('window lifecycle', () => {
  it('buffers window_items that arrive before open_window', () => {
    const session = sessionFor('1.20.4')

    const buffered = session.apply(
      packet('window_items', {
        windowId: 1,
        stateId: 12,
        items: rawWindow('1.20.4', { 0: 1 }, 63),
        carriedItem: emptySlot('1.20.4'),
      }),
    )
    expect(buffered.handled).toBe(true)
    expect(session.windowId).toBe(0)

    const opened = session.apply(
      packet('open_window', {
        windowId: 1,
        inventoryType: 2,
        windowTitle: 'Chest',
      }),
    )

    expect(opened.resync?.reason).toBe('open-window')
    expect(session.windowId).toBe(1)
    expect(session.state.type).toBe('minecraft:generic_9x3')
    expect(session.state.slots).toHaveLength(63)
    expect(session.state.slots[0]).toMatchObject({ itemId: 1, count: 1 })
    expect(session.stateId).toBe(12)
  })

  it('waits for contents after open_window without buffered items', () => {
    const session = sessionFor('1.20.4')

    session.apply(
      packet('open_window', {
        windowId: 1,
        inventoryType: 2,
        windowTitle: 'Chest',
      }),
    )

    expect(session.awaitingContents).toBe(true)
    expect(() =>
      session.commitAction({
        expected: { slots: [{ slot: 0, item: stone(1) }] },
      }),
    ).toThrow(StateNotSyncedError)

    session.apply(
      packet('window_items', {
        windowId: 1,
        stateId: 1,
        items: rawWindow('1.20.4', {}, 63),
        carriedItem: emptySlot('1.20.4'),
      }),
    )
    expect(session.awaitingContents).toBe(false)

    const action = session.commitAction({
      expected: { slots: [{ slot: 0, item: stone(1) }] },
    })
    expect(action.windowId).toBe(1)
  })

  it('copies the player area back to window 0 on close_window', () => {
    const session = sessionFor('1.20.4')
    session.apply(
      packet('open_window', {
        windowId: 1,
        inventoryType: 2,
        windowTitle: 'Chest',
      }),
    )
    session.apply(
      packet('window_items', {
        windowId: 1,
        stateId: 1,
        items: rawWindow('1.20.4', { 27: 1 }, 63),
        carriedItem: emptySlot('1.20.4'),
      }),
    )

    const result = session.apply(packet('close_window', { windowId: 1 }))

    expect(result.resync?.reason).toBe('close-window')
    expect(session.windowId).toBe(0)
    expect(session.state.slots).toHaveLength(46)
    expect(session.state.slots[9]).toMatchObject({ itemId: 1, count: 1 })
  })

  it('routes trailing window_items after close into the player inventory', () => {
    const session = sessionFor('1.20.4')
    session.apply(
      packet('open_window', {
        windowId: 1,
        inventoryType: 2,
        windowTitle: 'Chest',
      }),
    )
    session.apply(
      packet('window_items', {
        windowId: 1,
        stateId: 1,
        items: rawWindow('1.20.4', {}, 63),
        carriedItem: emptySlot('1.20.4'),
      }),
    )
    session.apply(packet('close_window', { windowId: 1 }))

    const result = session.apply(
      packet('window_items', {
        windowId: 1,
        stateId: 2,
        items: rawWindow('1.20.4', { 27: 2 }, 63),
        carriedItem: emptySlot('1.20.4'),
      }),
    )

    expect(result.handled).toBe(true)
    expect(session.windowId).toBe(0)
    expect(session.state.slots[9]).toMatchObject({ itemId: 2, count: 1 })
  })

  it('clears pending actions when a new window opens', () => {
    const session = sessionFor('1.16.5', { 36: stone(1) })
    session.commitAction({
      expected: { slots: [{ slot: 36, item: null }] },
    })
    expect(session.pending).toHaveLength(1)

    session.apply(
      packet('open_window', {
        windowId: 2,
        inventoryType: 0,
        windowTitle: 'Furnace',
      }),
    )

    expect(session.pending).toHaveLength(0)
    expect(session.windowId).toBe(2)
  })
})

describe('cursor, hotbar, and game mode', () => {
  it('treats set_slot slot -1 as the cursor', () => {
    const session = sessionFor('1.16.5')

    session.apply(
      packet('set_slot', {
        windowId: 0,
        slot: -1,
        item: rawSlot('1.16.5', 1, 2),
      }),
    )

    expect(session.state.cursor).toMatchObject({ itemId: 1, count: 2 })
  })

  it('handles set_cursor_item on 1.21.4', () => {
    const session = sessionFor('1.21.4')

    const result = session.apply(
      packet('set_cursor_item', {
        contents: rawSlot('1.21.4', 1),
      }),
    )

    expect(result.handled).toBe(true)
    expect(session.state.cursor).toMatchObject({ itemId: 1, count: 1 })
  })

  it('maps set_player_inventory slot IDs to window 0 slots', () => {
    const session = sessionFor('1.21.4')

    session.apply(
      packet('set_player_inventory', {
        slotId: 0,
        contents: rawSlot('1.21.4', 1),
      }),
    )
    session.apply(
      packet('set_player_inventory', {
        slotId: 39,
        contents: rawSlot('1.21.4', 2),
      }),
    )
    session.apply(
      packet('set_player_inventory', {
        slotId: 40,
        contents: rawSlot('1.21.4', 3),
      }),
    )

    expect(session.state.slots[36]).toMatchObject({ itemId: 1, count: 1 })
    expect(session.state.slots[5]).toMatchObject({ itemId: 2, count: 1 })
    expect(session.state.slots[45]).toMatchObject({ itemId: 3 })
  })

  it('tracks the selected hotbar slot', () => {
    const session = sessionFor('1.20.4')
    expect(session.selectedHotbar).toBeUndefined()

    session.apply(packet('held_item_slot', { slot: 3 }))
    expect(session.selectedHotbar).toBe(3)
  })

  it('updates the game mode only for a mode-change reason', () => {
    const session = sessionFor('1.20.4')

    session.apply(
      packet('game_state_change', { reason: 'fade_value', gameMode: 1 }),
    )
    expect(session.gameMode).toBe('survival')

    session.apply(
      packet('game_state_change', { reason: 'change_game_mode', gameMode: 1 }),
    )
    expect(session.gameMode).toBe('creative')
  })

  it('ignores unknown clientbound packets without crashing', () => {
    const session = sessionFor('1.20.4')
    const debug = vi.fn()
    session.on('debug', debug)

    const result = session.apply(packet('set_health', { health: 20 }))

    expect(result.handled).toBe(false)
    expect(result.stateChanged).toBe(false)
    expect(debug).toHaveBeenCalledTimes(1)
  })
})

describe('action limits and rollback', () => {
  it('enforces maxPendingActions', () => {
    const session = sessionFor('1.20.4', {}, { maxPendingActions: 1 })
    session.commitAction({ expected: { slots: [{ slot: 36, item: stone(1) }] } })

    expect(() =>
      session.commitAction({ expected: { slots: [{ slot: 37, item: stone(1) }] } }),
    ).toThrow(MutationLimitError)
  })

  it('enforces strictConfirmation', () => {
    const session = sessionFor('1.20.4', {}, { strictConfirmation: true })
    session.commitAction({ expected: { slots: [{ slot: 36, item: stone(1) }] } })

    expect(() =>
      session.commitAction({ expected: { slots: [{ slot: 37, item: stone(1) }] } }),
    ).toThrow(MutationLimitError)
  })

  it('does not count immediate actions against the queue', () => {
    const session = sessionFor('1.20.4', {}, { maxPendingActions: 1 })

    const action = session.commitAction({
      expected: { slots: [{ slot: 36, item: stone(1) }] },
      requiresConfirmation: false,
    })
    expect(action.status).toBe('settled')
    expect(session.pending).toHaveLength(0)

    session.commitAction({ expected: { slots: [{ slot: 37, item: stone(1) }] } })
    expect(session.pending).toHaveLength(1)
  })

  it('rolls back predicted state when pending actions are aborted', () => {
    const session = sessionFor('1.20.4', { 36: stone(1) })
    session.commitAction({
      expected: { slots: [{ slot: 36, item: null }, { slot: 37, item: stone(1) }] },
    })
    expect(session.state.slots[36]).toBeNull()

    const aborted = session.abortPending({ adoptServer: true })

    expect(aborted).toHaveLength(1)
    expect(aborted[0]?.status).toBe('aborted')
    expect(session.state.slots[36]).toEqual(stone(1))
    expect(session.state.slots[37]).toBeNull()
  })

  it('resync replaces the window and clears pending state', () => {
    const session = sessionFor('1.20.4', { 36: stone(1) })
    session.commitAction({ expected: { slots: [{ slot: 36, item: null }] } })

    const snapshot = session.resync({
      windowId: 0,
      type: 'minecraft:inventory',
      slotCount: 46,
      slots: new Array(46).fill(null),
      stateId: 11,
    })

    expect(snapshot.stateId).toBe(11)
    expect(session.pending).toHaveLength(0)
    expect(session.state.slots[36]).toBeNull()
  })

  it('emits state and resync events with the pre-resync snapshot', () => {
    const session = sessionFor('1.20.4', { 36: stone(1) })
    const changes: Array<{ cause: string; before: WindowSnapshot; after: WindowSnapshot }> = []
    const resyncs: unknown[] = []
    session.on('state', (event) => changes.push(event))
    session.on('resync', (event) => resyncs.push(event))

    session.resync({
      windowId: 0,
      type: 'minecraft:inventory',
      slotCount: 46,
      slots: new Array(46).fill(null),
    })

    expect(changes).toHaveLength(1)
    expect(changes[0]?.cause).toBe('resync')
    expect(changes[0]?.before.slots[36]).toEqual(stone(1))
    expect(changes[0]?.after.slots[36]).toBeNull()
    expect(resyncs).toHaveLength(1)
  })

  it('resets to a fresh inventory after a respawn', () => {
    const session = sessionFor('1.20.4', { 36: stone(1) })
    session.apply(packet('held_item_slot', { slot: 2 }))

    const resync = vi.fn()
    session.on('resync', resync)
    const snapshot = session.reset()

    expect(snapshot.windowId).toBe(0)
    expect(snapshot.slots).toHaveLength(46)
    expect(snapshot.slots.every((item) => item === null)).toBe(true)
    expect(snapshot.selectedHotbar).toBe(2)
    expect(snapshot.stateId).toBeUndefined()
    expect(resync).toHaveBeenCalledWith(
      expect.objectContaining({ reason: 'server-reset' }),
    )
  })

  it('exposes a JSON-safe toJSON payload', () => {
    const session = sessionFor('1.20.4', { 36: stone(1) })
    const parsed = JSON.parse(JSON.stringify(session)) as Record<string, unknown>
    expect(parsed.windowId).toBe(0)
    expect(parsed.slotCount).toBe(46)
  })
})

describe('additional protocol coverage', () => {
  it('confirms a 1.17 click from slot updates', () => {
    const session = sessionFor('1.17', { 36: stone(1) })

    const action = session.commitAction({
      expected: {
        slots: [
          { slot: 36, item: null },
          { slot: 37, item: stone(1) },
        ],
      },
    })
    expect(action).toMatchObject({ confirmation: 'update' })
    expect(action.legacyActionId).toBeUndefined()

    const first = session.apply(
      packet('set_slot', { windowId: 0, slot: 37, item: rawSlot('1.17', 1) }),
    )
    expect(first.settled).toHaveLength(0)

    const second = session.apply(
      packet('set_slot', { windowId: 0, slot: 36, item: emptySlot('1.17') }),
    )
    expect(second.settled.map((entry) => entry.id)).toEqual([action.id])
    expect(session.pending).toHaveLength(0)
  })

  it('wraps legacy action IDs and accepts explicit IDs', () => {
    const session = createSession({
      profile: createProfile('1.16.5'),
      window: { ...inventory(), actionId: 32766 },
    })

    expect(session.allocateActionId()).toBe(32767)
    expect(session.allocateActionId()).toBe(1)
    expect(session.state.actionId).toBe(1)

    const action = session.commitAction({
      expected: { slots: [{ slot: 0, item: stone(1) }] },
      legacyActionId: 42,
    })
    expect(action.legacyActionId).toBe(42)
    expect(session.nextActionId).toBe(42)
    expect(session.allocateActionId()).toBe(43)
  })

  it('clears later pending actions when an earlier action desyncs', () => {
    const session = sessionFor('1.20.4', { 36: stone(1) })

    const first = session.commitAction({
      expected: { slots: [{ slot: 36, item: stone(2) }] },
    })
    session.commitAction({
      expected: { slots: [{ slot: 37, item: stone(1) }] },
    })
    expect(session.pending).toHaveLength(2)

    const result = session.apply(
      packet('set_slot', {
        windowId: 0,
        stateId: 2,
        slot: 36,
        item: rawSlot('1.20.4', 2),
      }),
    )

    expect(result.desync?.action?.id).toBe(first.id)
    expect(session.pending).toHaveLength(0)
    expect(session.state.slots[37]).toBeNull()
  })

  it('opens a horse window', () => {
    const session = sessionFor('1.16.5')

    const opened = session.apply(
      packet('open_horse_window', { windowId: 3, nbSlots: 2, entityId: 99 }),
    )

    expect(opened.handled).toBe(true)
    expect(session.windowId).toBe(3)
    expect(session.state.type).toBe('minecraft:horse')
    expect(session.state.slots).toHaveLength(38)
    expect(session.awaitingContents).toBe(true)
  })

  it('maps a legacy string menu type from open_window', () => {
    const session = sessionFor('1.12.2')

    session.apply(
      packet('open_window', {
        windowId: 1,
        inventoryType: 'minecraft:chest',
        windowTitle: 'Chest',
        slotCount: 63,
        entityId: 0,
      }),
    )
    session.apply(
      packet('window_items', {
        windowId: 1,
        items: rawWindow('1.12.2', {}, 63),
      }),
    )

    expect(session.state.type).toBe('minecraft:generic_9x3')
    expect(session.state.slots).toHaveLength(63)
  })

  it('rejects legacy action IDs on state-ID versions', () => {
    const session = sessionFor('1.20.4')
    expect(() =>
      session.commitAction({
        expected: { slots: [{ slot: 0, item: stone(1) }] },
        legacyActionId: 1,
      }),
    ).toThrow(PacketValidationError)
  })

  it('ignores inventory packets that do not exist on the version', () => {
    const session = sessionFor('1.20.4')
    const debug = vi.fn()
    session.on('debug', debug)

    const result = session.apply(
      packet('set_cursor_item', { contents: rawSlot('1.20.4', 1) }),
    )

    expect(result.handled).toBe(false)
    expect(session.state.cursor).toBeNull()
    expect(debug).toHaveBeenCalledTimes(1)
  })

  it('ignores set_slot for an unknown window with a warning', () => {
    const session = sessionFor('1.20.4')

    const result = session.apply(
      packet('set_slot', {
        windowId: 4,
        stateId: 1,
        slot: 0,
        item: rawSlot('1.20.4', 1),
      }),
    )

    expect(result.handled).toBe(true)
    expect(result.stateChanged).toBe(false)
    expect(result.warnings).toHaveLength(1)
  })

  it('accepts numeric game-mode reasons', () => {
    const session = sessionFor('1.20.4')
    session.apply(packet('game_state_change', { reason: 3, gameMode: 2 }))
    expect(session.gameMode).toBe('adventure')
  })

  it('rejects malformed clientbound inventory packets before applying them', () => {
    const session = sessionFor('1.20.4')

    expect(() =>
      session.apply(
        packet('window_items', {
          windowId: 0,
          stateId: 1,
          items: [{}],
          carriedItem: emptySlot('1.20.4'),
        }),
      ),
    ).toThrow(PacketValidationError)
    expect(session.state.slots.every((item) => item === null)).toBe(true)
  })
})
