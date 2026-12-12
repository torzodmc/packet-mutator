import { PacketValidationError } from '../../util/errors.js'
import type { MenuDefinition, MenuPrediction, SlotDefinition } from '../types.js'
import { buildContainerMenu } from './layout.js'

const GENERIC_ROWS = [1, 2, 3, 4, 5, 6] as const

function requireSlotCount(id: string, expectedTop: number, slotCount?: number): number {
  if (slotCount !== undefined && slotCount !== expectedTop + 36) {
    throw new PacketValidationError(
      `menu ${id} expects ${expectedTop + 36} slots, received ${slotCount}`,
      { menu: id, slotCount, expected: expectedTop + 36 },
    )
  }
  return expectedTop
}

function build(id: string, topSlots: number, slotCount?: number): MenuDefinition {
  return buildContainerMenu({
    id,
    topSlots: requireSlotCount(id, topSlots, slotCount),
    prediction: 'exact',
  })
}

export function buildGenericMenu(rows: number, slotCount?: number): MenuDefinition {
  if (!GENERIC_ROWS.includes(rows as (typeof GENERIC_ROWS)[number])) {
    throw new PacketValidationError(`generic container rows must be between 1 and 6`, { rows })
  }
  return build(`minecraft:generic_9x${rows}`, rows * 9, slotCount)
}

export function buildGeneric3x3Menu(slotCount?: number): MenuDefinition {
  return build('minecraft:generic_3x3', 9, slotCount)
}

export function buildCrafterMenu(slotCount?: number): MenuDefinition {
  return build('minecraft:crafter_3x3', 9, slotCount)
}

export function buildHopperMenu(slotCount?: number): MenuDefinition {
  return build('minecraft:hopper', 5, slotCount)
}

export function buildShulkerMenu(slotCount?: number): MenuDefinition {
  return build('minecraft:shulker_box', 27, slotCount)
}

/** Generic top/player fallback used for unknown or variable menus. */
export function buildFallbackMenu(options: {
  readonly id: string
  readonly slotCount: number
  readonly prediction?: MenuPrediction
  readonly aliases?: readonly string[]
}): MenuDefinition {
  const slotCount = Math.max(0, options.slotCount)
  const prediction = options.prediction ?? 'auto'

  if (slotCount < 36) {
    const slots: SlotDefinition[] = Array.from({ length: slotCount }, (_, index) => ({
      index,
      kind: 'normal' as const,
      container: 'top' as const,
    }))
    const emptyRange = { start: 0, end: -1 }
    return {
      id: options.id,
      slotCount,
      slots,
      quickMove: [],
      resultSlots: [],
      inventoryRange: emptyRange,
      hotbarRange: emptyRange,
      prediction: 'server',
      computedSlots: slots.map((slot) => slot.index),
      ...(options.aliases === undefined ? {} : { aliases: options.aliases }),
    }
  }

  const playerSlots = 36
  const topSlots = slotCount - playerSlots

  const menu = buildContainerMenu({
    id: options.id,
    topSlots,
    prediction,
    ...(options.aliases === undefined ? {} : { aliases: options.aliases }),
  })

  // Unknown top slots may be computed; player-area slots stay predictable.
  return {
    ...menu,
    computedSlots: topSlots === 0 ? [] : Array.from({ length: topSlots }, (_, index) => index),
  }
}
