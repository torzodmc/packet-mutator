import { describe, expect, it } from 'vitest'

import { createProfile } from '../../../src/index.js'
import {
  playerAreaStart,
  playerAreaToWindowSlot,
  playerInventoryToWindowSlot,
  resolveWindowSlotCount,
  resolveWindowType,
  slotCountForType,
} from '../../../src/index.js'

describe('resolveWindowType', () => {
  it('maps modern numeric menu IDs', () => {
    const profile = createProfile('1.20.4')

    expect(resolveWindowType(profile, 0, 1)).toBe('minecraft:generic_9x1')
    expect(resolveWindowType(profile, 2, 1)).toBe('minecraft:generic_9x3')
    expect(resolveWindowType(profile, 6, 1)).toBe('minecraft:generic_3x3')
    expect(resolveWindowType(profile, 7, 1)).toBe('minecraft:crafter_3x3')
    expect(resolveWindowType(profile, 8, 1)).toBe('minecraft:anvil')
    expect(resolveWindowType(profile, 24, 1)).toBe('minecraft:stonecutter')
    expect(resolveWindowType(profile, 99, 1)).toBe('minecraft:menu_99')
  })

  it('keeps window 0 as the player inventory', () => {
    const profile = createProfile('1.20.4')
    expect(resolveWindowType(profile, 2, 0)).toBe('minecraft:inventory')
  })

  it('accounts for menu types inserted by version', () => {
    expect(resolveWindowType(createProfile('1.14.4'), 20, 1)).toBe('minecraft:smoker')
    expect(resolveWindowType(createProfile('1.14.4'), 22, 1)).toBe(
      'minecraft:stonecutter',
    )
    expect(resolveWindowType(createProfile('1.16.5'), 20, 1)).toBe('minecraft:smithing')
    expect(resolveWindowType(createProfile('1.16.5'), 21, 1)).toBe('minecraft:smoker')
    expect(resolveWindowType(createProfile('1.20.4'), 21, 1)).toBe('minecraft:smithing')
  })

  it('maps legacy string menu names', () => {
    const profile = createProfile('1.12.2')

    expect(resolveWindowType(profile, 'minecraft:chest', 1, 63)).toBe(
      'minecraft:generic_9x3',
    )
    expect(resolveWindowType(profile, 'Chest', 1, 54)).toBe('minecraft:generic_9x2')
    expect(resolveWindowType(profile, 'Player', 0)).toBe('minecraft:inventory')
    expect(resolveWindowType(profile, 'EntityHorse', 2)).toBe('minecraft:horse')
    expect(resolveWindowType(profile, 'minecraft:anvil', 3)).toBe('minecraft:anvil')
  })
})

describe('window slot geometry', () => {
  it('knows menu slot counts', () => {
    expect(slotCountForType('minecraft:inventory')).toBe(46)
    expect(slotCountForType('minecraft:generic_9x3')).toBe(63)
    expect(slotCountForType('minecraft:generic_9x6')).toBe(90)
    expect(slotCountForType('minecraft:crafter_3x3')).toBe(45)
    expect(slotCountForType('minecraft:crafting')).toBe(46)
    expect(slotCountForType('minecraft:horse')).toBeUndefined()
  })

  it('prefers an explicit server slot count', () => {
    expect(resolveWindowSlotCount('minecraft:generic_9x3', 63)).toBe(63)
    expect(resolveWindowSlotCount('minecraft:generic_9x3', 0)).toBe(63)
    expect(resolveWindowSlotCount('minecraft:horse', 5)).toBe(5)
    expect(resolveWindowSlotCount('minecraft:horse', undefined)).toBe(0)
  })

  it('locates the player area of a container', () => {
    expect(playerAreaStart(63)).toBe(27)
    expect(playerAreaStart(45)).toBe(9)
    expect(playerAreaStart(36)).toBe(0)

    expect(playerAreaToWindowSlot(27, 63)).toBe(9)
    expect(playerAreaToWindowSlot(62, 63)).toBe(44)
    expect(playerAreaToWindowSlot(26, 63)).toBeUndefined()
    expect(playerAreaToWindowSlot(63, 63)).toBeUndefined()
  })

  it('maps player inventory indices to window 0 slots', () => {
    expect(playerInventoryToWindowSlot(0)).toBe(36)
    expect(playerInventoryToWindowSlot(8)).toBe(44)
    expect(playerInventoryToWindowSlot(9)).toBe(9)
    expect(playerInventoryToWindowSlot(35)).toBe(35)
    expect(playerInventoryToWindowSlot(36)).toBe(8)
    expect(playerInventoryToWindowSlot(39)).toBe(5)
    expect(playerInventoryToWindowSlot(40)).toBe(45)
  })
})
