import { describe, expect, it } from 'vitest'

import {
  PacketValidationError,
  PredictionUnavailableError,
  buildGenericMenu,
  buildPlayerMenu,
  predictClick,
  predictDrag,
} from '../../../src/index.js'
import type { MenuDefinition, SlotDefinition } from '../../../src/index.js'
import { dirt, helmet, snapshot, stone, sword } from './helpers.js'

function overrideSlot(
  menu: MenuDefinition,
  index: number,
  override: Partial<SlotDefinition>,
): MenuDefinition {
  return {
    ...menu,
    slots: menu.slots.map((slot) =>
      slot.index === index ? { ...slot, ...override } : slot,
    ),
  }
}

describe('pickup prediction', () => {
  it('picks up a whole stack with the left button', () => {
    const before = snapshot({ entries: { 36: stone(5) } })
    const result = predictClick(undefined, before, { mode: 'pickup', slot: 36, button: 0 })
    expect(result.prediction).toBe('exact')
    expect(result.after.slots[36]).toBeNull()
    expect(result.after.cursor).toEqual(stone(5))
    expect(result.cursorItem).toEqual(stone(5))
    expect(result.changedSlots).toEqual([{ slot: 36, item: null }])
  })

  it('picks up the larger half with the right button', () => {
    const before = snapshot({ entries: { 36: stone(5) } })
    const result = predictClick(undefined, before, { mode: 'pickup', slot: 36, button: 1 })
    expect(result.after.slots[36]).toEqual(stone(2))
    expect(result.after.cursor).toEqual(stone(3))
    expect(result.changedSlots).toEqual([{ slot: 36, item: stone(2) }])
  })

  it('places one item or the whole cursor into an empty slot', () => {
    const left = predictClick(
      undefined,
      snapshot({ cursor: stone(5) }),
      { mode: 'pickup', slot: 36, button: 0 },
    )
    expect(left.after.slots[36]).toEqual(stone(5))
    expect(left.after.cursor).toBeNull()

    const right = predictClick(
      undefined,
      snapshot({ cursor: stone(5) }),
      { mode: 'pickup', slot: 36, button: 1 },
    )
    expect(right.after.slots[36]).toEqual(stone(1))
    expect(right.after.cursor).toEqual(stone(4))
  })

  it('fills a matching stack up to its limit', () => {
    const result = predictClick(
      undefined,
      snapshot({ entries: { 36: stone(60) }, cursor: stone(10) }),
      { mode: 'pickup', slot: 36, button: 0 },
    )
    expect(result.after.slots[36]).toEqual(stone(64))
    expect(result.after.cursor).toEqual(stone(6))
    expect(result.changedSlots).toEqual([{ slot: 36, item: stone(64) }])
  })

  it('swaps different item types when the cursor fits', () => {
    const result = predictClick(
      undefined,
      snapshot({ entries: { 36: stone(3) }, cursor: dirt(5) }),
      { mode: 'pickup', slot: 36, button: 0 },
    )
    expect(result.after.slots[36]).toEqual(dirt(5))
    expect(result.after.cursor).toEqual(stone(3))
  })

  it('does nothing when a different cursor stack cannot fit the slot', () => {
    const before = snapshot({ entries: { 36: stone(3) }, cursor: dirt(65) })
    const result = predictClick(undefined, before, {
      mode: 'pickup',
      slot: 36,
      button: 0,
    })
    expect(result.prediction).toBe('exact')
    expect(result.changedSlots).toEqual([])
    expect(result.after.cursor).toEqual(dirt(65))
  })

  it('respects armor placement rules and max stack one', () => {
    const rejected = predictClick(
      undefined,
      snapshot({ entries: { 5: helmet(1) }, cursor: dirt(2) }),
      { mode: 'pickup', slot: 5, button: 0 },
    )
    expect(rejected.changedSlots).toEqual([])

    const placed = predictClick(
      undefined,
      snapshot({ cursor: helmet(1) }),
      { mode: 'pickup', slot: 5, button: 0 },
    )
    expect(placed.after.slots[5]).toEqual(helmet(1))
    expect(placed.after.cursor).toBeNull()
  })

  it('moves a matching slot into the cursor when placement is refused', () => {
    const menu = overrideSlot(buildGenericMenu(3), 0, {
      kind: 'normal',
      mayPlace: () => false,
    })
    const result = predictClick(
      menu,
      snapshot({ type: 'minecraft:generic_9x3', slotCount: 63, cursor: stone(60), entries: { 0: stone(4) } }),
      { mode: 'pickup', slot: 0, button: 0 },
    )
    expect(result.prediction).toBe('exact')
    expect(result.after.slots[0]).toBeNull()
    expect(result.after.cursor).toEqual(stone(64))
  })

  it('only pulls a refused slot when the whole stack fits the cursor', () => {
    const menu = overrideSlot(buildGenericMenu(3), 0, {
      kind: 'normal',
      mayPlace: () => false,
    })
    const before = snapshot({
      type: 'minecraft:generic_9x3',
      slotCount: 63,
      cursor: stone(60),
      entries: { 0: stone(10) },
    })
    const result = predictClick(menu, before, { mode: 'pickup', slot: 0, button: 0 })
    expect(result.changedSlots).toEqual([])
    expect(result.after.cursor).toEqual(stone(60))
  })

  it('drops the cursor outside the window', () => {
    const whole = predictClick(
      undefined,
      snapshot({ cursor: stone(5) }),
      { mode: 'pickup', slot: -999, button: 0 },
    )
    expect(whole.after.cursor).toBeNull()
    expect(whole.changedSlots).toEqual([])

    const one = predictClick(
      undefined,
      snapshot({ cursor: stone(5) }),
      { mode: 'pickup', slot: -999, button: 1 },
    )
    expect(one.after.cursor).toEqual(stone(4))
  })
})

describe('quick move prediction', () => {
  it('moves player main items into the hotbar, filling matching stacks first', () => {
    const before = snapshot({
      entries: { 9: stone(10), 36: stone(60) },
    })
    const result = predictClick(undefined, before, { mode: 'quickMove', slot: 9 })
    expect(result.prediction).toBe('exact')
    expect(result.after.slots[9]).toBeNull()
    expect(result.after.slots[36]).toEqual(stone(64))
    expect(result.after.slots[37]).toEqual(stone(6))
    expect(result.changedSlots.map((entry) => entry.slot)).toEqual([9, 36, 37])
  })

  it('moves hotbar items back into the main inventory', () => {
    const before = snapshot({ entries: { 36: stone(10), 9: stone(60) } })
    const result = predictClick(undefined, before, { mode: 'quickMove', slot: 36 })
    expect(result.after.slots[36]).toBeNull()
    expect(result.after.slots[9]).toEqual(stone(64))
    expect(result.after.slots[10]).toEqual(stone(6))
  })

  it('moves armor into the player inventory exactly', () => {
    const result = predictClick(
      undefined,
      snapshot({ entries: { 5: helmet(1) } }),
      { mode: 'quickMove', slot: 5 },
    )
    expect(result.prediction).toBe('exact')
    expect(result.after.slots[5]).toBeNull()
    expect(result.after.slots[9]).toEqual(helmet(1))
  })

  it('moves the offhand item into the player inventory exactly', () => {
    const result = predictClick(
      undefined,
      snapshot({ entries: { 45: sword(1) } }),
      { mode: 'quickMove', slot: 45 },
    )
    expect(result.prediction).toBe('exact')
    expect(result.after.slots[45]).toBeNull()
    expect(result.after.slots[9]).toEqual(sword(1))
  })

  it('falls back to server prediction when a computed result changes', () => {
    const before = snapshot({ entries: { 0: stone(4) } })
    const result = predictClick(undefined, before, { mode: 'quickMove', slot: 0 })
    expect(result.prediction).toBe('server')
    expect(result.changedSlots).toEqual([])
    expect(result.cursorItem).toBeNull()
    expect(result.warnings).toContain('SERVER_PREDICTION:computed-slots')

    expect(() =>
      predictClick(undefined, before, { mode: 'quickMove', slot: 0 }, { prediction: 'exact' }),
    ).toThrow(PredictionUnavailableError)
  })

  it('routes generic container top slots into the player inventory in reverse', () => {
    const before = snapshot({
      type: 'minecraft:generic_9x3',
      slotCount: 63,
      entries: { 0: stone(7) },
    })
    const result = predictClick(undefined, before, { mode: 'quickMove', slot: 0 })
    expect(result.prediction).toBe('exact')
    expect(result.after.slots[0]).toBeNull()
    expect(result.after.slots[62]).toEqual(stone(7))
  })

  it('routes player items into generic container top slots', () => {
    const before = snapshot({
      type: 'minecraft:generic_9x3',
      slotCount: 63,
      entries: { 27: stone(7) },
    })
    const result = predictClick(undefined, before, { mode: 'quickMove', slot: 27 })
    expect(result.prediction).toBe('exact')
    expect(result.after.slots[27]).toBeNull()
    expect(result.after.slots[0]).toEqual(stone(7))
  })

  it('fills matching stacks before using an empty target slot', () => {
    const before = snapshot({
      type: 'minecraft:generic_9x3',
      slotCount: 63,
      entries: { 27: stone(10), 5: stone(60) },
    })
    const result = predictClick(undefined, before, { mode: 'quickMove', slot: 27 })
    expect(result.after.slots[5]).toEqual(stone(64))
    expect(result.after.slots[0]).toEqual(stone(6))
    expect(result.after.slots[27]).toBeNull()
  })

  it('stops after the first empty slot, matching vanilla moveItemStackTo', () => {
    const menu = overrideSlot(buildGenericMenu(3), 0, { maxStack: 1 })
    const before = snapshot({
      type: 'minecraft:generic_9x3',
      slotCount: 63,
      entries: { 27: stone(3) },
    })
    const result = predictClick(menu, before, { mode: 'quickMove', slot: 27 })
    expect(result.prediction).toBe('exact')
    expect(result.after.slots[0]).toEqual(stone(1))
    expect(result.after.slots[1]).toBeNull()
    expect(result.after.slots[27]).toEqual(stone(2))
  })
})

describe('swap prediction', () => {
  it('moves a stack into an empty hotbar slot', () => {
    const result = predictClick(
      undefined,
      snapshot({ entries: { 9: stone(10) } }),
      { mode: 'swap', slot: 9, button: 0 },
    )
    expect(result.prediction).toBe('exact')
    expect(result.after.slots[9]).toBeNull()
    expect(result.after.slots[36]).toEqual(stone(10))
    expect(result.changedSlots.map((entry) => entry.slot)).toEqual([9, 36])
  })

  it('swaps two non-empty slots and supports the offhand button', () => {
    const hotbar = predictClick(
      undefined,
      snapshot({ entries: { 9: stone(10), 36: dirt(4) } }),
      { mode: 'swap', slot: 9, button: 0 },
    )
    expect(hotbar.after.slots[9]).toEqual(dirt(4))
    expect(hotbar.after.slots[36]).toEqual(stone(10))

    const offhand = predictClick(
      undefined,
      snapshot({ entries: { 9: stone(10), 45: dirt(4) } }),
      { mode: 'swap', slot: 9, button: 40 },
    )
    expect(offhand.after.slots[9]).toEqual(dirt(4))
    expect(offhand.after.slots[45]).toEqual(stone(10))
  })

  it('moves a hotbar item to an empty inventory slot when the target refuses it', () => {
    const menu = overrideSlot(buildGenericMenu(3), 0, {
      kind: 'normal',
      mayPlace: () => false,
    })
    const before = snapshot({
      type: 'minecraft:generic_9x3',
      slotCount: 63,
      entries: { 0: stone(5), 54: dirt(2) },
    })
    const result = predictClick(menu, before, { mode: 'swap', slot: 0, button: 0 })
    expect(result.prediction).toBe('exact')
    expect(result.after.slots[0]).toBeNull()
    expect(result.after.slots[54]).toEqual(stone(5))
    expect(result.after.slots[55]).toEqual(dirt(2))
    expect(result.changedSlots.map((entry) => entry.slot)).toEqual([0, 54, 55])
  })

  it('does not displace when the player inventory has no empty slot', () => {
    const menu = overrideSlot(buildGenericMenu(3), 0, {
      kind: 'normal',
      mayPlace: () => false,
    })
    const entries: Record<number, ReturnType<typeof dirt>> = { 0: stone(5), 54: dirt(2) }
    for (let slot = 27; slot < 54; slot += 1) entries[slot] = dirt(1)
    for (let slot = 55; slot < 63; slot += 1) entries[slot] = dirt(1)
    const before = snapshot({
      type: 'minecraft:generic_9x3',
      slotCount: 63,
      entries,
    })
    const result = predictClick(menu, before, { mode: 'swap', slot: 0, button: 0 })
    expect(result.changedSlots).toEqual([])
  })

  it('falls back when the hotbar/offhand slot is not part of the window', () => {
    const before = snapshot({
      type: 'minecraft:generic_9x3',
      slotCount: 63,
      entries: { 0: stone(5) },
    })
    const result = predictClick(undefined, before, {
      mode: 'swap',
      slot: 0,
      button: 40,
    })
    expect(result.prediction).toBe('server')
    expect(result.warnings.join(' ')).toMatch(/offhand_not_in_window/i)

    expect(() =>
      predictClick(
        undefined,
        before,
        { mode: 'swap', slot: 0, button: 40 },
        { prediction: 'exact' },
      ),
    ).toThrow(PredictionUnavailableError)
  })

  it('rejects invalid buttons', () => {
    const before = snapshot({ entries: { 9: stone(1) } })
    expect(() =>
      predictClick(undefined, before, { mode: 'swap', slot: 9, button: 9 }),
    ).toThrow(PacketValidationError)
  })
})

describe('clone and throw prediction', () => {
  it('clones a full stack in creative mode without changing the slot', () => {
    const result = predictClick(
      undefined,
      snapshot({ gameMode: 'creative', entries: { 36: stone(5) } }),
      { mode: 'clone', slot: 36, button: 2 },
    )
    expect(result.prediction).toBe('exact')
    expect(result.after.slots[36]).toEqual(stone(5))
    expect(result.cursorItem).toEqual(stone(64))
    expect(result.changedSlots).toEqual([])
  })

  it('rejects clone outside creative mode', () => {
    expect(() =>
      predictClick(
        undefined,
        snapshot({ entries: { 36: stone(5) } }),
        { mode: 'clone', slot: 36, button: 2 },
      ),
    ).toThrow(PacketValidationError)
  })

  it('drops one item or the whole stack', () => {
    const one = predictClick(
      undefined,
      snapshot({ entries: { 36: stone(5) } }),
      { mode: 'throw', slot: 36, button: 0 },
    )
    expect(one.after.slots[36]).toEqual(stone(4))

    const all = predictClick(
      undefined,
      snapshot({ entries: { 36: stone(5) } }),
      { mode: 'throw', slot: 36, button: 1 },
    )
    expect(all.after.slots[36]).toBeNull()
  })

  it('ignores throws with a non-empty cursor', () => {
    const result = predictClick(
      undefined,
      snapshot({ entries: { 36: stone(5) }, cursor: dirt(2) }),
      { mode: 'throw', slot: 36, button: 0 },
    )
    expect(result.changedSlots).toEqual([])
  })
})

describe('pickup-all prediction', () => {
  it('collects partial stacks first, then full stacks', () => {
    const before = snapshot({
      entries: { 9: stone(32), 10: stone(32), 11: stone(64), 12: dirt(3) },
      cursor: stone(10),
    })
    const result = predictClick(undefined, before, {
      mode: 'pickupAll',
      slot: 13,
      button: 0,
    })
    expect(result.prediction).toBe('exact')
    expect(result.cursorItem).toEqual(stone(64))
    expect(result.after.slots[9]).toBeNull()
    expect(result.after.slots[10]).toEqual(stone(10))
    expect(result.after.slots[11]).toEqual(stone(64))
    expect(result.changedSlots.map((entry) => entry.slot)).toEqual([9, 10])
  })

  it('collects from full stacks only on the second pass', () => {
    const result = predictClick(
      undefined,
      snapshot({ entries: { 11: stone(64) }, cursor: stone(10) }),
      { mode: 'pickupAll', slot: 12, button: 0 },
    )
    expect(result.cursorItem).toEqual(stone(64))
    expect(result.after.slots[11]).toEqual(stone(10))
  })

  it('walks slots backwards for the right button', () => {
    const result = predictClick(
      undefined,
      snapshot({ entries: { 20: stone(30), 21: stone(30) }, cursor: stone(10) }),
      { mode: 'pickupAll', slot: 22, button: 1 },
    )
    expect(result.cursorItem).toEqual(stone(64))
    expect(result.after.slots[21]).toBeNull()
    expect(result.after.slots[20]).toEqual(stone(6))
  })

  it('does nothing when the clicked slot holds a pickup-able item', () => {
    const result = predictClick(
      undefined,
      snapshot({ entries: { 9: stone(64), 10: stone(20) }, cursor: stone(10) }),
      { mode: 'pickupAll', slot: 10, button: 0 },
    )
    expect(result.changedSlots).toEqual([])
    expect(result.cursorItem).toEqual(stone(10))
  })

  it('does nothing with an empty cursor or a full cursor', () => {
    expect(
      predictClick(undefined, snapshot(), { mode: 'pickupAll', slot: 9 }).changedSlots,
    ).toEqual([])
    expect(
      predictClick(
        undefined,
        snapshot({ entries: { 9: stone(5) }, cursor: stone(64) }),
        { mode: 'pickupAll', slot: 10 },
      ).changedSlots,
    ).toEqual([])
  })
})

describe('drag prediction', () => {
  it('distributes the cursor evenly for a left drag', () => {
    const result = predictDrag(
      undefined,
      snapshot({ cursor: stone(10) }),
      { slots: [9, 10, 11], mouse: 'left' },
    )
    expect(result.prediction).toBe('exact')
    expect(result.after.slots[9]).toEqual(stone(3))
    expect(result.after.slots[10]).toEqual(stone(3))
    expect(result.after.slots[11]).toEqual(stone(3))
    expect(result.cursorItem).toEqual(stone(1))
    expect(result.drag?.mouse).toBe('left')
    expect(result.drag?.steps.map((step) => step.button)).toEqual([0, 1, 1, 1, 2])
  })

  it('places one item per slot for a right drag', () => {
    const result = predictDrag(
      undefined,
      snapshot({ cursor: stone(10) }),
      { slots: [9, 10], mouse: 'right' },
    )
    expect(result.after.slots[9]).toEqual(stone(1))
    expect(result.after.slots[10]).toEqual(stone(1))
    expect(result.cursorItem).toEqual(stone(8))
    expect(result.drag?.steps.map((step) => step.button)).toEqual([4, 5, 5, 6])
  })

  it('treats a single painted slot like a pickup click', () => {
    const left = predictDrag(
      undefined,
      snapshot({ cursor: stone(10) }),
      { slots: [9], mouse: 'left' },
    )
    expect(left.after.slots[9]).toEqual(stone(10))
    expect(left.cursorItem).toBeNull()

    const right = predictDrag(
      undefined,
      snapshot({ cursor: stone(10) }),
      { slots: [9], mouse: 'right' },
    )
    expect(right.after.slots[9]).toEqual(stone(1))
    expect(right.cursorItem).toEqual(stone(9))
  })

  it('places full stacks per painted slot for a creative middle drag', () => {
    const result = predictDrag(
      undefined,
      snapshot({ gameMode: 'creative', cursor: stone(5) }),
      { slots: [9, 10], mouse: 'middle' },
    )
    expect(result.after.slots[9]).toEqual(stone(64))
    expect(result.after.slots[10]).toEqual(stone(64))
    expect(result.cursorItem).toBeNull()
  })

  it('rejects middle drags in survival', () => {
    expect(() =>
      predictDrag(
        undefined,
        snapshot({ cursor: stone(5) }),
        { slots: [9], mouse: 'middle' },
      ),
    ).toThrow(PacketValidationError)
  })

  it('rejects duplicate slots, different items, and refusing slots', () => {
    expect(() =>
      predictDrag(undefined, snapshot({ cursor: stone(10) }), {
        slots: [9, 9],
        mouse: 'left',
      }),
    ).toThrow(PacketValidationError)

    expect(() =>
      predictDrag(undefined, snapshot({ cursor: stone(10), entries: { 9: dirt(1) } }), {
        slots: [9],
        mouse: 'left',
      }),
    ).toThrow(PacketValidationError)

    expect(() =>
      predictDrag(undefined, snapshot({ cursor: stone(10) }), {
        slots: [0],
        mouse: 'left',
      }),
    ).toThrow(PacketValidationError)
  })

  it('rejects a drag with fewer cursor items than painted slots', () => {
    expect(() =>
      predictDrag(undefined, snapshot({ cursor: stone(1) }), {
        slots: [9, 10],
        mouse: 'left',
      }),
    ).toThrow(PacketValidationError)
  })

  it('rejects drag buttons that do not match the mouse', () => {
    expect(() =>
      predictDrag(undefined, snapshot({ cursor: stone(1) }), {
        slots: [9],
        mouse: 'left',
        button: 4,
      }),
    ).toThrow(PacketValidationError)
  })

  it('keeps drag steps in server-authoritative predictions', () => {
    const before = snapshot({
      type: 'minecraft:furnace',
      slotCount: 39,
      cursor: stone(4),
    })
    const result = predictDrag(undefined, before, {
      slots: [30, 31],
      mouse: 'left',
    })
    expect(result.prediction).toBe('server')
    expect(result.drag?.steps.map((step) => step.button)).toEqual([0, 1, 1, 2])
    expect(result.changedSlots).toEqual([])
  })
})

describe('prediction modes and menu fallbacks', () => {
  it('returns an empty server prediction on request', () => {
    const before = snapshot({ entries: { 36: stone(5) } })
    const result = predictClick(
      undefined,
      before,
      { mode: 'pickup', slot: 36, button: 0 },
      { prediction: 'server' },
    )
    expect(result.prediction).toBe('server')
    expect(result.after).toEqual(before)
    expect(result.changedSlots).toEqual([])
    expect(result.cursorItem).toBeNull()
  })

  it('treats special menus as server-authoritative', () => {
    const before = snapshot({
      type: 'minecraft:furnace',
      slotCount: 39,
      entries: { 36: stone(5) },
    })
    const result = predictClick(undefined, before, { mode: 'pickup', slot: 36, button: 0 })
    expect(result.prediction).toBe('server')
    expect(result.warnings).toContain('SERVER_PREDICTION:menu')

    expect(() =>
      predictClick(
        undefined,
        before,
        { mode: 'pickup', slot: 36, button: 0 },
        { prediction: 'exact' },
      ),
    ).toThrow(PredictionUnavailableError)
  })

  it('predicts player-area clicks in unknown menus but not computed top slots', () => {
    const before = snapshot({
      type: 'modded:crate',
      slotCount: 40,
      entries: { 4: stone(5) },
      cursor: dirt(2),
    })
    const playerSlot = predictClick(undefined, before, {
      mode: 'pickup',
      slot: 4,
      button: 0,
    })
    expect(playerSlot.prediction).toBe('exact')
    expect(playerSlot.after.slots[4]).toEqual(dirt(2))

    const topSlot = predictClick(undefined, before, {
      mode: 'pickup',
      slot: 0,
      button: 0,
    })
    expect(topSlot.prediction).toBe('server')
    expect(topSlot.warnings.join(' ')).toMatch(/UNKNOWN_MENU_LAYOUT|SERVER_PREDICTION/)
  })

  it('uses the resolved player menu on 1.8 snapshots', () => {
    const result = predictClick(
      undefined,
      snapshot({ slotCount: 45, entries: { 36: stone(5) } }),
      { mode: 'pickup', slot: 36, button: 0 },
    )
    expect(result.prediction).toBe('exact')
  })

  it('accepts menu names as the first argument', () => {
    const result = predictClick(
      'minecraft:inventory',
      snapshot({ entries: { 36: stone(5) } }),
      { mode: 'pickup', slot: 36, button: 0 },
    )
    expect(result.prediction).toBe('exact')
  })

  it('validates that the supplied menu matches the snapshot', () => {
    expect(() =>
      predictClick(
        buildPlayerMenu(),
        snapshot({ type: 'minecraft:generic_9x3', slotCount: 63 }),
        { mode: 'pickup', slot: 0, button: 0 },
      ),
    ).toThrow(PacketValidationError)
  })

  it('rejects malformed clicks before sending anything', () => {
    const before = snapshot()
    expect(() =>
      predictClick(undefined, before, { mode: 'pickup', slot: 99, button: 0 }),
    ).toThrow(PacketValidationError)
    expect(() =>
      predictClick(undefined, before, { mode: 'drag', slots: [] }),
    ).toThrow(PacketValidationError)
    expect(() =>
      predictClick(undefined, before, { mode: 'pickup', slot: 9, button: 3 }),
    ).toThrow(PacketValidationError)
  })
})
