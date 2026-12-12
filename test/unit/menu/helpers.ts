import { normalizeSnapshot } from '../../../src/index.js'
import type {
  GameMode,
  ItemStack,
  WindowSnapshot,
  WindowSnapshotInput,
} from '../../../src/index.js'

export const stone = (count = 1): ItemStack => ({ itemId: 1, count, name: 'stone' })
export const dirt = (count = 1): ItemStack => ({ itemId: 2, count, name: 'dirt' })
export const helmet = (count = 1): ItemStack => ({
  itemId: 861,
  count,
  name: 'diamond_helmet',
})
export const sword = (count = 1): ItemStack => ({
  itemId: 829,
  count,
  name: 'diamond_sword',
})

export interface SnapshotOptions {
  readonly windowId?: number
  readonly type?: string
  readonly slotCount?: number
  readonly entries?: Readonly<Record<number, ItemStack | null>>
  readonly cursor?: ItemStack | null
  readonly gameMode?: GameMode
}

export function snapshot(options: SnapshotOptions = {}): WindowSnapshot {
  const slotCount = options.slotCount ?? 46
  const slots = new Array<ItemStack | null>(slotCount).fill(null)
  for (const [index, item] of Object.entries(options.entries ?? {})) {
    slots[Number(index)] = item
  }
  const input: WindowSnapshotInput = {
    windowId: options.windowId ?? 0,
    type: options.type ?? 'minecraft:inventory',
    slotCount,
    slots,
    cursor: options.cursor ?? null,
    gameMode: options.gameMode ?? 'survival',
  }
  return normalizeSnapshot(input)
}

/** Total item count across slots and cursor. */
export function totalItems(state: WindowSnapshot): number {
  let total = state.cursor?.count ?? 0
  for (const item of state.slots) total += item?.count ?? 0
  return total
}

export function itemCounts(state: WindowSnapshot): Map<string, number> {
  const counts = new Map<string, number>()
  const add = (item: ItemStack | null): void => {
    if (item === null) return
    const key = `${item.itemId}:${item.damage ?? 0}`
    counts.set(key, (counts.get(key) ?? 0) + item.count)
  }
  add(state.cursor)
  for (const item of state.slots) add(item)
  return counts
}
