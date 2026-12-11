import { HashUnavailableError, PacketValidationError } from '../util/errors.js'
import { isInteger } from '../util/object.js'
import type { VersionProfile } from '../version/types.js'
import {
  componentData,
  itemEqual,
  itemFingerprint,
  isHashedComponents,
  readComponents,
} from './equality.js'
import type { ComponentHasher, ItemComponents, ItemStack, SlotComponent, SlotScope } from './types.js'

export interface ItemCodec {
  readonly profile: VersionProfile
  fromNotch(raw: unknown): ItemStack | null
  toNotch(
    item: ItemStack | null,
    options?: { scope?: SlotScope; hasher?: ComponentHasher },
  ): Record<string, unknown> | null
  empty(scope?: SlotScope): Record<string, unknown> | null
  equal(a: ItemStack | null, b: ItemStack | null): boolean
  fingerprint(item: ItemStack | null): string
  maxStackSize(item: ItemStack | null): number
  isHashed(item: ItemStack): boolean
}

export interface ItemCodecOptions {
  hasher?: ComponentHasher
}

function integerField(
  record: Record<string, unknown>,
  key: string,
  path: string,
): number {
  const value = record[key]
  if (!isInteger(value)) {
    throw new PacketValidationError(`${path}.${key} must be an integer`, { path, field: key })
  }
  return value
}

function checkCount(count: number, path: string): number {
  if (count < 1 || count > 255) {
    throw new PacketValidationError(`${path}.itemCount must be between 1 and 255`, { path })
  }
  return count
}

function buildItem(
  profile: VersionProfile,
  itemId: number,
  count: number,
  extra: {
    damage?: number
    nbt?: unknown
    components?: ItemComponents
    raw?: unknown
  },
): ItemStack {
  const name = profile.itemName(itemId)
  return {
    itemId,
    count,
    ...(name === undefined ? {} : { name }),
    ...(extra.damage === undefined ? {} : { damage: extra.damage }),
    ...(extra.nbt === undefined ? {} : { nbt: extra.nbt }),
    ...(extra.components === undefined ? {} : { components: extra.components }),
    ...(extra.raw === undefined ? {} : { raw: extra.raw }),
  }
}

function validateHash(hash: number, path: string): number {
  if (!isInteger(hash) || hash < -2147483648 || hash > 2147483647) {
    throw new PacketValidationError(`${path} must be a signed 32-bit integer`, { path })
  }
  return hash
}

export function createItemCodec(
  profile: VersionProfile,
  options: ItemCodecOptions = {},
): ItemCodec {
  const encoding = profile.features.slotEncoding

  function fromNotch(raw: unknown): ItemStack | null {
    if (raw === null || raw === undefined) return null

    if (typeof raw !== 'object' || Array.isArray(raw)) {
      throw new PacketValidationError('Slot value must be an object', { value: raw })
    }
    const record = raw as Record<string, unknown>

    if (encoding === 'legacy') {
      const blockId = integerField(record, 'blockId', 'slot')
      if (blockId === -1) return null
      if (blockId < 0) {
        throw new PacketValidationError('slot.blockId must be -1 or non-negative', { blockId })
      }
      const count = checkCount(integerField(record, 'itemCount', 'slot'), 'slot')
      const damage = integerField(record, 'itemDamage', 'slot')
      const nbt = record.nbtData === undefined || record.nbtData === null ? undefined : record.nbtData
      return buildItem(profile, blockId, count, {
        damage,
        ...(nbt === undefined ? {} : { nbt }),
        raw,
      })
    }

    if (encoding === 'present') {
      if (record.present === false) return null
      if (record.present !== true) {
        throw new PacketValidationError('slot.present must be a boolean', { slot: record })
      }
      const itemId = integerField(record, 'itemId', 'slot')
      if (itemId < 0) {
        throw new PacketValidationError('slot.itemId must be non-negative', { itemId })
      }
      const count = checkCount(integerField(record, 'itemCount', 'slot'), 'slot')
      const nbt = record.nbtData === undefined || record.nbtData === null ? undefined : record.nbtData
      return buildItem(profile, itemId, count, {
        ...(nbt === undefined ? {} : { nbt }),
        raw,
      })
    }

    const count = integerField(record, 'itemCount', 'slot')
    if (count === 0) return null
    checkCount(count, 'slot')
    const itemId = integerField(record, 'itemId', 'slot')
    if (itemId < 0) {
      throw new PacketValidationError('slot.itemId must be non-negative', { itemId })
    }

    const components = readComponents(record.components, record.removeComponents, 'slot')

    return buildItem(profile, itemId, count, {
      components,
      raw,
    })
  }

  function hashedSlot(
    item: ItemStack,
    hasher: ComponentHasher | undefined,
  ): Record<string, unknown> {
    const components = item.components ?? { added: [], removed: [] }
    const added = components.added.map((component: SlotComponent): Record<string, unknown> => {
      if (component.hash !== undefined) {
        return { type: component.type, hash: validateHash(component.hash, 'component.hash') }
      }
      if (!hasher) throw new HashUnavailableError(component.type)
      const hash = hasher.hash(component, {
        version: profile.version,
        itemId: item.itemId,
        componentType: component.type,
      })
      return { type: component.type, hash: validateHash(hash, 'component.hash') }
    })

    const removed = components.removed.map((type) => ({ type }))
    return {
      itemId: item.itemId,
      itemCount: item.count,
      components: added,
      removeComponents: removed,
    }
  }

  function fullSlot(item: ItemStack): Record<string, unknown> {
    if (encoding === 'legacy') {
      if (item.itemId < 0 || item.itemId > 32767) {
        throw new PacketValidationError('legacy itemId must fit in a signed short', {
          itemId: item.itemId,
        })
      }
      return {
        blockId: item.itemId,
        itemCount: item.count,
        itemDamage: item.damage ?? 0,
        ...(item.nbt === undefined ? {} : { nbtData: item.nbt }),
      }
    }

    if (encoding === 'present') {
      return {
        present: true,
        itemId: item.itemId,
        itemCount: item.count,
        ...(item.nbt === undefined ? {} : { nbtData: item.nbt }),
      }
    }

    if (!item.components) {
      return { itemId: item.itemId, itemCount: item.count, components: [], removeComponents: [] }
    }

    const added = item.components.added.map((component) => {
      if (component.data === undefined && component.hash !== undefined) {
        throw new HashUnavailableError(component.type)
      }
      return {
        type: component.type,
        ...(component.data === undefined ? {} : { data: component.data }),
      }
    })

    return {
      itemId: item.itemId,
      itemCount: item.count,
      components: added,
      removeComponents: item.components.removed.map((type) => ({ type })),
    }
  }

  function toNotch(
    item: ItemStack | null,
    toNotchOptions: { scope?: SlotScope; hasher?: ComponentHasher } = {},
  ): Record<string, unknown> | null {
    const scope = toNotchOptions.scope ?? 'full'
    if (item === null || item.count <= 0) {
      return profile.emptySlot(scope)
    }

    if (!isInteger(item.itemId) || item.itemId < 0) {
      throw new PacketValidationError('itemId must be a non-negative integer', {
        itemId: item.itemId,
      })
    }
    checkCount(item.count, 'item')

    if (scope === 'click' && profile.features.hashedClick) {
      return hashedSlot(item, toNotchOptions.hasher ?? options.hasher)
    }

    if (encoding !== 'components' && item.components) {
      throw new PacketValidationError('Component patches are not supported by this version', {
        version: profile.version,
      })
    }

    return fullSlot(item)
  }

  function maxStackSize(item: ItemStack | null): number {
    if (!item) return 64
    const override = componentData(item.components, 'max_stack_size')
    if (isInteger(override) && override >= 1 && override <= 255) return override
    const base = profile.itemStackSize(item.itemId) ?? 64
    return Math.min(255, Math.max(1, base))
  }

  return {
    profile,
    fromNotch,
    toNotch,
    empty(scope: SlotScope = 'full'): Record<string, unknown> | null {
      return profile.emptySlot(scope)
    },
    equal(a: ItemStack | null, b: ItemStack | null): boolean {
      return itemEqual(a, b)
    },
    fingerprint(item: ItemStack | null): string {
      return itemFingerprint(item)
    },
    maxStackSize,
    isHashed(item: ItemStack): boolean {
      return isHashedComponents(item.components)
    },
  }
}
