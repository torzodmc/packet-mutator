import { describe, expect, it } from 'vitest'

import {
  HashUnavailableError,
  createCodec,
  createProfile,
} from '../../../src/index.js'
import type { ComponentHasher, ItemStack } from '../../../src/index.js'

function codecFor(version: string) {
  return createCodec(createProfile(version))
}

describe('legacy item codec', () => {
  it('round-trips a 1.8 slot with NBT and damage', () => {
    const items = codecFor('1.8.9').items
    const raw = {
      blockId: 1,
      itemCount: 32,
      itemDamage: 2,
      nbtData: { type: 'compound', name: '', value: { RepairCost: { type: 'int', value: 3 } } },
    }

    const item = items.fromNotch(raw)
    expect(item).toMatchObject({ itemId: 1, count: 32, damage: 2, name: 'stone' })
    expect(item?.nbt).toEqual(raw.nbtData)
    expect(items.toNotch(item)).toEqual(raw)
  })

  it('encodes the legacy empty slot', () => {
    const items = codecFor('1.8.9').items
    expect(items.fromNotch({ blockId: -1 })).toBeNull()
    expect(items.toNotch(null)).toEqual({ blockId: -1 })
    expect(items.empty()).toEqual({ blockId: -1 })
  })

  it('rejects malformed legacy slots', () => {
    const items = codecFor('1.8.9').items
    expect(() => items.fromNotch({ blockId: 0, itemCount: 0, itemDamage: 0 })).toThrow()
    expect(() => items.fromNotch({ itemCount: 1 })).toThrow()
  })
})

describe('present item codec', () => {
  it('round-trips a 1.16.5 slot', () => {
    const items = codecFor('1.16.5').items
    const raw = { present: true, itemId: 1, itemCount: 64 }
    const item = items.fromNotch(raw)
    expect(item).toMatchObject({ itemId: 1, count: 64, name: 'stone' })
    expect(items.toNotch(item)).toEqual(raw)
    expect(items.toNotch(null)).toEqual({ present: false })
  })

  it('distinguishes present false from a bad shape', () => {
    const items = codecFor('1.16.5').items
    expect(items.fromNotch({ present: false })).toBeNull()
    expect(() => items.fromNotch({})).toThrow()
    expect(() => items.fromNotch({ present: true, itemId: 1, itemCount: 0 })).toThrow()
  })
})

describe('component item codec', () => {
  it('round-trips a 1.20.5 full slot with components', () => {
    const items = codecFor('1.20.5').items
    const raw = {
      itemId: 1,
      itemCount: 1,
      components: [{ type: 'custom_name', data: { type: 'string', value: 'hello' } }],
      removeComponents: [{ type: 'damage' }],
    }

    const item = items.fromNotch(raw)
    expect(item).toMatchObject({ itemId: 1, count: 1, name: 'stone' })
    expect(item?.components?.removed).toEqual(['damage'])
    expect(items.toNotch(item)).toEqual(raw)
    expect(items.toNotch(null)).toEqual({ itemCount: 0 })
  })

  it('round-trips a 1.20.5 full slot without components', () => {
    const items = codecFor('1.20.5').items
    const raw = { itemId: 1, itemCount: 64, components: [], removeComponents: [] }
    const item = items.fromNotch(raw)
    expect(items.toNotch(item)).toEqual(raw)
  })
})

describe('hashed click slots', () => {
  const hasher: ComponentHasher = {
    hash(): number {
      return 0x12345678
    },
  }

  it('hashes component patches on demand', () => {
    const codec = codecFor('1.21.8')
    const item = codec.items.fromNotch({
      itemId: 1,
      itemCount: 1,
      components: [{ type: 'custom_name', data: { text: 'x' } }],
      removeComponents: [{ type: 'damage' }],
    })

    expect(item).not.toBeNull()
    expect(() => codec.items.toNotch(item, { scope: 'click' })).toThrow(HashUnavailableError)
    expect(codec.items.toNotch(item, { scope: 'click', hasher })).toEqual({
      itemId: 1,
      itemCount: 1,
      components: [{ type: 'custom_name', hash: 0x12345678 }],
      removeComponents: [{ type: 'damage' }],
    })
  })

  it('does not need a hasher for componentless items', () => {
    const codec = codecFor('1.21.8')
    const item = codec.items.fromNotch({
      itemId: 1,
      itemCount: 64,
      components: [],
      removeComponents: [],
    })
    expect(codec.items.toNotch(item, { scope: 'click' })).toEqual({
      itemId: 1,
      itemCount: 64,
      components: [],
      removeComponents: [],
    })
  })

  it('uses null as the empty click slot', () => {
    const codec = codecFor('1.21.8')
    expect(codec.items.toNotch(null, { scope: 'click' })).toBeNull()
    expect(codec.items.toNotch(null)).toEqual({ itemCount: 0 })
  })

  it('cannot expand a hash-only component into a full slot', () => {
    const codec = codecFor('1.21.8')
    const item = codec.items.fromNotch({
      itemId: 1,
      itemCount: 1,
      components: [{ type: 'custom_name', hash: 42 }],
      removeComponents: [],
    })
    expect(item).not.toBeNull()
    expect(() => codec.items.toNotch(item)).toThrow(HashUnavailableError)
  })
})

describe('item equality and fingerprints', () => {
  const a: ItemStack = {
    itemId: 1,
    count: 1,
    components: {
      added: [
        { type: 'custom_name', data: { text: 'x' } },
        { type: 'max_stack_size', data: 16 },
      ],
      removed: ['damage'],
    },
  }

  const b: ItemStack = {
    itemId: 1,
    count: 1,
    components: {
      added: [
        { type: 'max_stack_size', data: 16 },
        { type: 'custom_name', data: { text: 'x' } },
      ],
      removed: ['damage'],
    },
  }

  it('treats component order as irrelevant', () => {
    const items = codecFor('1.20.5').items
    expect(items.equal(a, b)).toBe(true)
    expect(items.fingerprint(a)).toBe(items.fingerprint(b))
  })

  it('distinguishes component data', () => {
    const items = codecFor('1.20.5').items
    const different: ItemStack = {
      ...a,
      components: {
        added: [
          { type: 'custom_name', data: { text: 'y' } },
          { type: 'max_stack_size', data: 16 },
        ],
        removed: ['damage'],
      },
    }
    expect(items.equal(a, different)).toBe(false)
    expect(items.fingerprint(a)).not.toBe(items.fingerprint(different))
  })

  it('distinguishes hashed and full components', () => {
    const items = codecFor('1.21.8').items
    const hashed: ItemStack = {
      ...a,
      components: {
        added: [
          { type: 'custom_name', hash: 1 },
          { type: 'max_stack_size', hash: 2 },
        ],
        removed: ['damage'],
      },
    }
    expect(items.equal(a, hashed)).toBe(false)
  })

  it('respects max_stack_size and item metadata', () => {
    const items = codecFor('1.20.5').items
    expect(items.maxStackSize(a)).toBe(16)
    expect(items.maxStackSize({ itemId: 1, count: 1 })).toBe(64)
  })
})
