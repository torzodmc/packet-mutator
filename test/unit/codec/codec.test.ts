import { describe, expect, it } from 'vitest'

import {
  PacketNotFoundError,
  PacketValidationError,
  createCodec,
  createProfile,
} from '../../../src/index.js'

const MATRIX = [
  '1.8.8',
  '1.8.9',
  '1.9.4',
  '1.10.2',
  '1.11.2',
  '1.12.2',
  '1.13.2',
  '1.14.4',
  '1.15.2',
  '1.16.5',
  '1.17',
  '1.17.1',
  '1.18.2',
  '1.19',
  '1.19.2',
  '1.19.3',
  '1.19.4',
  '1.20.1',
  '1.20.2',
  '1.20.4',
  '1.20.6',
  '1.21.1',
  '1.21.3',
  '1.21.4',
  '1.21.5',
  '1.21.6',
  '1.21.7',
  '1.21.8',
  '1.21.9',
  '1.21.10',
  '1.21.11',
  '26.1',
]

function clickParams(profile: ReturnType<typeof createProfile>): Record<string, unknown> {
  const features = profile.features
  return {
    windowId: 0,
    ...(features.stateId ? { stateId: 1 } : {}),
    ...(features.actionId ? { action: 1 } : {}),
    slot: 36,
    mouseButton: 0,
    mode: 0,
    ...(features.changedSlots
      ? { changedSlots: [], cursorItem: profile.emptySlot('click') }
      : { item: profile.emptySlot('full') }),
  }
}

describe('codec version matrix', () => {
  it.each(MATRIX)('round-trips a window_click on %s', (version) => {
    const profile = createProfile(version)
    const codec = createCodec(profile)
    const params = clickParams(profile)

    const encoded = codec.encode({
      direction: 'serverbound',
      name: 'window_click',
      params,
      slotCount: 46,
    })

    expect(encoded.id).toBe(profile.packetId('window_click', 'serverbound'))
    expect(encoded.buffer[0]).toBe(encoded.id)

    const decoded = codec.decode(encoded.buffer, { direction: 'serverbound' })
    expect(decoded.name).toBe('window_click')
    expect(decoded.params).toEqual(params)
    expect(decoded.raw).toEqual(encoded.buffer)
  })

  it.each(MATRIX)('round-trips a framed click on %s', (version) => {
    const profile = createProfile(version)
    const codec = createCodec(profile)
    const params = clickParams(profile)

    const framed = codec.encodeFramed({
      direction: 'serverbound',
      name: 'window_click',
      params,
    })

    const first = codec.decodeFramed(framed, { direction: 'serverbound' })
    expect(first).not.toBeNull()
    expect(first?.packet.name).toBe('window_click')
    expect(first?.rest.length).toBe(0)

    expect(codec.decodeFramed(framed.subarray(0, framed.length - 1), {
      direction: 'serverbound',
    })).toBeNull()
  })
})

describe('codec packet shapes', () => {
  it('encodes a legacy action-number click', () => {
    const profile = createProfile('1.8.9')
    const codec = createCodec(profile)

    const params = {
      windowId: 0,
      slot: 36,
      mouseButton: 0,
      action: 7,
      mode: 0,
      item: { blockId: 1, itemCount: 64, itemDamage: 0 },
    }

    const encoded = codec.encode({ direction: 'serverbound', name: 'window_click', params })
    const decoded = codec.decode(encoded.buffer, { direction: 'serverbound' })
    expect(decoded.params).toEqual(params)
  })

  it('encodes a 1.17.1 state-id click with changed slots', () => {
    const profile = createProfile('1.20.4')
    const codec = createCodec(profile)

    const params = {
      windowId: 0,
      stateId: 12,
      slot: 36,
      mouseButton: 0,
      mode: 0,
      changedSlots: [{ location: 36, item: { present: false } }],
      cursorItem: { present: true, itemId: 1, itemCount: 64 },
    }

    const encoded = codec.encode({
      direction: 'serverbound',
      name: 'window_click',
      params,
      slotCount: 46,
    })
    expect(encoded.payload.length).toBeGreaterThan(0)

    const decoded = codec.decode(encoded.buffer, { direction: 'serverbound' })
    expect(decoded.params).toEqual(params)
  })

  it('encodes a 1.21.8 hashed click', () => {
    const profile = createProfile('1.21.8')
    const codec = createCodec(profile)

    const params = {
      windowId: 0,
      stateId: 5,
      slot: 36,
      mouseButton: 0,
      mode: 0,
      changedSlots: [
        {
          location: 36,
          item: { itemId: 1, itemCount: 64, components: [], removeComponents: [] },
        },
      ],
      cursorItem: null,
    }

    const encoded = codec.encode({
      direction: 'serverbound',
      name: 'window_click',
      params,
      slotCount: 46,
    })
    const decoded = codec.decode(encoded.buffer, { direction: 'serverbound' })
    expect(decoded.params).toEqual(params)
  })

  it('encodes and decodes clientbound set_slot and window_items', () => {
    const profile = createProfile('1.20.4')
    const codec = createCodec(profile)

    const setSlot = {
      windowId: 0,
      stateId: 13,
      slot: 36,
      item: { present: true, itemId: 1, itemCount: 32 },
    }
    const encodedSetSlot = codec.encode({
      direction: 'clientbound',
      name: 'set_slot',
      params: setSlot,
    })
    expect(codec.decode(encodedSetSlot.buffer, { direction: 'clientbound' }).params).toEqual(
      setSlot,
    )

    const windowItems = {
      windowId: 0,
      stateId: 13,
      items: [{ present: false }, setSlot.item],
      carriedItem: { present: false },
    }
    const encodedItems = codec.encode({
      direction: 'clientbound',
      name: 'window_items',
      params: windowItems,
    })
    expect(codec.decode(encodedItems.buffer, { direction: 'clientbound' }).params).toEqual(
      windowItems,
    )
  })

  it('normalizes packet aliases', () => {
    const profile = createProfile('1.20.4')
    const codec = createCodec(profile)

    const encoded = codec.encode({
      direction: 'serverbound',
      name: 'container_click',
      params: clickParams(profile),
    })
    expect(encoded.name).toBe('window_click')
  })

  it('throws PacketNotFoundError for missing packets', () => {
    const profile = createProfile('1.20.4')
    const codec = createCodec(profile)
    expect(() =>
      codec.encode({
        direction: 'serverbound',
        name: 'not_a_packet',
        params: {},
      }),
    ).toThrow(PacketNotFoundError)
  })

  it('rejects malformed packets before encoding', () => {
    const profile = createProfile('1.20.4')
    const codec = createCodec(profile)
    expect(() =>
      codec.encode({
        direction: 'serverbound',
        name: 'window_click',
        params: {
          windowId: 0,
          slot: 36,
          mouseButton: 0,
          mode: 0,
          changedSlots: [],
          cursorItem: { present: false },
        },
      }),
    ).toThrow(PacketValidationError)
  })
})
