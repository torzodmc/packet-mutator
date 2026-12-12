import { cloneValue } from '../util/clone.js'
import { PacketValidationError } from '../util/errors.js'
import { asRecord, isInteger } from '../util/object.js'
import { readComponent } from './equality.js'
import type { ItemComponents, ItemStack, SlotComponent } from './types.js'

const ITEM_FIELDS = ['itemId', 'count', 'name', 'damage', 'nbt', 'components', 'raw'] as const
const COMPONENT_FIELDS = ['added', 'removed'] as const

function fail(path: string, message: string, details?: Record<string, unknown>): never {
  throw new PacketValidationError(`${path} ${message}`, {
    path,
    ...(details === undefined ? {} : details),
  })
}

function checkFields(record: Record<string, unknown>, allowed: readonly string[], path: string): void {
  for (const key of Object.keys(record)) {
    if (!allowed.includes(key)) fail(path, `has unexpected field "${key}"`, { field: key })
  }
}

function readComponentsObject(value: unknown, path: string): ItemComponents {
  const record = asRecord(value)
  if (!record) fail(path, 'must be an object')

  for (const key of Object.keys(record)) {
    if (!COMPONENT_FIELDS.includes(key as (typeof COMPONENT_FIELDS)[number])) {
      fail(path, `has unexpected field "${key}"`, { field: key })
    }
  }

  const addedRaw = record.added
  const removedRaw = record.removed
  if (!Array.isArray(addedRaw)) fail(path, 'added must be an array')
  if (!Array.isArray(removedRaw)) fail(path, 'removed must be an array')

  const added = addedRaw.map((entry, index) => {
    const component = readComponent(entry, `${path}.added[${index}]`)
    const componentRecord = asRecord(entry)
    if (componentRecord?.hash !== undefined && componentRecord.data !== undefined) {
      fail(`${path}.added[${index}]`, 'cannot carry both data and hash')
    }
    return component
  })

  const removed = removedRaw.map((entry, index) => {
    if (typeof entry !== 'string' || entry.length === 0) {
      fail(`${path}.removed[${index}]`, 'must be a non-empty string')
    }
    return entry
  })

  return { added, removed }
}

/** Validates and clones a canonical item stack. */
export function normalizeItemStack(value: unknown, path = 'item'): ItemStack | null {
  if (value === null) return null

  const record = asRecord(value)
  if (!record) fail(path, 'must be an object or null')

  checkFields(record, ITEM_FIELDS, path)

  const itemId = record.itemId
  if (!isInteger(itemId) || itemId < 0 || itemId > 1_000_000) {
    fail(path, 'itemId must be a non-negative integer')
  }

  const count = record.count
  if (!isInteger(count) || count < 1 || count > 255) {
    fail(path, 'count must be an integer between 1 and 255')
  }

  if (record.name !== undefined && typeof record.name !== 'string') {
    fail(path, 'name must be a string')
  }

  const damage = record.damage
  if (damage !== undefined && (!isInteger(damage) || damage < 0 || damage > 32767)) {
    fail(path, 'damage must be an integer between 0 and 32767')
  }

  const components =
    record.components === undefined
      ? undefined
      : readComponentsObject(record.components, `${path}.components`)

  return {
    itemId,
    count,
    ...(record.name === undefined ? {} : { name: record.name }),
    ...(damage === undefined ? {} : { damage }),
    ...(record.nbt === undefined ? {} : { nbt: cloneValue(record.nbt) }),
    ...(components === undefined ? {} : { components }),
    ...(record.raw === undefined ? {} : { raw: cloneValue(record.raw) }),
  }
}

export function cloneItemStack(item: ItemStack | null): ItemStack | null {
  return item === null ? null : (cloneValue(item) as ItemStack)
}

export function cloneComponents(components: ItemComponents | undefined): ItemComponents | undefined {
  if (!components) return undefined
  return cloneValue(components) as ItemComponents
}

export function cloneComponent(component: SlotComponent): SlotComponent {
  return cloneValue(component) as SlotComponent
}
