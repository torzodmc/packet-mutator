import { describe, expect, it } from 'vitest'

import {
  PacketValidationError,
  adoptActual,
  applyPatch,
  comparePatchOverlap,
  diffSnapshots,
  fullContentPatch,
  normalizePatch,
  normalizeSnapshot,
  patchIsEmpty,
} from '../../../src/index.js'
import type { ItemStack, StatePatch, WindowSnapshot } from '../../../src/index.js'

const stone = (count = 1): ItemStack => ({ itemId: 1, count })
const dirt = (count = 1): ItemStack => ({ itemId: 2, count })

function snapshot(slots: readonly (ItemStack | null)[], cursor: ItemStack | null = null): WindowSnapshot {
  return normalizeSnapshot({
    windowId: 0,
    type: 'minecraft:inventory',
    slotCount: slots.length,
    slots,
    cursor,
  })
}

describe('normalizePatch', () => {
  it('clones and normalizes a sparse patch', () => {
    const patch = normalizePatch(
      {
        slots: [{ slot: 0, item: stone(2) }],
        cursor: dirt(1),
        selectedHotbar: 3,
      },
      { slotCount: 4 },
    )

    expect(patch.slots?.[0]).toEqual({ slot: 0, item: stone(2) })
    expect(patch.cursor).toEqual(dirt(1))
    expect(patch.selectedHotbar).toBe(3)
  })

  it('rejects duplicate, out-of-range, and malformed slots', () => {
    expect(() =>
      normalizePatch({ slots: [{ slot: 1, item: null }, { slot: 1, item: null }] }),
    ).toThrow(PacketValidationError)
    expect(() =>
      normalizePatch({ slots: [{ slot: 4, item: null }] }, { slotCount: 4 }),
    ).toThrow(PacketValidationError)
    expect(() =>
      normalizePatch({ slots: [{ slot: -1, item: null }] }),
    ).toThrow(PacketValidationError)
    expect(() =>
      normalizePatch({ slots: [{ slot: 0, item: null, extra: true } as never] }),
    ).toThrow(PacketValidationError)
    expect(() => normalizePatch({ cursor: { itemId: 1, count: 0 } })).toThrow(
      PacketValidationError,
    )
  })

  it('rejects unknown patch fields', () => {
    expect(() => normalizePatch({ slot: [] } as never)).toThrow(PacketValidationError)
  })

  it('detects empty patches', () => {
    expect(patchIsEmpty({})).toBe(true)
    expect(patchIsEmpty({ slots: [] })).toBe(true)
    expect(patchIsEmpty({ cursor: null })).toBe(false)
    expect(patchIsEmpty({ slots: [{ slot: 0, item: null }] })).toBe(false)
  })
})

describe('applyPatch', () => {
  it('applies slots, cursor, and hotbar without mutating the input', () => {
    const before = snapshot([stone(1), null])
    const patch: StatePatch = {
      slots: [{ slot: 0, item: null }, { slot: 1, item: dirt(2) }],
      cursor: stone(3),
      selectedHotbar: 4,
    }

    const after = applyPatch(before, patch)

    expect(after.slots[0]).toBeNull()
    expect(after.slots[1]).toEqual(dirt(2))
    expect(after.cursor).toEqual(stone(3))
    expect(after.selectedHotbar).toBe(4)
    expect(before.slots[0]).toEqual(stone(1))
    expect(before.cursor).toBeNull()
  })

  it('rejects slots outside the window', () => {
    expect(() => applyPatch(snapshot([null]), { slots: [{ slot: 2, item: null }] })).toThrow(
      PacketValidationError,
    )
  })
})

describe('diffSnapshots', () => {
  it('reports changed slots, cursor, and hotbar only', () => {
    const before = snapshot([stone(1), null], null)
    const after = applyPatch(before, {
      slots: [{ slot: 1, item: dirt(1) }],
      cursor: stone(2),
      selectedHotbar: 1,
    })

    expect(diffSnapshots(before, after)).toEqual({
      slots: [{ slot: 1, item: dirt(1) }],
      cursor: stone(2),
      selectedHotbar: 1,
    })
  })

  it('returns an empty patch for identical content', () => {
    const before = snapshot([stone(1), null])
    expect(diffSnapshots(before, snapshot([stone(1), null]))).toEqual({})
  })

  it('builds a full content patch', () => {
    const before = snapshot([stone(1), null], dirt(1))
    expect(fullContentPatch(before)).toEqual({
      slots: [
        { slot: 0, item: stone(1) },
        { slot: 1, item: null },
      ],
      cursor: dirt(1),
    })
  })
})

describe('comparePatchOverlap', () => {
  it('ignores fields not present in both patches', () => {
    const comparison = comparePatchOverlap(
      { slots: [{ slot: 0, item: stone(1) }] },
      { cursor: dirt(1) },
    )
    expect(comparison.overlap).toBe(false)
    expect(comparison.slots).toEqual([])
  })

  it('reports matching overlaps', () => {
    const comparison = comparePatchOverlap(
      { slots: [{ slot: 0, item: stone(1) }], cursor: dirt(1) },
      { slots: [{ slot: 0, item: stone(1) }], cursor: dirt(1) },
    )
    expect(comparison).toEqual({ overlap: true, slots: [] })
  })

  it('reports mismatched slots, cursor, and hotbar', () => {
    const comparison = comparePatchOverlap(
      {
        slots: [{ slot: 0, item: stone(1) }],
        cursor: stone(1),
        selectedHotbar: 1,
      },
      {
        slots: [{ slot: 0, item: dirt(1) }],
        cursor: dirt(1),
        selectedHotbar: 2,
      },
    )

    expect(comparison.overlap).toBe(true)
    expect(comparison.slots).toEqual([
      { slot: 0, expected: stone(1), actual: dirt(1) },
    ])
    expect(comparison.cursor).toEqual({ expected: stone(1), actual: dirt(1) })
    expect(comparison.hotbar).toEqual({ expected: 1, actual: 2 })
  })
})

describe('adoptActual', () => {
  it('adopts unprotected fields and keeps protected predictions', () => {
    const predicted = snapshot([stone(1), stone(2), stone(3)], stone(4))

    const next = adoptActual(
      predicted,
      {
        slots: [
          { slot: 0, item: dirt(1) },
          { slot: 1, item: dirt(2) },
        ],
        cursor: dirt(4),
        selectedHotbar: 2,
      },
      new Set([1]),
      true,
      false,
    )

    expect(next.slots[0]).toEqual(dirt(1))
    expect(next.slots[1]).toEqual(stone(2))
    expect(next.slots[2]).toEqual(stone(3))
    expect(next.cursor).toEqual(stone(4))
    expect(next.selectedHotbar).toBe(2)
    expect(predicted.slots[0]).toEqual(stone(1))
  })
})
