import { describe, expect, it } from 'vitest'

import {
  PacketNotFoundError,
  PacketValidationError,
  StateNotSyncedError,
  createCodec,
  createProfile,
} from '../../../src/index.js'
import { confirmWindowItems, dirt, packet, sessionFor, stone } from './helpers.js'

describe('semantic click plans', () => {
  it('builds a modern click without changing state until commit', () => {
    const session = sessionFor('1.20.4', { entries: { 36: stone(5) } })
    const plan = session.click({ slot: 36, button: 'left' })

    expect(plan.kind).toBe('click')
    expect(plan.prediction).toBe('exact')
    expect(plan.intents).toHaveLength(1)
    const intent = plan.intents[0]
    expect(intent?.name).toBe('window_click')
    expect(intent?.params).toMatchObject({
      windowId: 0,
      slot: 36,
      mouseButton: 0,
      mode: 0,
      stateId: 0,
      changedSlots: [{ location: 36, item: { present: false } }],
      cursorItem: { present: true, itemId: 1, itemCount: 5 },
    })
    expect(intent?.meta.actionId).toBe(plan.id)
    expect(plan.expected).toEqual({ slots: [{ slot: 36, item: null }], cursor: stone(5) })

    // Building and encoding are side-effect free.
    expect(session.state.slots[36]).toEqual(stone(5))
    expect(session.pending).toEqual([])

    const codec = createCodec(session.profile)
    const encoded = plan.encode(codec)
    expect(encoded).toHaveLength(1)
    const decoded = codec.decode(encoded[0]!.buffer, { direction: 'serverbound' })
    expect(decoded.name).toBe('window_click')
    expect(decoded.params).toMatchObject({
      slot: 36,
      mouseButton: 0,
      mode: 0,
      stateId: 0,
    })
    expect(session.pending).toEqual([])

    const pending = plan.commit()
    expect(pending.planId).toBe(plan.id)
    expect(pending.confirmation).toBe('immediate')
    expect(pending.status).toBe('settled')
    expect(session.state.slots[36]).toBeNull()
    expect(session.state.cursor).toEqual(stone(5))
    expect(session.pending).toEqual([])
    expect(plan.committed).toBe(true)
    expect(plan.commit().id).toBe(pending.id)

    // Vanilla may send no packet when the exact prediction already agrees.
    // A later full update is still accepted as authoritative, but there is no
    // synthetic pending action left to settle.
    const settled = session.apply(confirmWindowItems(session))
    expect(settled.settled).toEqual([])
    expect(session.pending).toEqual([])
  })

  it('rolls a committed legacy plan back to the pre-action state', () => {
    const session = sessionFor('1.8.8', { entries: { 36: stone(5) } })
    const plan = session.click({ slot: 36 })
    plan.commit()
    expect(session.state.cursor).toEqual(stone(5))

    const rolledBack = plan.rollback()
    expect(rolledBack?.status).toBe('aborted')
    expect(session.state.slots[36]).toEqual(stone(5))
    expect(session.state.cursor).toBeNull()
    expect(session.pending).toEqual([])
    expect(plan.committed).toBe(false)
    expect(plan.rollback()).toBeUndefined()
  })

  it('keeps later predictions when an earlier legacy action is rolled back', () => {
    const session = sessionFor('1.8.8', { entries: { 36: stone(5), 37: dirt(3) } })
    const first = session.click({ slot: 36 })
    first.commit()
    // The second click swaps the carried stone with the dirt in slot 37.
    const second = session.click({ slot: 37 })
    second.commit()
    expect(session.state.cursor).toEqual(dirt(3))
    expect(session.state.slots[36]).toBeNull()
    expect(session.state.slots[37]).toEqual(stone(5))

    first.rollback()
    expect(session.state.slots[36]).toEqual(stone(5))
    expect(session.state.slots[37]).toEqual(stone(5))
    expect(session.state.cursor).toEqual(dirt(3))
    expect(session.pending.map((action) => action.planId)).toEqual([second.id])
  })

  it('writes legacy action numbers and the clicked item on 1.8', () => {
    const session = sessionFor('1.8.8', { entries: { 36: stone(5) } })
    const plan = session.click({ slot: 36 })
    expect(plan.intents[0]?.params).toEqual({
      windowId: 0,
      slot: 36,
      mouseButton: 0,
      mode: 0,
      action: 1,
      item: { blockId: 1, itemCount: 5, itemDamage: 0 },
    })

    const pending = plan.commit()
    expect(pending.confirmation).toBe('transaction')
    expect(pending.legacyActionId).toBe(1)

    const next = session.shiftClick(37)
    expect(next.intents[0]?.params.action).toBe(2)

    const result = session.apply(
      packet('transaction', { windowId: 0, action: 1, accepted: true }),
    )
    expect(result.settled.map((action) => action.planId)).toEqual([plan.id])
    expect(session.pending).toEqual([])
    expect(session.serverState.cursor).toEqual(stone(5))
  })

  it('sends an empty item for 1.12 quick-move clicks but not on 1.8', () => {
    const modernLegacy = sessionFor('1.12.2', { entries: { 9: stone(4) } })
    expect(modernLegacy.shiftClick(9).intents[0]?.params.item).toEqual({ blockId: -1 })

    const old = sessionFor('1.8.8', { entries: { 9: stone(4) } })
    expect(old.shiftClick(9).intents[0]?.params.item).toMatchObject({
      blockId: 1,
      itemCount: 4,
    })
  })

  it('adds stateId only where the protocol has it', () => {
    const old = sessionFor('1.17', { entries: { 36: stone(2) } })
    expect(old.click({ slot: 36 }).intents[0]?.params).not.toHaveProperty('stateId')

    const modern = sessionFor('1.17.1', { entries: { 36: stone(2) }, stateId: 7 })
    expect(modern.click({ slot: 36 }).intents[0]?.params.stateId).toBe(7)
  })

  it('uses component slot encoding on 1.21.4', () => {
    const session = sessionFor('1.21.4', { entries: { 36: stone(2) } })
    const params = session.click({ slot: 36 }).intents[0]?.params
    expect(params?.changedSlots).toEqual([{ location: 36, item: { itemCount: 0 } }])
    expect(params?.cursorItem).toMatchObject({ itemId: 1, itemCount: 2, components: [] })
  })

  it('falls back to server predictions with empty modern diffs', () => {
    const session = sessionFor('1.20.4', {
      windowId: 1,
      type: 'minecraft:furnace',
      slotCount: 39,
      entries: { 36: stone(5) },
    })
    const plan = session.click({ slot: 36 })
    expect(plan.prediction).toBe('server')
    expect(plan.expected).toEqual({})
    expect(plan.intents[0]?.params.changedSlots).toEqual([])
    expect(plan.intents[0]?.params.cursorItem).toEqual({ present: false })
    expect(plan.warnings.some((warning) => warning.code === 'SERVER_PREDICTION')).toBe(true)

    const pending = plan.commit()
    expect(pending.confirmation).toBe('update')
    expect(session.state.slots[36]).toEqual(stone(5))
    expect(session.apply(confirmWindowItems(session)).settled).toHaveLength(1)
  })

  it('uses the documented 1.21.5 hashed safe mode and refuses to claim exact prediction', () => {
    const session = sessionFor('1.21.5', { entries: { 36: stone(2) } })
    const plan = session.click({ slot: 36 })
    // The semantic simulation is available on the plan, but without a
    // ComponentHasher the wire packet cannot carry it. The plan is therefore
    // server-authoritative, not exact.
    expect(plan.prediction).toBe('server')
    expect(plan.expected).toEqual({})
    expect(plan.intents[0]?.params.changedSlots).toEqual([])
    expect(plan.intents[0]?.params.cursorItem).toBeNull()
    expect(plan.warnings.map((warning) => warning.code)).toContain('HASHED_CLICK_SAFE_MODE')

    // Safe-mode packets are still valid and encodable.
    const codec = createCodec(session.profile)
    expect(() => plan.encode(codec)).not.toThrow()
    expect(plan.commit().confirmation).toBe('update')
  })

  it('settles a hashed-safe no-op without waiting for a packet', () => {
    const session = sessionFor('1.21.5', { entries: { 36: stone(2) } })
    const plan = session.dropCursor({ amount: 'stack' })
    expect(plan.prediction).toBe('server')
    expect(plan.expected).toEqual({})
    expect(plan.requiresConfirmation).toBe(false)
    expect(plan.commit().status).toBe('settled')
    expect(session.pending).toEqual([])
  })

  it('encodes hashed slots and stays exact when a component hasher is configured', () => {
    const session = sessionFor('1.21.5', {
      entries: { 36: stone(2) },
      hasher: { hash: () => 1234 },
    })
    const plan = session.click({ slot: 36 })
    expect(plan.prediction).toBe('exact')
    expect(plan.intents[0]?.params.changedSlots).toEqual([{ location: 36, item: null }])
    expect(plan.intents[0]?.params.cursorItem).toEqual({
      itemId: 1,
      itemCount: 2,
      components: [],
      removeComponents: [],
    })
    expect(plan.warnings.map((warning) => warning.code)).not.toContain(
      'HASHED_CLICK_SAFE_MODE',
    )
  })

  it('rejects actions while the window contents are missing', () => {
    const session = sessionFor('1.20.4', { windowId: 1, slotCount: 0 })
    expect(() => session.click({ slot: 0 })).toThrow(StateNotSyncedError)
  })
})

describe('specialized semantic actions', () => {
  it('maps swap, clone, drop, and double-click to vanilla modes', () => {
    const session = sessionFor('1.20.4', {
      gameMode: 'creative',
      entries: { 9: stone(4), 36: dirt(2) },
    })
    expect(session.swapWithHotbar(9, 0).intents[0]?.params).toMatchObject({
      mode: 2,
      mouseButton: 0,
      slot: 9,
    })
    expect(session.swapWithOffhand(9).intents[0]?.params).toMatchObject({
      mode: 2,
      mouseButton: 40,
    })
    expect(session.clone(9).intents[0]?.params).toMatchObject({ mode: 3, mouseButton: 2 })
    expect(session.drop({ slot: 9, amount: 'one' }).intents[0]?.params).toMatchObject({
      mode: 4,
      mouseButton: 0,
    })
    expect(session.drop({ slot: 9 }).intents[0]?.params).toMatchObject({
      mode: 4,
      mouseButton: 1,
    })
    expect(session.doubleClick(10).intents[0]?.params).toMatchObject({
      mode: 6,
      mouseButton: 0,
      slot: 10,
    })
  })

  it('drops the cursor with an outside click', () => {
    const session = sessionFor('1.20.4', { cursor: stone(6) })
    const stack = session.dropCursor()
    expect(stack.intents[0]?.params).toMatchObject({ slot: -999, mode: 0, mouseButton: 0 })
    expect(stack.expected.cursor).toBeNull()

    const one = session.dropCursor({ amount: 'one' })
    expect(one.intents[0]?.params.mouseButton).toBe(1)
    expect(one.expected.cursor).toEqual(stone(5))
  })

  it('requires creative mode for clone', () => {
    const session = sessionFor('1.20.4', { entries: { 9: stone(1) } })
    expect(() => session.clone(9)).toThrow(PacketValidationError)
  })

  it('falls back to server prediction for an offhand swap outside the window', () => {
    const session = sessionFor('1.20.4', {
      windowId: 1,
      type: 'minecraft:generic_9x3',
      slotCount: 63,
      entries: { 0: stone(1) },
    })
    const plan = session.swapWithOffhand(0)
    expect(plan.prediction).toBe('server')
    expect(plan.intents[0]?.params.mouseButton).toBe(40)
    expect(plan.intents[0]?.params.changedSlots).toEqual([])
  })
})

describe('drag plans', () => {
  it('emits the full start/add/end sequence with the final diff on the end packet', () => {
    const session = sessionFor('1.20.4', { cursor: stone(10) })
    const plan = session.drag({ slots: [9, 10, 11], mouse: 'left' })

    expect(plan.kind).toBe('drag')
    expect(plan.intents.map((intent) => intent.params.mouseButton)).toEqual([0, 1, 1, 1, 2])
    expect(plan.intents.map((intent) => intent.params.slot)).toEqual([-999, 9, 10, 11, -999])
    expect(plan.intents.map((intent) => intent.meta.dragPhase)).toEqual([
      'start',
      'add',
      'add',
      'add',
      'end',
    ])

    for (const intent of plan.intents.slice(0, -1)) {
      expect(intent.params.changedSlots).toEqual([])
      expect(intent.params.cursorItem).toMatchObject({ itemId: 1, itemCount: 10 })
      expect(intent.expected).toBeUndefined()
    }
    const end = plan.intents[4]
    expect(end?.params.changedSlots).toHaveLength(3)
    expect(end?.params.cursorItem).toMatchObject({ itemId: 1, itemCount: 1 })
    expect(end?.expected).toEqual(plan.expected)

    plan.commit()
    expect(session.state.slots[9]).toEqual(stone(3))
    expect(session.state.slots[10]).toEqual(stone(3))
    expect(session.state.slots[11]).toEqual(stone(3))
    expect(session.state.cursor).toEqual(stone(1))
    expect(session.pending).toEqual([])
  })

  it('assigns sequential legacy action numbers to drag steps', () => {
    const session = sessionFor('1.8.8', { cursor: stone(4) })
    const plan = session.drag({ slots: [9, 10], mouse: 'left' })
    expect(plan.intents.map((intent) => intent.params.action)).toEqual([1, 2, 3, 4])
    expect(plan.intents.map((intent) => intent.params.mouseButton)).toEqual([0, 1, 1, 2])
    expect(plan.commit().legacyActionId).toBe(4)
    expect(session.click({ slot: 9 }).intents[0]?.params.action).toBe(5)
  })

  it('supports the incremental drag handle', () => {
    const session = sessionFor('1.20.4', { cursor: stone(4) })
    const handle = session.beginDrag({ mouse: 'right' })
    handle.addSlot(9).addSlot(10)
    expect(handle.slots).toEqual([9, 10])
    expect(() => handle.addSlot(9)).toThrow(PacketValidationError)

    const plan = handle.end()
    expect(plan.intents.map((intent) => intent.params.mouseButton)).toEqual([4, 5, 5, 6])
    expect(handle.active).toBe(false)
    expect(() => handle.end()).toThrow(PacketValidationError)

    const cancelled = session.beginDrag()
    cancelled.addSlot(9)
    cancelled.cancel()
    expect(() => cancelled.end()).toThrow(PacketValidationError)
  })

  it('rejects malformed drags before any packet is produced', () => {
    const session = sessionFor('1.20.4', { cursor: stone(1) })
    expect(() => session.drag({ slots: [], mouse: 'left' })).toThrow(PacketValidationError)
    expect(() => session.drag({ slots: [9, 9], mouse: 'left' })).toThrow(PacketValidationError)
    expect(() => session.drag({ slots: [9, 10], mouse: 'left' })).toThrow(PacketValidationError)
    expect(() => session.drag({ slots: [9], mouse: 'middle' })).toThrow(PacketValidationError)
  })
})

describe('close plans', () => {
  it('closes the window locally on commit without a confirmation', () => {
    const session = sessionFor('1.20.4', {
      windowId: 1,
      type: 'minecraft:generic_9x3',
      slotCount: 63,
      entries: { 27: stone(7), 54: dirt(2) },
    })
    const plan = session.close()
    expect(plan.intents).toHaveLength(1)
    expect(plan.intents[0]).toMatchObject({
      name: 'close_window',
      params: { windowId: 1 },
    })
    expect(plan.requiresConfirmation).toBe(false)

    const pending = plan.commit()
    expect(pending.status).toBe('settled')
    expect(session.windowId).toBe(0)
    expect(session.state.type).toBe('minecraft:inventory')
    expect(session.state.slots[9]).toEqual(stone(7))
    expect(session.state.slots[36]).toEqual(dirt(2))
    expect(session.pending).toEqual([])

    // A later server close_window for the old container is harmless.
    expect(() => session.apply(packet('close_window', { windowId: 1 }))).not.toThrow()
  })

  it('optionally sends the legacy outside click before close_window', () => {
    const session = sessionFor('1.8.8', {
      windowId: 1,
      type: 'minecraft:generic_9x3',
      slotCount: 63,
      closeAction: 'outside_click_then_packet',
    })
    const plan = session.close()
    expect(plan.intents.map((intent) => intent.name)).toEqual(['window_click', 'close_window'])
    expect(plan.intents[0]?.params).toMatchObject({ slot: -999, mode: 0, mouseButton: 0 })
  })
})

describe('raw plans', () => {
  it('sends raw packets without prediction by default', () => {
    const session = sessionFor('1.20.4', { entries: { 36: stone(2) } })
    const plan = session.sendRaw({
      name: 'window_click',
      params: {
        windowId: 0,
        slot: 36,
        mouseButton: 0,
        mode: 0,
        stateId: 0,
        changedSlots: [],
        cursorItem: { present: false },
      },
    })
    expect(plan.kind).toBe('raw')
    expect(plan.requiresConfirmation).toBe(false)
    plan.commit()
    expect(session.state.slots[36]).toEqual(stone(2))
    expect(session.pending).toEqual([])
  })

  it('can predict a raw window_click', () => {
    const session = sessionFor('1.20.4', { entries: { 36: stone(2) } })
    const plan = session.sendRaw({
      name: 'window_click',
      predict: true,
      params: {
        windowId: 0,
        slot: 36,
        mouseButton: 0,
        mode: 0,
        stateId: 0,
        changedSlots: [],
        cursorItem: { present: false },
      },
    })
    expect(plan.prediction).toBe('exact')
    expect(plan.expected.cursor).toEqual(stone(2))
    plan.commit()
    expect(session.state.cursor).toEqual(stone(2))
    expect(session.pending).toHaveLength(1)
  })

  it('accepts an explicit expected patch', () => {
    const session = sessionFor('1.20.4', { entries: { 36: stone(2) } })
    const plan = session.sendRaw({
      name: 'window_click',
      predict: { cursor: stone(2), slots: [{ slot: 36, item: null }] },
      params: {
        windowId: 0,
        slot: 36,
        mouseButton: 0,
        mode: 0,
        stateId: 0,
        changedSlots: [],
        cursorItem: { present: false },
      },
    })
    plan.commit()
    expect(session.state.cursor).toEqual(stone(2))
    expect(session.state.slots[36]).toBeNull()
  })

  it('validates raw packets before they can be sent', () => {
    const session = sessionFor('1.20.4')
    expect(() =>
      session.sendRaw({ name: 'not_a_packet', params: {} }),
    ).toThrow(PacketNotFoundError)
    expect(() =>
      session.sendRaw({
        name: 'window_click',
        params: { windowId: 0, slot: 99, mouseButton: 0, mode: 0, stateId: 0 },
      }),
    ).toThrow(PacketValidationError)
  })
})

describe('plan mutation rules', () => {
  it('applies rules to the intents of a new draft plan', () => {
    const session = sessionFor('1.20.4', { entries: { 36: stone(2) } })
    const plan = session.click({ slot: 36 })
    const mutated = plan.mutations({ id: 'duplicate', effects: [{ op: 'duplicate', count: 2 }] })

    expect(mutated).not.toBe(plan)
    expect(mutated.mutationRules).toHaveLength(1)
    expect(plan.mutationRules).toEqual([])
    expect(plan.intents).toHaveLength(1)
    expect(mutated.intents).toHaveLength(2)
    expect(mutated.encode(createCodec(createProfile('1.20.4')))).toHaveLength(2)

    mutated.commit()
    expect(session.state.cursor).toEqual(stone(2))
    expect(session.pending).toEqual([])
  })

  it('turns a fully dropped plan into a no-op', () => {
    const session = sessionFor('1.20.4', { entries: { 36: stone(2) } })
    const plan = session.click({ slot: 36 }).mutations({ id: 'drop', effects: [{ op: 'drop' }] })
    expect(plan.intents).toEqual([])
    expect(plan.expected).toEqual({})
    expect(plan.requiresConfirmation).toBe(false)
    plan.commit()
    expect(session.state.slots[36]).toEqual(stone(2))
    expect(session.pending).toEqual([])
  })

  it('rejects mutations that would produce invalid packets', () => {
    const session = sessionFor('1.20.4', { entries: { 36: stone(2) } })
    const plan = session.click({ slot: 36 })
    expect(() =>
      plan.mutations({ id: 'bad', effects: [{ op: 'set', path: 'slot', value: 999 }] }),
    ).toThrow(PacketValidationError)
  })
})
