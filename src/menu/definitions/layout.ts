import type { ItemStack } from '../../item/types.js'
import type {
  MenuDefinition,
  QuickMoveRule,
  SlotDefinition,
  SlotKind,
  SlotRange,
  MenuPrediction,
} from '../types.js'

export interface PlayerArea {
  readonly start: number
  readonly main: SlotRange
  readonly hotbar: SlotRange
  readonly slots: readonly SlotDefinition[]
}

export function playerArea(start: number, container: 'top' | 'player' = 'player'): PlayerArea {
  const main: SlotRange = { start, end: start + 26 }
  const hotbar: SlotRange = { start: start + 27, end: start + 35 }
  const slots: SlotDefinition[] = []
  for (let index = start; index < start + 36; index += 1) {
    slots.push({
      index,
      kind: 'normal',
      container,
    })
  }
  return { start, main, hotbar, slots }
}

export function normalSlots(
  start: number,
  count: number,
  container: 'top' | 'player',
  kind: SlotKind = 'normal',
): SlotDefinition[] {
  const slots: SlotDefinition[] = []
  for (let offset = 0; offset < count; offset += 1) {
    slots.push({ index: start + offset, kind, container })
  }
  return slots
}

export function containerRanges(topSlots: number): {
  inventoryRange: SlotRange
  hotbarRange: SlotRange
} {
  return {
    inventoryRange: { start: topSlots, end: topSlots + 26 },
    hotbarRange: { start: topSlots + 27, end: topSlots + 35 },
  }
}

export function containerQuickMove(topSlots: number): QuickMoveRule[] {
  return [
    {
      slots: [{ start: 0, end: topSlots - 1 }],
      targets: [{ range: { start: topSlots, end: topSlots + 35 }, reverse: true }],
    },
    {
      slots: [{ start: topSlots, end: topSlots + 35 }],
      targets: [{ range: { start: 0, end: topSlots - 1 } }],
    },
  ]
}

export function buildContainerMenu(options: {
  readonly id: string
  readonly topSlots: number
  readonly prediction?: MenuPrediction
  readonly aliases?: readonly string[]
  readonly properties?: readonly string[]
}): MenuDefinition {
  const top = options.topSlots
  const player = playerArea(top)
  const ranges = containerRanges(top)
  return {
    id: options.id,
    slotCount: top + 36,
    slots: [
      ...normalSlots(0, top, 'top'),
      ...player.slots,
    ],
    quickMove: containerQuickMove(top),
    resultSlots: [],
    inventoryRange: ranges.inventoryRange,
    hotbarRange: ranges.hotbarRange,
    ...(options.properties === undefined ? {} : { properties: options.properties }),
    prediction: options.prediction ?? 'exact',
    ...(options.aliases === undefined ? {} : { aliases: options.aliases }),
  }
}

export function buildSpecialMenu(options: {
  readonly id: string
  readonly topKinds: readonly SlotKind[]
  readonly resultSlots?: readonly number[]
  readonly craftingInputSlots?: readonly number[]
  readonly properties?: readonly string[]
  readonly prediction?: MenuPrediction
  readonly quickMove?: readonly QuickMoveRule[]
  readonly topSlot?: Partial<Omit<SlotDefinition, 'index' | 'kind' | 'container'>>
  readonly computedSlots?: readonly number[]
  readonly aliases?: readonly string[]
}): MenuDefinition {
  const topSlots = options.topKinds.length
  const player = playerArea(topSlots)
  const ranges = containerRanges(topSlots)
  const top: SlotDefinition[] = options.topKinds.map((kind, index) => ({
    index,
    kind,
    container: 'top',
    ...(kind === 'result' ? { onTake: 'consume-inputs' as const } : {}),
    ...(options.topSlot ?? {}),
  }))
  return {
    id: options.id,
    slotCount: topSlots + 36,
    slots: [...top, ...player.slots],
    quickMove: options.quickMove ?? containerQuickMove(topSlots),
    resultSlots:
      options.resultSlots ??
      top.filter((slot) => slot.kind === 'result').map((slot) => slot.index),
    ...(options.craftingInputSlots === undefined
      ? {}
      : { craftingInputSlots: options.craftingInputSlots }),
    inventoryRange: ranges.inventoryRange,
    hotbarRange: ranges.hotbarRange,
    ...(options.properties === undefined ? {} : { properties: options.properties }),
    prediction: options.prediction ?? 'server',
    ...(options.computedSlots === undefined
      ? options.prediction === 'server'
        ? { computedSlots: top.map((slot) => slot.index) }
        : {}
      : { computedSlots: options.computedSlots }),
    ...(options.aliases === undefined ? {} : { aliases: options.aliases }),
  }
}

export function isItem(item: ItemStack | null): item is ItemStack {
  return item !== null
}
