import { cloneValue } from '../util/clone.js'
import { PacketValidationError } from '../util/errors.js'
import { asRecord, isInteger } from '../util/object.js'
import { itemEqual } from '../item/equality.js'
import { normalizeItemStack } from '../item/normalize.js'
import type { ItemStack } from '../item/types.js'
import { cloneSnapshot } from './snapshot.js'
import type {
  CursorMismatch,
  HotbarMismatch,
  SlotMismatch,
  SlotPatch,
  StatePatch,
  WindowSnapshot,
} from './types.js'

function fail(message: string, details?: Record<string, unknown>): never {
  throw new PacketValidationError(message, details)
}

export interface NormalizePatchOptions {
  readonly slotCount?: number
  readonly path?: string
}

/** Validates and clones a sparse state patch. */
export function normalizePatch(
  patch: StatePatch,
  options: NormalizePatchOptions = {},
): StatePatch {
  const path = options.path ?? 'patch'
  const record = asRecord(patch)
  if (!record) fail(`${path} must be an object`)

  for (const key of Object.keys(record)) {
    if (!['slots', 'cursor', 'selectedHotbar'].includes(key)) {
      fail(`${path} has unexpected field "${key}"`, { path, field: key })
    }
  }

  let slots: SlotPatch[] | undefined
  if (record.slots !== undefined) {
    if (!Array.isArray(record.slots)) fail(`${path}.slots must be an array`, { path })
    const seen = new Set<number>()
    slots = record.slots.map((entry, index) => {
      const itemPath = `${path}.slots[${index}]`
      const slotRecord = asRecord(entry)
      if (!slotRecord) fail(`${itemPath} must be an object`, { path: itemPath })
      if (!isInteger(slotRecord.slot) || slotRecord.slot < 0) {
        fail(`${itemPath}.slot must be a non-negative integer`, { path: itemPath })
      }
      if (options.slotCount !== undefined && slotRecord.slot >= options.slotCount) {
        fail(`${itemPath}.slot is outside the window`, {
          path: itemPath,
          slot: slotRecord.slot,
          slotCount: options.slotCount,
        })
      }
      if (seen.has(slotRecord.slot)) {
        fail(`${path} contains duplicate slot ${slotRecord.slot}`, {
          path,
          slot: slotRecord.slot,
        })
      }
      seen.add(slotRecord.slot)
      for (const key of Object.keys(slotRecord)) {
        if (key !== 'slot' && key !== 'item') {
          fail(`${itemPath} has unexpected field "${key}"`, { path: itemPath, field: key })
        }
      }
      return {
        slot: slotRecord.slot,
        item: normalizeItemStack(slotRecord.item ?? null, `${itemPath}.item`),
      }
    })
  }

  let cursor: ItemStack | null | undefined
  if (record.cursor !== undefined) {
    cursor = normalizeItemStack(record.cursor, `${path}.cursor`)
  }

  let selectedHotbar: number | undefined
  if (record.selectedHotbar !== undefined) {
    if (
      !isInteger(record.selectedHotbar) ||
      record.selectedHotbar < 0 ||
      record.selectedHotbar > 8
    ) {
      fail(`${path}.selectedHotbar must be an integer between 0 and 8`, { path })
    }
    selectedHotbar = record.selectedHotbar
  }

  return {
    ...(slots === undefined ? {} : { slots }),
    ...(cursor === undefined ? {} : { cursor }),
    ...(selectedHotbar === undefined ? {} : { selectedHotbar }),
  }
}

export function clonePatch(patch: StatePatch): StatePatch {
  return cloneValue(patch) as StatePatch
}

export function patchIsEmpty(patch: StatePatch): boolean {
  return (
    (patch.slots === undefined || patch.slots.length === 0) &&
    patch.cursor === undefined &&
    patch.selectedHotbar === undefined
  )
}

/** Applies a patch to a snapshot. Slot values are checked against `slotCount`. */
export function applyPatch(snapshot: WindowSnapshot, patch: StatePatch): WindowSnapshot {
  const next = cloneSnapshot(snapshot)

  if (patch.slots) {
    for (const entry of patch.slots) {
      if (entry.slot < 0 || entry.slot >= next.slotCount) {
        fail('Patch slot is outside the window', {
          slot: entry.slot,
          slotCount: next.slotCount,
        })
      }
      ;(next.slots as (ItemStack | null)[])[entry.slot] = cloneValue(entry.item)
    }
  }

  if (patch.cursor !== undefined) {
    ;(next as { cursor: ItemStack | null }).cursor = cloneValue(patch.cursor)
  }

  if (patch.selectedHotbar !== undefined) {
    ;(next as { selectedHotbar?: number }).selectedHotbar = patch.selectedHotbar
  }

  return next
}

/** Computes the sparse patch that turns `before` into `after`. */
export function diffSnapshots(before: WindowSnapshot, after: WindowSnapshot): StatePatch {
  const slots: SlotPatch[] = []
  const length = Math.max(before.slots.length, after.slots.length)
  for (let slot = 0; slot < length; slot += 1) {
    const expected = before.slots[slot] ?? null
    const actual = after.slots[slot] ?? null
    if (!itemEqual(expected, actual)) {
      slots.push({ slot, item: cloneValue(actual) })
    }
  }

  const cursor = itemEqual(before.cursor, after.cursor) ? undefined : cloneValue(after.cursor)
  const selectedHotbar =
    before.selectedHotbar === after.selectedHotbar ? undefined : after.selectedHotbar

  return {
    ...(slots.length === 0 ? {} : { slots }),
    ...(cursor === undefined ? {} : { cursor }),
    ...(selectedHotbar === undefined ? {} : { selectedHotbar }),
  }
}

/** A patch containing the absolute value of every slot plus the cursor. */
export function fullContentPatch(snapshot: WindowSnapshot): StatePatch {
  return {
    slots: snapshot.slots.map((item, slot) => ({ slot, item: cloneValue(item) })),
    cursor: cloneValue(snapshot.cursor),
  }
}

export function patchesOverlap(expected: StatePatch, actual: StatePatch): boolean {
  if (expected.cursor !== undefined && actual.cursor !== undefined) return true
  if (expected.selectedHotbar !== undefined && actual.selectedHotbar !== undefined) return true

  if (expected.slots && actual.slots) {
    const actualSlots = new Set(actual.slots.map((entry) => entry.slot))
    if (expected.slots.some((entry) => actualSlots.has(entry.slot))) return true
  }

  return false
}

export interface OverlapComparison {
  readonly overlap: boolean
  readonly slots: readonly SlotMismatch[]
  readonly cursor?: CursorMismatch
  readonly hotbar?: HotbarMismatch
}

/** Compares the fields present in both patches. */
export function comparePatchOverlap(
  expected: StatePatch,
  actual: StatePatch,
): OverlapComparison {
  const slots: SlotMismatch[] = []
  let overlap = false

  if (expected.slots && actual.slots) {
    const actualBySlot = new Map(actual.slots.map((entry) => [entry.slot, entry.item]))
    for (const entry of expected.slots) {
      if (!actualBySlot.has(entry.slot)) continue
      overlap = true
      const actualItem = actualBySlot.get(entry.slot) ?? null
      if (!itemEqual(entry.item, actualItem)) {
        slots.push({
          slot: entry.slot,
          expected: cloneValue(entry.item),
          actual: cloneValue(actualItem),
        })
      }
    }
  }

  let cursor: CursorMismatch | undefined
  if (expected.cursor !== undefined && actual.cursor !== undefined) {
    overlap = true
    if (!itemEqual(expected.cursor, actual.cursor)) {
      cursor = {
        expected: cloneValue(expected.cursor),
        actual: cloneValue(actual.cursor),
      }
    }
  }

  let hotbar: HotbarMismatch | undefined
  if (expected.selectedHotbar !== undefined && actual.selectedHotbar !== undefined) {
    overlap = true
    if (expected.selectedHotbar !== actual.selectedHotbar) {
      hotbar = {
        expected: expected.selectedHotbar,
        actual: actual.selectedHotbar,
      }
    }
  }

  return {
    overlap,
    slots,
    ...(cursor === undefined ? {} : { cursor }),
    ...(hotbar === undefined ? {} : { hotbar }),
  }
}

/**
 * Adopts server-authoritative fields into a predicted snapshot while leaving fields owned by
 * still-pending optimistic actions untouched.
 */
export function adoptActual(
  snapshot: WindowSnapshot,
  actual: StatePatch,
  protectedSlots: ReadonlySet<number>,
  protectedCursor: boolean,
  protectedHotbar: boolean,
): WindowSnapshot {
  const next = cloneSnapshot(snapshot)

  if (actual.slots) {
    for (const entry of actual.slots) {
      if (entry.slot < 0 || entry.slot >= next.slotCount) continue
      if (protectedSlots.has(entry.slot)) continue
      ;(next.slots as (ItemStack | null)[])[entry.slot] = cloneValue(entry.item)
    }
  }

  if (actual.cursor !== undefined && !protectedCursor) {
    ;(next as { cursor: ItemStack | null }).cursor = cloneValue(actual.cursor)
  }

  if (actual.selectedHotbar !== undefined && !protectedHotbar) {
    ;(next as { selectedHotbar?: number }).selectedHotbar = actual.selectedHotbar
  }

  return next
}
