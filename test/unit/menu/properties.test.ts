import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import { predictClick, predictDrag } from '../../../src/index.js'
import type { ItemStack, WindowSnapshot } from '../../../src/index.js'
import { snapshot, totalItems } from './helpers.js'

const GENERIC_3X3 = {
  type: 'minecraft:generic_9x3',
  slotCount: 63,
} as const

function stateFromCounts(
  counts: readonly number[],
  cursor = 0,
  type: string = GENERIC_3X3.type,
): WindowSnapshot {
  const entries: Record<number, ItemStack> = {}
  counts.forEach((count, slot) => {
    if (count > 0) entries[slot] = { itemId: 1, count, name: 'stone' }
  })
  return snapshot({
    type,
    slotCount: counts.length,
    entries,
    cursor: cursor > 0 ? { itemId: 1, count: cursor, name: 'stone' } : null,
  })
}

describe('menu prediction invariants', () => {
  it('conserves items across random pickups', () => {
    fc.assert(
      fc.property(
        fc.array(fc.integer({ min: 0, max: 64 }), { minLength: 63, maxLength: 63 }),
        fc.integer({ min: 0, max: 64 }),
        fc.integer({ min: 0, max: 62 }),
        fc.integer({ min: 0, max: 1 }),
        (counts, cursor, slot, button) => {
          const before = stateFromCounts(counts, cursor)
          const result = predictClick(undefined, before, {
            mode: 'pickup',
            slot,
            button,
          })
          expect(result.prediction).toBe('exact')
          expect(totalItems(result.after)).toBe(totalItems(before))
          expect(result.cursorItem).toEqual(result.after.cursor)
        },
      ),
    )
  })

  it('conserves items across random quick moves', () => {
    fc.assert(
      fc.property(
        fc.array(fc.integer({ min: 0, max: 64 }), { minLength: 63, maxLength: 63 }),
        fc.integer({ min: 0, max: 62 }),
        (counts, slot) => {
          const before = stateFromCounts(counts)
          const result = predictClick(undefined, before, {
            mode: 'quickMove',
            slot,
          })
          expect(result.prediction).toBe('exact')
          expect(totalItems(result.after)).toBe(totalItems(before))
        },
      ),
    )
  })

  it('conserves items across random left drags', () => {
    fc.assert(
      fc.property(
        fc.uniqueArray(fc.integer({ min: 0, max: 26 }), {
          minLength: 1,
          maxLength: 9,
        }),
        fc.integer({ min: 0, max: 64 }),
        fc.array(fc.integer({ min: 0, max: 64 }), { minLength: 63, maxLength: 63 }),
        (painted, extra, counts) => {
          const cursor = Math.min(64, painted.length + extra)
          const before = stateFromCounts(counts, cursor)
          const result = predictDrag(undefined, before, {
            slots: painted,
            mouse: 'left',
          })
          expect(result.prediction).toBe('exact')
          expect(totalItems(result.after)).toBe(totalItems(before))
          expect(result.cursorItem).toEqual(result.after.cursor)
        },
      ),
    )
  })

  it('conserves items across random pickup-all actions', () => {
    fc.assert(
      fc.property(
        fc.array(fc.integer({ min: 0, max: 64 }), { minLength: 62, maxLength: 62 }),
        fc.integer({ min: 1, max: 64 }),
        fc.integer({ min: 0, max: 1 }),
        (counts, cursor, button) => {
          const before = stateFromCounts([...counts, 0], cursor)
          const result = predictClick(undefined, before, {
            mode: 'pickupAll',
            slot: 62,
            button,
          })
          expect(result.prediction).toBe('exact')
          expect(totalItems(result.after)).toBe(totalItems(before))
        },
      ),
    )
  })

  it('emits sorted, unique changed slots that match the after-state', () => {
    fc.assert(
      fc.property(
        fc.array(fc.integer({ min: 0, max: 64 }), { minLength: 46, maxLength: 46 }),
        fc.integer({ min: 0, max: 64 }),
        fc.integer({ min: 0, max: 45 }),
        fc.integer({ min: 0, max: 1 }),
        (counts, cursor, slot, button) => {
          const before = stateFromCounts(counts, cursor, 'minecraft:inventory')
          const result = predictClick(undefined, before, {
            mode: 'pickup',
            slot,
            button,
          })
          const changed = result.changedSlots.map((entry) => entry.slot)
          expect(changed).toEqual([...new Set(changed)].sort((a, b) => a - b))
          if (result.prediction === 'exact') {
            for (const entry of result.changedSlots) {
              expect(entry.item).toEqual(result.after.slots[entry.slot] ?? null)
            }
          }
        },
      ),
    )
  })
})
