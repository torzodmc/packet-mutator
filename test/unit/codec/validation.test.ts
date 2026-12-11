import { describe, expect, it } from 'vitest'

import {
  PacketValidationError,
  createProfile,
  validatePacket,
} from '../../../src/index.js'

function baseClick(
  version: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  const profile = createProfile(version)
  const f = profile.features
  return {
    windowId: 0,
    ...(f.stateId ? { stateId: 1 } : {}),
    ...(f.actionId ? { action: 1 } : {}),
    slot: 36,
    mouseButton: 0,
    mode: 0,
    ...(f.changedSlots
      ? { changedSlots: [], cursorItem: profile.emptySlot('click') }
      : { item: profile.emptySlot('full') }),
    ...overrides,
  }
}

function validate(
  version: string,
  params: Record<string, unknown>,
  slotCount?: number,
): void {
  const profile = createProfile(version)
  validatePacket(
    profile,
    { direction: 'serverbound', name: 'window_click', params },
    slotCount === undefined ? {} : { slotCount },
  )
}

describe('window_click validation', () => {
  it('accepts the full drag sequence', () => {
    validate('1.20.4', baseClick('1.20.4', { slot: -999, mouseButton: 0, mode: 5 }))
    validate('1.20.4', baseClick('1.20.4', { slot: 36, mouseButton: 1, mode: 5 }))
    validate('1.20.4', baseClick('1.20.4', { slot: -999, mouseButton: 2, mode: 5 }))
    validate('1.20.4', baseClick('1.20.4', { slot: -999, mouseButton: 4, mode: 5 }))
    validate('1.20.4', baseClick('1.20.4', { slot: 36, mouseButton: 5, mode: 5 }))
    validate('1.20.4', baseClick('1.20.4', { slot: -999, mouseButton: 6, mode: 5 }))
  })

  it('rejects drag start and end packets on real slots', () => {
    expect(() =>
      validate('1.20.4', baseClick('1.20.4', { slot: 36, mouseButton: 0, mode: 5 })),
    ).toThrow(PacketValidationError)
    expect(() =>
      validate('1.20.4', baseClick('1.20.4', { slot: 36, mouseButton: 2, mode: 5 })),
    ).toThrow(PacketValidationError)
  })

  it('rejects drag add packets outside the window', () => {
    expect(() =>
      validate('1.20.4', baseClick('1.20.4', { slot: -999, mouseButton: 1, mode: 5 })),
    ).toThrow(PacketValidationError)
  })

  it('rejects unknown fields', () => {
    expect(() => validate('1.20.4', baseClick('1.20.4', { action: 3 }))).toThrow(
      PacketValidationError,
    )
    expect(() => validate('1.8.9', baseClick('1.8.9', { stateId: 3 }))).toThrow(
      PacketValidationError,
    )
  })

  it('requires a state ID on state-ID versions', () => {
    const params = baseClick('1.20.4')
    delete params.stateId
    expect(() => validate('1.20.4', params)).toThrow(PacketValidationError)
  })

  it('rejects duplicate changed slot locations', () => {
    expect(() =>
      validate(
        '1.20.4',
        baseClick('1.20.4', {
          changedSlots: [
            { location: 36, item: { present: false } },
            { location: 36, item: { present: false } },
          ],
        }),
      ),
    ).toThrow(PacketValidationError)
  })

  it('rejects changed slots outside the window', () => {
    expect(() =>
      validate(
        '1.20.4',
        baseClick('1.20.4', {
          changedSlots: [{ location: 46, item: { present: false } }],
        }),
        46,
      ),
    ).toThrow(PacketValidationError)
  })

  it('rejects clicks outside the window', () => {
    expect(() => validate('1.20.4', baseClick('1.20.4', { slot: 46 }), 46)).toThrow(
      PacketValidationError,
    )
  })

  it('enforces legacy empty item policies', () => {
    const nonEmpty = { blockId: 1, itemCount: 1, itemDamage: 0 }
    expect(() =>
      validate('1.8.9', baseClick('1.8.9', { mode: 2, mouseButton: 0, item: nonEmpty })),
    ).toThrow(PacketValidationError)
    expect(() =>
      validate('1.8.9', baseClick('1.8.9', { mode: 2, mouseButton: 0, item: { blockId: -1 } })),
    ).not.toThrow()
    expect(() =>
      validate('1.12.2', baseClick('1.12.2', { mode: 1, mouseButton: 0, item: nonEmpty })),
    ).toThrow(PacketValidationError)
    expect(() =>
      validate('1.8.9', baseClick('1.8.9', { mode: 1, mouseButton: 0, item: nonEmpty })),
    ).not.toThrow()
  })

  it('rejects pre-component shapes in component slots', () => {
    expect(() =>
      validate(
        '1.20.5',
        baseClick('1.20.5', {
          cursorItem: { present: false },
        }),
      ),
    ).toThrow(PacketValidationError)
  })

  it('rejects component data in hashed slots', () => {
    expect(() =>
      validate(
        '1.21.8',
        baseClick('1.21.8', {
          changedSlots: [
            {
              location: 36,
              item: {
                itemId: 1,
                itemCount: 1,
                components: [{ type: 'custom_name', data: { text: 'x' } }],
                removeComponents: [],
              },
            },
          ],
        }),
      ),
    ).toThrow(PacketValidationError)
  })

  it('accepts the hashed safe fallback', () => {
    expect(() =>
      validate(
        '1.21.8',
        baseClick('1.21.8', { changedSlots: [], cursorItem: null }),
      ),
    ).not.toThrow()
  })

  it('rejects invalid modes and buttons', () => {
    expect(() => validate('1.20.4', baseClick('1.20.4', { mode: 9 }))).toThrow(
      PacketValidationError,
    )
    expect(() =>
      validate('1.20.4', baseClick('1.20.4', { mode: 2, mouseButton: 9 })),
    ).toThrow(PacketValidationError)
    expect(() =>
      validate('1.20.4', baseClick('1.20.4', { mode: 3, mouseButton: 0 })),
    ).toThrow(PacketValidationError)
  })
})

describe('other packet validation', () => {
  it('validates window_items and set_slot', () => {
    const profile = createProfile('1.20.4')
    validatePacket(
      profile,
      {
        direction: 'clientbound',
        name: 'window_items',
        params: {
          windowId: 0,
          stateId: 1,
          items: [{ present: false }],
          carriedItem: { present: false },
        },
      },
      { slotCount: 1 },
    )

    expect(() =>
      validatePacket(
        profile,
        {
          direction: 'clientbound',
          name: 'window_items',
          params: {
            windowId: 0,
            stateId: 1,
            items: [],
            carriedItem: { present: false },
          },
        },
        { slotCount: 1 },
      ),
    ).toThrow(PacketValidationError)

    expect(() =>
      validatePacket(profile, {
        direction: 'clientbound',
        name: 'set_slot',
        params: {
          windowId: 0,
          stateId: 1,
          slot: 36,
          item: { present: false },
        },
      }),
    ).not.toThrow()
  })

  it('validates transaction and close packets', () => {
    const profile = createProfile('1.12.2')
    validatePacket(profile, {
      direction: 'clientbound',
      name: 'transaction',
      params: { windowId: 0, action: 1, accepted: true },
    })
    validatePacket(profile, {
      direction: 'serverbound',
      name: 'close_window',
      params: { windowId: 0 },
    })
    expect(() =>
      validatePacket(profile, {
        direction: 'serverbound',
        name: 'close_window',
        params: { windowId: 300 },
      }),
    ).toThrow(PacketValidationError)
  })
})
