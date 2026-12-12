import type { VersionProfile } from '../version/types.js'
import type { WindowSnapshot } from '../state/types.js'
import type {
  MenuCapabilities,
  MenuDefinition,
  MenuDefinitionOptions,
  MenuResolution,
  SlotRange,
} from './types.js'
import {
  buildCrafterMenu,
  buildFallbackMenu,
  buildGeneric3x3Menu,
  buildGenericMenu,
  buildHopperMenu,
  buildShulkerMenu,
} from './definitions/generic.js'
import { buildPlayerMenu } from './definitions/player.js'
import {
  buildAnvilMenu,
  buildBeaconMenu,
  buildBlastFurnaceMenu,
  buildBrewingMenu,
  buildCartographyMenu,
  buildCraftingMenu,
  buildEnchantingMenu,
  buildFurnaceMenu,
  buildGrindstoneMenu,
  buildLecternMenu,
  buildLoomMenu,
  buildMerchantMenu,
  buildSmithingMenu,
  buildSmokerMenu,
  buildStonecutterMenu,
} from './definitions/special.js'
import { expandRange, isComputedSlot, slotInRanges } from './slots.js'

const GENERIC_PATTERN = /^minecraft:generic_9x([1-6])$/

const SPECIAL_BUILDERS: Readonly<
  Record<string, (profile: VersionProfile | undefined) => MenuDefinition>
> = {
  'minecraft:crafting': () => buildCraftingMenu(),
  'minecraft:furnace': () => buildFurnaceMenu(),
  'minecraft:blast_furnace': () => buildBlastFurnaceMenu(),
  'minecraft:smoker': () => buildSmokerMenu(),
  'minecraft:brewing_stand': () => buildBrewingMenu(),
  'minecraft:anvil': () => buildAnvilMenu(),
  'minecraft:beacon': () => buildBeaconMenu(),
  'minecraft:enchantment': () => buildEnchantingMenu(),
  'minecraft:grindstone': () => buildGrindstoneMenu(),
  'minecraft:loom': () => buildLoomMenu(),
  'minecraft:cartography_table': () => buildCartographyMenu(),
  'minecraft:stonecutter': () => buildStonecutterMenu(),
  'minecraft:smithing': (profile) => buildSmithingMenu(profile),
  'minecraft:merchant': () => buildMerchantMenu(),
  'minecraft:lectern': () => buildLecternMenu(),
}

const LEGACY_ALIASES: Readonly<Record<string, string>> = {
  '': 'minecraft:inventory',
  Player: 'minecraft:inventory',
  'minecraft:player': 'minecraft:inventory',
  Chest: 'minecraft:container',
  'minecraft:chest': 'minecraft:container',
  'minecraft:trapped_chest': 'minecraft:container',
  'minecraft:barrel': 'minecraft:generic_9x3',
  EntityHorse: 'minecraft:horse',
  HorseWindow: 'minecraft:horse',
  Horse: 'minecraft:horse',
  'minecraft:crafting_table': 'minecraft:crafting',
  'minecraft:enchanting_table': 'minecraft:enchantment',
  'minecraft:villager': 'minecraft:merchant',
  'minecraft:dispenser': 'minecraft:generic_3x3',
  'minecraft:dropper': 'minecraft:generic_3x3',
  'minecraft:ender_chest': 'minecraft:generic_9x3',
  'minecraft:furnace_block': 'minecraft:furnace',
  'minecraft:smithing_table': 'minecraft:smithing',
}

function normalizeType(type: string): string {
  const trimmed = type.trim()
  if (trimmed === '') return 'minecraft:inventory'
  const aliased = LEGACY_ALIASES[trimmed]
  if (aliased !== undefined) return aliased
  if (trimmed.startsWith('minecraft:')) return trimmed
  return `minecraft:${trimmed}`
}

function specialSlotCount(menu: MenuDefinition): number {
  return menu.slotCount
}

function withWarning(resolution: MenuResolution, warning: string): MenuResolution {
  return { menu: resolution.menu, warnings: [...resolution.warnings, warning] }
}

function fallback(
  id: string,
  slotCount: number,
  prediction: 'auto' | 'server',
  warning: string,
  aliases?: readonly string[],
): MenuResolution {
  return {
    menu: buildFallbackMenu({
      id,
      slotCount,
      prediction,
      ...(aliases === undefined ? {} : { aliases }),
    }),
    warnings: [warning],
  }
}

/**
 * Resolves a window type to a menu definition.
 *
 * Known menus are version-aware. Unknown or variable menus use the observed slot count with the
 * last 36 slots as the player inventory and are reported with a warning.
 */
export function resolveMenuDefinition(
  type: string,
  options: MenuDefinitionOptions = {},
): MenuResolution {
  const canonical = normalizeType(type)
  const profile = options.profile
  const slotCount = options.slotCount

  if (canonical === 'minecraft:inventory') {
    if (slotCount !== undefined && slotCount !== 45 && slotCount !== 46) {
      return fallback(
        'minecraft:inventory',
        slotCount,
        'server',
        'UNKNOWN_MENU_LAYOUT: player inventory has an unexpected slot count',
      )
    }
    return {
      menu: buildPlayerMenu(profile, slotCount),
      warnings: [],
    }
  }

  if (canonical === 'minecraft:container') {
    if (slotCount === undefined) {
      return { menu: buildGenericMenu(3), warnings: [] }
    }
    const top = slotCount - 36
    if (slotCount < 36) {
      return fallback(
        'minecraft:container',
        slotCount,
        'server',
        'UNKNOWN_MENU_LAYOUT: container has fewer than 36 player slots',
      )
    }
    if (top > 0 && top % 9 === 0 && top <= 54) {
      return {
        menu: buildGenericMenu(top / 9, slotCount),
        warnings: [],
      }
    }
    return {
      menu: buildFallbackMenu({
        id: 'minecraft:container',
        slotCount,
        prediction: 'auto',
      }),
      warnings: ['UNKNOWN_MENU_LAYOUT: non-standard container top size'],
    }
  }

  const generic = GENERIC_PATTERN.exec(canonical)
  if (generic) {
    try {
      return {
        menu: buildGenericMenu(Number(generic[1]), slotCount),
        warnings: [],
      }
    } catch {
      return fallback(
        canonical,
        slotCount ?? 36,
        'server',
        'MENU_SLOT_COUNT_MISMATCH: generic container slot count is invalid',
      )
    }
  }

  if (canonical === 'minecraft:generic_3x3') {
    try {
      return { menu: buildGeneric3x3Menu(slotCount), warnings: [] }
    } catch {
      return fallback(
        canonical,
        slotCount ?? 36,
        'server',
        'MENU_SLOT_COUNT_MISMATCH: generic container slot count is invalid',
      )
    }
  }

  if (canonical === 'minecraft:crafter_3x3') {
    try {
      return { menu: buildCrafterMenu(slotCount), warnings: [] }
    } catch {
      return fallback(
        canonical,
        slotCount ?? 36,
        'server',
        'MENU_SLOT_COUNT_MISMATCH: crafter slot count is invalid',
      )
    }
  }

  if (canonical === 'minecraft:hopper') {
    try {
      return { menu: buildHopperMenu(slotCount), warnings: [] }
    } catch {
      return fallback(
        canonical,
        slotCount ?? 36,
        'server',
        'MENU_SLOT_COUNT_MISMATCH: hopper slot count is invalid',
      )
    }
  }

  if (canonical === 'minecraft:shulker_box') {
    try {
      return { menu: buildShulkerMenu(slotCount), warnings: [] }
    } catch {
      return fallback(
        canonical,
        slotCount ?? 36,
        'server',
        'MENU_SLOT_COUNT_MISMATCH: shulker box slot count is invalid',
      )
    }
  }

  if (canonical === 'minecraft:horse') {
    return fallback(
      'minecraft:horse',
      slotCount ?? 36,
      'server',
      'VARIABLE_MENU_LAYOUT: horse inventories are server-authoritative',
      ['minecraft:horse'],
    )
  }

  const builder = SPECIAL_BUILDERS[canonical]
  if (builder) {
    const menu = builder(profile)
    if (slotCount === undefined || slotCount === specialSlotCount(menu)) {
      return { menu, warnings: [] }
    }
    const resolution = fallback(
      canonical,
      slotCount,
      'server',
      'MENU_SLOT_COUNT_MISMATCH: observed slot count differs from the known menu layout',
    )
    return withWarning(resolution, 'SERVER_PREDICTION: special menu layout is unknown')
  }

  const observed = slotCount ?? 0
  if (observed < 36) {
    return fallback(
      canonical,
      observed,
      'server',
      'UNKNOWN_MENU_LAYOUT: menu has fewer than 36 player slots',
    )
  }
  return fallback(canonical, observed, 'auto', 'UNKNOWN_MENU_LAYOUT')
}

export function getMenuDefinition(
  type: string,
  options: MenuDefinitionOptions = {},
): MenuDefinition {
  return resolveMenuDefinition(type, options).menu
}

/** Resolves the menu for the window described by a snapshot. */
export function menuForSnapshot(
  snapshot: Pick<WindowSnapshot, 'type' | 'slotCount'>,
  options: Omit<MenuDefinitionOptions, 'slotCount'> = {},
): MenuResolution {
  return resolveMenuDefinition(snapshot.type, {
    ...options,
    slotCount: snapshot.slotCount,
  })
}

export function hasMenuDefinition(type: string): boolean {
  const canonical = normalizeType(type)
  return (
    canonical === 'minecraft:inventory' ||
    canonical === 'minecraft:container' ||
    canonical === 'minecraft:horse' ||
    GENERIC_PATTERN.test(canonical) ||
    canonical === 'minecraft:generic_3x3' ||
    canonical === 'minecraft:crafter_3x3' ||
    canonical === 'minecraft:hopper' ||
    canonical === 'minecraft:shulker_box' ||
    SPECIAL_BUILDERS[canonical] !== undefined
  )
}

export function listMenuDefinitions(profile?: VersionProfile): readonly MenuDefinition[] {
  const menus: MenuDefinition[] = [buildPlayerMenu(profile)]
  for (let rows = 1; rows <= 6; rows += 1) menus.push(buildGenericMenu(rows))
  menus.push(buildGeneric3x3Menu())
  if (profile === undefined || profile.protocolVersion >= 765) menus.push(buildCrafterMenu())
  menus.push(buildHopperMenu(), buildShulkerMenu())
  for (const builder of Object.values(SPECIAL_BUILDERS)) {
    const menu = builder(profile)
    if (menu.id === 'minecraft:smithing' && profile !== undefined && profile.protocolVersion < 735) {
      continue
    }
    menus.push(menu)
  }
  return menus
}

function rangesHaveComputedSlots(menu: MenuDefinition, ranges: readonly SlotRange[]): boolean {
  return ranges.some((range) =>
    expandRange(range).some((slot) => isComputedSlot(menu, slot)),
  )
}

function hasExactQuickMove(menu: MenuDefinition): boolean {
  if (menu.prediction === 'server') return false
  if (menu.prediction === 'exact') return menu.quickMove.length > 0
  return menu.quickMove.some((rule) => {
    const sources = rule.slots
    const targets = rule.targets.map((target) => target.range)
    if (rangesHaveComputedSlots(menu, sources)) return false
    if (rangesHaveComputedSlots(menu, targets)) return false
    return true
  })
}

function hasPredictableSlot(menu: MenuDefinition): boolean {
  return menu.slots.some((slot) => !isComputedSlot(menu, slot.index))
}

export function getMenuCapabilities(
  menu: MenuDefinition,
  options: MenuDefinitionOptions = {},
): MenuCapabilities {
  const exactBase = menu.prediction !== 'server' && hasPredictableSlot(menu)
  return {
    menuType: menu.id,
    slotCount: menu.slotCount,
    prediction: menu.prediction,
    exactClick: exactBase,
    exactQuickMove: hasExactQuickMove(menu),
    exactSwap: exactBase,
    exactClone: exactBase,
    exactThrow: exactBase,
    exactDrag: exactBase,
    exactDoubleClick: exactBase,
    exactComputedResults: false,
    exactHashedComponents: options.profile?.features.hashedClick !== true,
  }
}

export function isSlotInRanges(slot: number, ranges: readonly SlotRange[]): boolean {
  return slotInRanges(slot, ranges)
}
