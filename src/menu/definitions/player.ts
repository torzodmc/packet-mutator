import { PacketValidationError } from '../../util/errors.js'
import type { VersionProfile } from '../../version/types.js'
import type { MenuDefinition, QuickMoveRule, SlotDefinition } from '../types.js'
import { playerArea } from './layout.js'

const OFFHAND_PROTOCOL = 107 // 1.9

function armorSlot(index: number): SlotDefinition {
  return {
    index,
    kind: 'armor',
    container: 'player',
    maxStack: 1,
  }
}

export function buildPlayerMenu(
  profile?: VersionProfile,
  explicitSlotCount?: number,
): MenuDefinition {
  const defaultSlotCount =
    profile !== undefined && profile.protocolVersion < OFFHAND_PROTOCOL ? 45 : 46
  const slotCount = explicitSlotCount ?? defaultSlotCount
  if (slotCount !== 45 && slotCount !== 46) {
    throw new PacketValidationError(
      `player inventory menu expects 45 or 46 slots, received ${slotCount}`,
      { slotCount, menu: 'minecraft:inventory' },
    )
  }

  const player = playerArea(9)
  const slots: SlotDefinition[] = [
    {
      index: 0,
      kind: 'result',
      container: 'player',
      onTake: 'consume-inputs',
    },
    { index: 1, kind: 'crafting', container: 'player' },
    { index: 2, kind: 'crafting', container: 'player' },
    { index: 3, kind: 'crafting', container: 'player' },
    { index: 4, kind: 'crafting', container: 'player' },
    armorSlot(5),
    armorSlot(6),
    armorSlot(7),
    armorSlot(8),
    ...player.slots,
  ]

  const supportsOffhand = profile === undefined || profile.protocolVersion >= OFFHAND_PROTOCOL
  if (slotCount === 46) {
    if (supportsOffhand) {
      slots.push({ index: 45, kind: 'offhand', container: 'player' })
    } else {
      // A 1.8 snapshot normally has 45 slots. If a caller forces 46, model the trailing slot as
      // an extra unknown player slot so the window geometry still matches the observed state.
      slots.push({ index: 45, kind: 'normal', container: 'player' })
    }
  }

  const quickMove: QuickMoveRule[] = [
    {
      slots: [{ start: 0, end: 0 }],
      targets: [{ range: { start: 9, end: 44 }, reverse: true }],
    },
    {
      slots: [{ start: 1, end: 4 }],
      targets: [{ range: { start: 9, end: 44 } }],
    },
    {
      slots: [{ start: 5, end: 8 }],
      targets: [{ range: { start: 9, end: 44 } }],
    },
    {
      slots: [{ start: 9, end: 35 }],
      targets: [{ range: { start: 36, end: 44 } }],
    },
    {
      slots: [{ start: 36, end: 44 }],
      targets: [{ range: { start: 9, end: 35 } }],
    },
  ]

  if (slotCount === 46 && supportsOffhand) {
    quickMove.push({
      slots: [{ start: 45, end: 45 }],
      targets: [{ range: { start: 9, end: 44 } }],
    })
  }

  const computedSlots =
    slotCount === 46 && !supportsOffhand ? [0, 1, 2, 3, 4, 45] : [0, 1, 2, 3, 4]

  return {
    id: 'minecraft:inventory',
    slotCount,
    slots,
    quickMove,
    resultSlots: [0],
    craftingInputSlots: [1, 2, 3, 4],
    inventoryRange: { start: 9, end: 35 },
    hotbarRange: { start: 36, end: 44 },
    ...(slotCount === 46 && supportsOffhand ? { offhandSlot: 45 } : {}),
    armorSlots: [5, 6, 7, 8],
    properties: ['player'],
    prediction: 'auto',
    computedSlots,
    aliases: ['minecraft:player', 'Player'],
  }
}
