import type { VersionProfile } from '../../version/types.js'
import type { MenuDefinition, SlotDefinition } from '../types.js'
import { buildSpecialMenu } from './layout.js'

function withTopSlots(
  menu: MenuDefinition,
  overrides: Readonly<Record<number, Partial<SlotDefinition>>>,
): MenuDefinition {
  const slots = menu.slots.map((slot, index) => {
    const override = overrides[index]
    return override === undefined ? slot : { ...slot, ...override }
  })
  return { ...menu, slots }
}

const CRAFTING_INPUTS = [1, 2, 3, 4, 5, 6, 7, 8, 9] as const

export function buildCraftingMenu(): MenuDefinition {
  return withTopSlots(
    buildSpecialMenu({
      id: 'minecraft:crafting',
      topKinds: ['result', 'crafting', 'crafting', 'crafting', 'crafting', 'crafting', 'crafting', 'crafting', 'crafting', 'crafting'],
      craftingInputSlots: CRAFTING_INPUTS,
      properties: ['crafting'],
      aliases: ['minecraft:crafting_table'],
    }),
    {
      0: { onTake: 'consume-inputs' },
    },
  )
}

function buildFurnace(id: string, aliases: readonly string[] = []): MenuDefinition {
  return buildSpecialMenu({
    id,
    topKinds: ['ingredient', 'fuel', 'result'],
    properties: ['furnace'],
    aliases,
  })
}

export function buildFurnaceMenu(alias = false): MenuDefinition {
  return buildFurnace('minecraft:furnace', alias ? ['minecraft:furnace_block'] : [])
}

export function buildBlastFurnaceMenu(): MenuDefinition {
  return buildFurnace('minecraft:blast_furnace')
}

export function buildSmokerMenu(): MenuDefinition {
  return buildFurnace('minecraft:smoker')
}

export function buildBrewingMenu(): MenuDefinition {
  return withTopSlots(
    buildSpecialMenu({
      id: 'minecraft:brewing_stand',
      topKinds: ['normal', 'normal', 'normal', 'ingredient', 'fuel'],
      properties: ['brewing_stand'],
    }),
    {
      0: { maxStack: 1 },
      1: { maxStack: 1 },
      2: { maxStack: 1 },
    },
  )
}

export function buildAnvilMenu(): MenuDefinition {
  return buildSpecialMenu({
    id: 'minecraft:anvil',
    topKinds: ['ingredient', 'ingredient', 'result'],
    properties: ['anvil'],
  })
}

export function buildBeaconMenu(): MenuDefinition {
  return withTopSlots(
    buildSpecialMenu({
      id: 'minecraft:beacon',
      topKinds: ['beacon'],
      properties: ['beacon'],
    }),
    {
      0: { maxStack: 1 },
    },
  )
}

export function buildEnchantingMenu(): MenuDefinition {
  return buildSpecialMenu({
    id: 'minecraft:enchantment',
    topKinds: ['ingredient', 'ingredient'],
    properties: ['enchantment'],
    aliases: ['minecraft:enchanting_table'],
  })
}

export function buildGrindstoneMenu(): MenuDefinition {
  return buildSpecialMenu({
    id: 'minecraft:grindstone',
    topKinds: ['ingredient', 'ingredient', 'result'],
    properties: ['grindstone'],
  })
}

export function buildLoomMenu(): MenuDefinition {
  return buildSpecialMenu({
    id: 'minecraft:loom',
    topKinds: ['ingredient', 'ingredient', 'ingredient', 'result'],
    properties: ['loom'],
  })
}

export function buildCartographyMenu(): MenuDefinition {
  return buildSpecialMenu({
    id: 'minecraft:cartography_table',
    topKinds: ['ingredient', 'ingredient', 'result'],
    properties: ['cartography_table'],
  })
}

export function buildStonecutterMenu(): MenuDefinition {
  return buildSpecialMenu({
    id: 'minecraft:stonecutter',
    topKinds: ['ingredient', 'result'],
    properties: ['stonecutter'],
  })
}

export function buildSmithingMenu(profile?: VersionProfile): MenuDefinition {
  const modern = profile === undefined || profile.protocolVersion >= 763 // 1.20
  return buildSpecialMenu({
    id: 'minecraft:smithing',
    topKinds: modern
      ? ['ingredient', 'ingredient', 'ingredient', 'result']
      : ['ingredient', 'ingredient', 'result'],
    properties: ['smithing'],
    aliases: ['minecraft:smithing_table'],
  })
}

export function buildMerchantMenu(): MenuDefinition {
  return buildSpecialMenu({
    id: 'minecraft:merchant',
    topKinds: ['ingredient', 'ingredient', 'result'],
    properties: ['merchant'],
    aliases: ['minecraft:villager'],
  })
}

export function buildLecternMenu(): MenuDefinition {
  return buildSpecialMenu({
    id: 'minecraft:lectern',
    topKinds: ['ingredient'],
    properties: ['lectern'],
  })
}
