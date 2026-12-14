import { describe, expect, it } from 'vitest'

import {
  UnsupportedVersionError,
  createProfile,
  supportTier,
} from '../../../src/index.js'

describe('createProfile', () => {
  it('detects the 1.8 legacy transaction era', () => {
    const profile = createProfile('1.8.9')
    expect(profile.version).toBe('1.8.9')
    expect(profile.resolvedVersion).toBe('1.8.8')
    expect(profile.protocolVersion).toBe(47)
    expect(profile.features).toMatchObject({
      stateId: false,
      actionId: true,
      transaction: true,
      changedSlots: false,
      cursorItem: false,
      slotEncoding: 'legacy',
      clickEncoding: 'full',
      confirmation: 'transaction',
      hashedClick: false,
      components: false,
    })
    expect(profile.emptySlot('full')).toEqual({ blockId: -1 })
    expect(profile.emptySlot('click')).toEqual({ blockId: -1 })
    expect(profile.packets.setCursorItem).toBeNull()
  })

  it('detects the 1.17 transition era', () => {
    const profile = createProfile('1.17')
    expect(profile.features).toMatchObject({
      stateId: false,
      actionId: false,
      transaction: false,
      changedSlots: true,
      cursorItem: true,
      slotEncoding: 'present',
      confirmation: 'slot-update',
    })
    expect(profile.emptySlot('click')).toEqual({ present: false })
  })

  it('detects the 1.17.1 state ID era', () => {
    const profile = createProfile('1.20.4')
    expect(profile.protocolVersion).toBe(765)
    expect(profile.features).toMatchObject({
      stateId: true,
      actionId: false,
      transaction: false,
      slotEncoding: 'present',
      confirmation: 'state-id',
      clickModeType: 'varint',
      windowIdType: 'u8',
    })
    expect(profile.packets.setSlotState).toBe('set_slot_state')
    expect(profile.packets.setCursorItem).toBeNull()
  })

  it('detects component slots at 1.20.5', () => {
    const profile = createProfile('1.20.5')
    expect(profile.features).toMatchObject({
      components: true,
      slotEncoding: 'components',
      clickEncoding: 'full',
      hashedClick: false,
      windowIdType: 'ContainerID',
    })
    expect(profile.emptySlot('full')).toEqual({ itemCount: 0 })
    expect(profile.emptySlot('click')).toEqual({ itemCount: 0 })
  })

  it('detects hashed click slots at 1.21.5+', () => {
    for (const version of ['1.21.5', '1.21.8', '1.21.11', '26.1']) {
      const profile = createProfile(version)
      expect(profile.features.hashedClick, version).toBe(true)
      expect(profile.features.clickEncoding, version).toBe('hashed')
      expect(profile.features.slotEncoding, version).toBe('components')
      expect(profile.emptySlot('click'), version).toBeNull()
      expect(profile.packets.setCursorItem, version).toBe('set_cursor_item')
    }
  })

  it('detects the noAck cutoff at 1.21.3', () => {
    expect(createProfile('1.21.2').features.noAckOnCreateSetSlot).toBe(false)
    expect(createProfile('1.21.3').features.noAckOnCreateSetSlot).toBe(true)
  })

  it('indexes packets and resolves aliases', () => {
    const profile = createProfile('1.20.4')
    expect(profile.hasPacket('window_click', 'serverbound')).toBe(true)
    expect(profile.hasPacket('container_click', 'serverbound')).toBe(true)
    expect(profile.packetId('window_click', 'serverbound')).toBeGreaterThan(0)
    const id = profile.packetId('window_click', 'serverbound')
    expect(profile.packetName(id, 'serverbound')).toBe('window_click')
    expect(profile.packetNames('serverbound')).toContain('window_click')
  })

  it('resolves item names and stack sizes', () => {
    const profile = createProfile('1.20.4')
    expect(profile.itemName(1)).toBe('stone')
    expect(profile.itemId('stone')).toBe(1)
    expect(profile.itemId('minecraft:stone')).toBe(1)
    expect(profile.itemStackSize(1)).toBe(64)
  })

  it('throws a typed error for unknown versions with suggestions', () => {
    try {
      createProfile('1.20.99')
      throw new Error('expected createProfile to throw')
    } catch (error) {
      expect(error).toBeInstanceOf(UnsupportedVersionError)
      const typed = error as UnsupportedVersionError
      expect(typed.code).toBe('UNSUPPORTED_VERSION')
      expect(typed.details?.suggestions).toEqual(expect.arrayContaining(['1.20.4']))
    }
  })

  it('reports support tiers', () => {
    expect(supportTier('1.20.4')).toBe('A')
    expect(supportTier('26.1')).toBe('B')
    expect(supportTier('1.21.10')).toBe('B')
    expect(supportTier('not-a-version')).toBe('C')
  })
})
