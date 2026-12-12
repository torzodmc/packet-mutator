import type { VersionProfile } from '../version/types.js'

/** MenuType registry order for 1.14+ (protocol 477+). */
function modernMenuTypes(profile: VersionProfile): readonly string[] {
  const types: string[] = [
    'minecraft:generic_9x1',
    'minecraft:generic_9x2',
    'minecraft:generic_9x3',
    'minecraft:generic_9x4',
    'minecraft:generic_9x5',
    'minecraft:generic_9x6',
    'minecraft:generic_3x3',
  ]

  // 1.20.3 (protocol 765) inserted the crafter after generic_3x3.
  if (profile.protocolVersion >= 765) types.push('minecraft:crafter_3x3')

  types.push(
    'minecraft:anvil',
    'minecraft:beacon',
    'minecraft:blast_furnace',
    'minecraft:brewing_stand',
    'minecraft:crafting',
    'minecraft:enchantment',
    'minecraft:furnace',
    'minecraft:grindstone',
    'minecraft:hopper',
    'minecraft:lectern',
    'minecraft:loom',
    'minecraft:merchant',
    'minecraft:shulker_box',
  )

  // 1.16 (protocol 735) inserted smithing before smoker.
  if (profile.protocolVersion >= 735) types.push('minecraft:smithing')

  types.push('minecraft:smoker', 'minecraft:cartography_table', 'minecraft:stonecutter')
  return types
}

const SLOT_COUNTS: Readonly<Record<string, number>> = {
  'minecraft:inventory': 46,
  'minecraft:generic_9x1': 45,
  'minecraft:generic_9x2': 54,
  'minecraft:generic_9x3': 63,
  'minecraft:generic_9x4': 72,
  'minecraft:generic_9x5': 81,
  'minecraft:generic_9x6': 90,
  'minecraft:generic_3x3': 45,
  'minecraft:crafter_3x3': 45,
  'minecraft:anvil': 39,
  'minecraft:beacon': 37,
  'minecraft:blast_furnace': 39,
  'minecraft:brewing_stand': 41,
  'minecraft:crafting': 46,
  'minecraft:enchantment': 38,
  'minecraft:furnace': 39,
  'minecraft:grindstone': 39,
  'minecraft:hopper': 41,
  'minecraft:lectern': 37,
  'minecraft:loom': 40,
  'minecraft:merchant': 39,
  'minecraft:shulker_box': 63,
  'minecraft:smithing': 40,
  'minecraft:smoker': 39,
  'minecraft:cartography_table': 39,
  'minecraft:stonecutter': 38,
}

const LEGACY_ALIASES: Readonly<Record<string, string>> = {
  '': 'minecraft:inventory',
  Player: 'minecraft:inventory',
  Chest: 'minecraft:container',
  EntityHorse: 'minecraft:horse',
  HorseWindow: 'minecraft:horse',
  Horse: 'minecraft:horse',
  'minecraft:chest': 'minecraft:container',
  'minecraft:crafting_table': 'minecraft:crafting',
  'minecraft:enchanting_table': 'minecraft:enchantment',
  'minecraft:villager': 'minecraft:merchant',
  'minecraft:dispenser': 'minecraft:generic_3x3',
  'minecraft:dropper': 'minecraft:generic_3x3',
  'minecraft:ender_chest': 'minecraft:generic_9x3',
}

function withPrefix(name: string): string {
  return name.startsWith('minecraft:') ? name : `minecraft:${name}`
}

function genericTypeForTopSlots(topSlots: number): string {
  const rows = Math.floor(topSlots / 9)
  if (rows >= 1 && rows <= 6 && topSlots % 9 === 0) {
    return `minecraft:generic_9x${rows}`
  }
  return 'minecraft:container'
}

/**
 * Maps the wire `inventoryType` field to a stable menu type name.
 *
 * 1.14+ uses numeric MenuType registry IDs; 1.8–1.13 uses strings. Unknown modern IDs become
 * `minecraft:menu_<id>` so callers can still identify the window without a false label.
 */
export function resolveWindowType(
  profile: VersionProfile,
  inventoryType: unknown,
  windowId: number,
  slotCount?: number,
): string {
  if (windowId === 0) return 'minecraft:inventory'

  if (typeof inventoryType === 'number' && Number.isInteger(inventoryType)) {
    if (profile.protocolVersion >= 477) {
      return modernMenuTypes(profile)[inventoryType] ?? `minecraft:menu_${inventoryType}`
    }
    return `minecraft:menu_${inventoryType}`
  }

  if (typeof inventoryType === 'string') {
    const normalized = LEGACY_ALIASES[inventoryType] ?? withPrefix(inventoryType)
    if (normalized === 'minecraft:container') {
      const topSlots = slotCount !== undefined && slotCount >= 36 ? slotCount - 36 : 27
      return genericTypeForTopSlots(topSlots)
    }
    return normalized
  }

  return 'minecraft:container'
}

export function slotCountForType(type: string): number | undefined {
  return SLOT_COUNTS[type]
}

export function resolveWindowSlotCount(
  type: string,
  explicitSlotCount: number | undefined,
): number {
  if (explicitSlotCount !== undefined && explicitSlotCount > 0) return explicitSlotCount
  return SLOT_COUNTS[type] ?? 0
}

/** First slot of the 36-slot player area in a container menu. */
export function playerAreaStart(slotCount: number): number {
  return Math.max(0, slotCount - 36)
}

/** Maps a player-inventory index (0–40) from `set_player_inventory` to window 0 slot numbers. */
export function playerInventoryToWindowSlot(slotId: number): number {
  if (slotId <= 8) return slotId + 36
  if (slotId >= 36 && slotId <= 39) return 44 - slotId
  if (slotId === 40) return 45
  return slotId
}

/** Maps a slot from a container menu's player area to window 0. */
export function playerAreaToWindowSlot(slot: number, slotCount: number): number | undefined {
  const start = playerAreaStart(slotCount)
  if (slot < start || slot >= start + 36) return undefined
  return slot - start + 9
}
