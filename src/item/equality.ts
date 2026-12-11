import { createHash } from 'node:crypto'

import { deepEqual, stableStringify } from '../util/deep-equal.js'
import { PacketValidationError } from '../util/errors.js'
import { asArray, asRecord, isInteger, isRecord } from '../util/object.js'
import type { ItemComponents, ItemStack, SlotComponent } from './types.js'

export function componentEqual(a: SlotComponent, b: SlotComponent): boolean {
  if (a.type !== b.type) return false
  if (a.hash !== undefined || b.hash !== undefined) {
    return a.hash !== undefined && b.hash !== undefined && a.hash === b.hash
  }
  return deepEqual(a.data, b.data)
}

function normalizeComponents(components: ItemComponents | undefined): ItemComponents {
  return components ?? { added: [], removed: [] }
}

export function componentsEqual(
  a: ItemComponents | undefined,
  b: ItemComponents | undefined,
): boolean {
  const left = normalizeComponents(a)
  const right = normalizeComponents(b)

  const leftRemoved = [...left.removed].sort()
  const rightRemoved = [...right.removed].sort()
  if (leftRemoved.length !== rightRemoved.length) return false
  for (let i = 0; i < leftRemoved.length; i += 1) {
    if (leftRemoved[i] !== rightRemoved[i]) return false
  }

  const sortComponents = (components: readonly SlotComponent[]): SlotComponent[] =>
    [...components].sort((x, y) => {
      if (x.type !== y.type) return x.type < y.type ? -1 : 1
      return stableStringify(x).localeCompare(stableStringify(y))
    })

  const leftAdded = sortComponents(left.added)
  const rightAdded = sortComponents(right.added)
  if (leftAdded.length !== rightAdded.length) return false
  for (let i = 0; i < leftAdded.length; i += 1) {
    const x = leftAdded[i]
    const y = rightAdded[i]
    if (!x || !y || !componentEqual(x, y)) return false
  }

  return true
}

export function itemEqual(a: ItemStack | null, b: ItemStack | null): boolean {
  if (a === null || b === null) return a === b
  if (a.itemId !== b.itemId || a.count !== b.count) return false
  if ((a.damage ?? 0) !== (b.damage ?? 0)) return false
  if (!deepEqual(a.nbt ?? null, b.nbt ?? null)) return false
  return componentsEqual(a.components, b.components)
}

function canonicalComponent(component: SlotComponent): Record<string, unknown> {
  if (component.hash !== undefined) return { type: component.type, hash: component.hash }
  return { type: component.type, data: component.data ?? null }
}

export function canonicalItem(item: ItemStack): Record<string, unknown> {
  const components = normalizeComponents(item.components)
  const added = [...components.added]
    .map(canonicalComponent)
    .sort((a, b) => String(a.type).localeCompare(String(b.type)))
  const removed = [...components.removed].sort()

  return {
    itemId: item.itemId,
    count: item.count,
    damage: item.damage ?? 0,
    nbt: item.nbt ?? null,
    components: { added, removed },
  }
}

/** Stable SHA-256 fingerprint for journals and fixtures (not the wire hashed-slot hash). */
export function itemFingerprint(item: ItemStack | null): string {
  const payload = item === null ? null : canonicalItem(item)
  return createHash('sha256').update(stableStringify(payload)).digest('hex')
}

export function readComponent(raw: unknown, path: string): SlotComponent {
  const record = asRecord(raw)
  if (!record) {
    throw new PacketValidationError(`${path} must be an object`, { path })
  }
  if (typeof record.type !== 'string' || record.type.length === 0) {
    throw new PacketValidationError(`${path}.type must be a non-empty string`, { path })
  }

  if (record.hash !== undefined) {
    if (!isInteger(record.hash) || record.hash < -2147483648 || record.hash > 2147483647) {
      throw new PacketValidationError(`${path}.hash must be a signed 32-bit integer`, { path })
    }
    return { type: record.type, hash: record.hash }
  }

  return { type: record.type, data: record.data }
}

export function readComponents(
  addedRaw: unknown,
  removedRaw: unknown,
  path: string,
): ItemComponents {
  if (!Array.isArray(addedRaw)) {
    throw new PacketValidationError(`${path}.components must be an array`, { path })
  }
  if (!Array.isArray(removedRaw)) {
    throw new PacketValidationError(`${path}.removeComponents must be an array`, { path })
  }

  const added = addedRaw.map((entry, index) => readComponent(entry, `${path}.components[${index}]`))
  const removed = removedRaw.map((entry, index) => {
    const record = asRecord(entry)
    if (!record || typeof record.type !== 'string' || record.type.length === 0) {
      throw new PacketValidationError(`${path}.removeComponents[${index}].type is invalid`, {
        path,
      })
    }
    return record.type
  })

  return { added, removed }
}

export function readHashedComponents(
  addedRaw: unknown,
  removedRaw: unknown,
  path: string,
): ItemComponents {
  if (!Array.isArray(addedRaw)) {
    throw new PacketValidationError(`${path}.components must be an array`, { path })
  }
  if (!Array.isArray(removedRaw)) {
    throw new PacketValidationError(`${path}.removeComponents must be an array`, { path })
  }

  const added = addedRaw.map((entry, index) => {
    const component = readComponent(entry, `${path}.components[${index}]`)
    if (component.hash === undefined) {
      throw new PacketValidationError(`${path}.components[${index}].hash is required`, { path })
    }
    return component
  })

  const removed = removedRaw.map((entry, index) => {
    const record = asRecord(entry)
    if (!record || typeof record.type !== 'string' || record.type.length === 0) {
      throw new PacketValidationError(`${path}.removeComponents[${index}].type is invalid`, {
        path,
      })
    }
    return record.type
  })

  return { added, removed }
}

export function isHashedComponents(components: ItemComponents | undefined): boolean {
  return (components?.added ?? []).some((component) => component.hash !== undefined)
}

export function componentData(
  components: ItemComponents | undefined,
  type: string,
): unknown | undefined {
  return components?.added.find((component) => component.type === type)?.data
}

export function asComponentArray(value: unknown): unknown[] | null {
  return asArray(value)
}

export function isPlainItemRecord(value: unknown): value is Record<string, unknown> {
  return isRecord(value)
}
