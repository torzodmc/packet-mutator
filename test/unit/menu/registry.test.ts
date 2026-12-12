import { describe, expect, it } from 'vitest'

import {
  buildGenericMenu,
  createProfile,
  createSession,
  getMenuCapabilities,
  getMenuDefinition,
  hasMenuDefinition,
  listMenuDefinitions,
  menuForSnapshot,
  resolveMenuDefinition,
  snapshotContentEqual,
} from '../../../src/index.js'
import { snapshot } from './helpers.js'

describe('menu registry', () => {
  it('models the modern player inventory', () => {
    const menu = getMenuDefinition('minecraft:inventory')
    expect(menu.slotCount).toBe(46)
    expect(menu.slots[0]?.kind).toBe('result')
    expect(menu.slots[1]?.kind).toBe('crafting')
    expect(menu.slots[4]?.kind).toBe('crafting')
    expect(menu.slots[5]?.kind).toBe('armor')
    expect(menu.slots[8]?.kind).toBe('armor')
    expect(menu.slots[9]?.kind).toBe('normal')
    expect(menu.slots[35]?.kind).toBe('normal')
    expect(menu.slots[36]?.kind).toBe('normal')
    expect(menu.slots[44]?.kind).toBe('normal')
    expect(menu.slots[45]?.kind).toBe('offhand')
    expect(menu.inventoryRange).toEqual({ start: 9, end: 35 })
    expect(menu.hotbarRange).toEqual({ start: 36, end: 44 })
    expect(menu.offhandSlot).toBe(45)
    expect(menu.computedSlots).toEqual([0, 1, 2, 3, 4])
  })

  it('omits the offhand slot on 1.8 and keeps 45 slots', () => {
    const resolution = resolveMenuDefinition('minecraft:inventory', {
      profile: createProfile('1.8.8'),
    })
    expect(resolution.warnings).toEqual([])
    expect(resolution.menu.slotCount).toBe(45)
    expect(resolution.menu.slots[44]?.kind).toBe('normal')
    expect(resolution.menu.slots[45]).toBeUndefined()
    expect(resolution.menu.offhandSlot).toBeUndefined()
    expect(resolution.menu.quickMove.some((rule) => rule.slots[0]?.start === 45)).toBe(false)
  })

  it('accepts either 45 or 46 observed player slots', () => {
    const resolution = resolveMenuDefinition('minecraft:inventory', {
      profile: createProfile('1.20.4'),
      slotCount: 45,
    })
    expect(resolution.menu.slotCount).toBe(45)
    expect(resolution.menu.offhandSlot).toBeUndefined()
    expect(resolution.menu.computedSlots).toEqual([0, 1, 2, 3, 4])
  })

  it.each([
    ['minecraft:generic_9x1', 45],
    ['minecraft:generic_9x2', 54],
    ['minecraft:generic_9x3', 63],
    ['minecraft:generic_9x4', 72],
    ['minecraft:generic_9x5', 81],
    ['minecraft:generic_9x6', 90],
    ['minecraft:generic_3x3', 45],
    ['minecraft:crafter_3x3', 45],
    ['minecraft:hopper', 41],
    ['minecraft:shulker_box', 63],
    ['minecraft:crafting', 46],
    ['minecraft:furnace', 39],
    ['minecraft:blast_furnace', 39],
    ['minecraft:smoker', 39],
    ['minecraft:brewing_stand', 41],
    ['minecraft:anvil', 39],
    ['minecraft:beacon', 37],
    ['minecraft:enchantment', 38],
    ['minecraft:grindstone', 39],
    ['minecraft:loom', 40],
    ['minecraft:cartography_table', 39],
    ['minecraft:stonecutter', 38],
    ['minecraft:merchant', 39],
    ['minecraft:lectern', 37],
  ])('models %s with %i slots', (type, slotCount) => {
    const resolution = resolveMenuDefinition(type, {
      profile: createProfile('1.20.4'),
    })
    expect(resolution.warnings).toEqual([])
    expect(resolution.menu.slotCount).toBe(slotCount)
    expect(resolution.menu.slots).toHaveLength(slotCount)
    expect(resolution.menu.inventoryRange).toEqual({
      start: slotCount - 36,
      end: slotCount - 10,
    })
    expect(resolution.menu.hotbarRange).toEqual({
      start: slotCount - 9,
      end: slotCount - 1,
    })
  })

  it('uses the version-specific smithing layout', () => {
    const old = resolveMenuDefinition('minecraft:smithing', {
      profile: createProfile('1.19.4'),
    })
    expect(old.menu.slotCount).toBe(39)
    expect(old.menu.slots.slice(0, 3).map((slot) => slot.kind)).toEqual([
      'ingredient',
      'ingredient',
      'result',
    ])

    const modern = resolveMenuDefinition('minecraft:smithing', {
      profile: createProfile('1.20.4'),
    })
    expect(modern.menu.slotCount).toBe(40)
    expect(modern.menu.slots.slice(0, 4).map((slot) => slot.kind)).toEqual([
      'ingredient',
      'ingredient',
      'ingredient',
      'result',
    ])
  })

  it('resolves legacy window type names', () => {
    expect(resolveMenuDefinition('Player').menu.slotCount).toBe(46)
    expect(resolveMenuDefinition('minecraft:player').menu.slotCount).toBe(46)
    expect(
      resolveMenuDefinition('Chest', { slotCount: 63 }).menu.id,
    ).toBe('minecraft:generic_9x3')
    expect(resolveMenuDefinition('minecraft:crafting_table').menu.id).toBe(
      'minecraft:crafting',
    )
    expect(resolveMenuDefinition('minecraft:enchanting_table').menu.id).toBe(
      'minecraft:enchantment',
    )
    expect(resolveMenuDefinition('minecraft:dispenser').menu.id).toBe(
      'minecraft:generic_3x3',
    )
    expect(resolveMenuDefinition('minecraft:ender_chest').menu.id).toBe(
      'minecraft:generic_9x3',
    )
    expect(resolveMenuDefinition('minecraft:barrel', { slotCount: 63 }).menu.id).toBe(
      'minecraft:generic_9x3',
    )
    expect(resolveMenuDefinition('minecraft:smithing_table').menu.id).toBe(
      'minecraft:smithing',
    )
  })

  it('infers generic container rows from the observed slot count', () => {
    expect(
      resolveMenuDefinition('minecraft:container', { slotCount: 63 }).menu.id,
    ).toBe('minecraft:generic_9x3')
    expect(
      resolveMenuDefinition('minecraft:container', { slotCount: 45 }).menu.id,
    ).toBe('minecraft:generic_9x1')
    const weird = resolveMenuDefinition('minecraft:container', { slotCount: 50 })
    expect(weird.menu.slotCount).toBe(50)
    expect(weird.menu.prediction).toBe('auto')
    expect(weird.warnings[0]).toMatch(/UNKNOWN_MENU_LAYOUT/)
  })

  it('falls back to a server-authoritative menu on known-type slot mismatches', () => {
    const resolution = resolveMenuDefinition('minecraft:generic_9x3', {
      slotCount: 45,
    })
    expect(resolution.menu.slotCount).toBe(45)
    expect(resolution.menu.prediction).toBe('server')
    expect(resolution.warnings.join(' ')).toMatch(/MENU_SLOT_COUNT_MISMATCH/)
  })

  it('keeps unknown menus usable for player-area predictions', () => {
    const resolution = resolveMenuDefinition('modded:crate', { slotCount: 40 })
    expect(resolution.menu.slotCount).toBe(40)
    expect(resolution.menu.prediction).toBe('auto')
    expect(resolution.menu.inventoryRange).toEqual({ start: 4, end: 30 })
    expect(resolution.menu.hotbarRange).toEqual({ start: 31, end: 39 })
    expect(resolution.menu.computedSlots).toEqual([0, 1, 2, 3])
    expect(resolution.warnings).toContain('UNKNOWN_MENU_LAYOUT')
  })

  it('marks sub-36-slot unknown menus server-authoritative', () => {
    const resolution = resolveMenuDefinition('modded:tiny', { slotCount: 20 })
    expect(resolution.menu.prediction).toBe('server')
    expect(resolution.menu.slotCount).toBe(20)
    expect(resolution.warnings.join(' ')).toMatch(/UNKNOWN_MENU_LAYOUT/)
  })

  it('resolves a menu from a window snapshot', () => {
    const state = snapshot({ type: 'minecraft:generic_9x3', slotCount: 63 })
    const resolution = menuForSnapshot(state)
    expect(resolution.menu.id).toBe('minecraft:generic_9x3')
    expect(snapshotContentEqual(state, snapshot({ type: 'minecraft:generic_9x3', slotCount: 63 }))).toBe(true)
  })

  it('reports capabilities per menu', () => {
    const generic = getMenuCapabilities(buildGenericMenu(3))
    expect(generic).toMatchObject({
      exactClick: true,
      exactQuickMove: true,
      exactSwap: true,
      exactClone: true,
      exactThrow: true,
      exactDrag: true,
      exactDoubleClick: true,
      exactComputedResults: false,
    })

    const furnace = getMenuDefinition('minecraft:furnace')
    expect(getMenuCapabilities(furnace).exactClick).toBe(false)

    const player = getMenuDefinition('minecraft:inventory')
    const hashed = getMenuCapabilities(player, { profile: createProfile('1.21.5') })
    expect(hashed.exactHashedComponents).toBe(false)
  })

  it('reports capabilities through the session', () => {
    const session = createSession({
      profile: createProfile('1.20.4'),
      window: snapshot({ type: 'minecraft:generic_9x3', slotCount: 63 }),
    })
    expect(session.capabilities).toMatchObject({
      menuType: 'minecraft:generic_9x3',
      slotCount: 63,
      exactClick: true,
      exactQuickMove: true,
      exactDrag: true,
      exactDoubleClick: true,
    })

    const server = createSession({
      profile: createProfile('1.20.4'),
      window: snapshot({ type: 'minecraft:furnace', slotCount: 39 }),
    })
    expect(server.capabilities.exactClick).toBe(false)

    const hashed = createSession({
      profile: createProfile('1.21.5'),
      window: snapshot({ slotCount: 46 }),
    })
    expect(hashed.capabilities.exactHashedComponents).toBe(false)
  })

  it('lists version-appropriate menus without duplicates', () => {
    const menus = listMenuDefinitions(createProfile('1.20.4'))
    const ids = menus.map((menu) => menu.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(ids).toContain('minecraft:inventory')
    expect(ids).toContain('minecraft:generic_9x6')
    expect(ids).toContain('minecraft:smithing')

    const old = listMenuDefinitions(createProfile('1.15.2')).map((menu) => menu.id)
    expect(old).not.toContain('minecraft:smithing')
    expect(old).not.toContain('minecraft:crafter_3x3')
  })

  it('exposes alias lookups', () => {
    expect(hasMenuDefinition('minecraft:hopper')).toBe(true)
    expect(hasMenuDefinition('Chest')).toBe(true)
    expect(hasMenuDefinition('modded:crate')).toBe(false)
  })
})
