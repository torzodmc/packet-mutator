import { asArray, asRecord, asString, isRecord } from '../util/object.js'
import type { SlotEncoding } from './types.js'

export interface ProtocolField {
  readonly name?: string
  readonly anon?: boolean
  readonly type: unknown
}

/** Returns the fields of a protocol `container` type, or null when the node is not a container. */
export function getContainerFields(node: unknown): ProtocolField[] | null {
  const array = asArray(node)
  if (!array || array[0] !== 'container') return null
  const fields = asArray(array[1])
  if (!fields) return null
  return fields.filter(isRecord) as unknown as ProtocolField[]
}

/**
 * Finds a named packet type in a protocol direction.
 *
 * minecraft-data exposes packet types as `packet_<name>` (for example `packet_window_click`).
 */
export function getPacketContainer(
  sideTypes: Record<string, unknown>,
  packetName: string,
): ProtocolField[] | null {
  const node = sideTypes[`packet_${packetName}`] ?? sideTypes[packetName]
  return getContainerFields(node)
}

export function packetExists(
  sideTypes: Record<string, unknown>,
  packetName: string,
): boolean {
  return getPacketContainer(sideTypes, packetName) !== null
}

export function getFieldType(fields: readonly ProtocolField[], name: string): unknown {
  return fields.find((field) => field.name === name)?.type
}

export function hasField(fields: readonly ProtocolField[], name: string): boolean {
  return fields.some((field) => field.name === name)
}

/** Human-readable type label used by feature detection and diagnostics. */
export function typeName(node: unknown): string {
  if (typeof node === 'string') return node
  const array = asArray(node)
  if (!array) return 'object'
  switch (array[0]) {
    case 'option':
      return `option<${typeName(array[1])}>`
    case 'array': {
      const options = asRecord(array[1])
      return `array<${typeName(options?.type)}>`
    }
    case 'container':
      return 'container'
    case 'switch':
      return 'switch'
    case 'mapper':
      return 'mapper'
    default:
      return String(array[0])
  }
}

export function isOption(node: unknown): node is [string, unknown] {
  const array = asArray(node)
  return array !== null && array[0] === 'option' && array.length >= 2
}

export function isArrayOf(node: unknown): node is [string, Record<string, unknown>] {
  const array = asArray(node)
  return array !== null && array[0] === 'array' && isRecord(array[1])
}

/** Returns the element type of an `array` node. */
export function arrayElementType(node: unknown): unknown {
  const array = asArray(node)
  if (!array || array[0] !== 'array') return null
  const options = asRecord(array[1])
  return options?.type ?? null
}

/** Returns the item field inside a `changedSlots` entry type. */
export function changedSlotItemType(node: unknown): unknown {
  const entry = getContainerFields(arrayElementType(node))
  return entry ? getFieldType(entry, 'item') : null
}

export interface SlotKind {
  readonly encoding: SlotEncoding
  readonly hashed: boolean
}

/**
 * Determines the slot encoding from the type used by a click field.
 *
 * `option<HashedSlot>` implies component hashing; `Slot` implies component patches; `slot` is
 * either the legacy `{ blockId }` shape or the flattened `{ present }` shape.
 */
export function getSlotKind(
  node: unknown,
  protocolTypes: Record<string, unknown>,
): SlotKind | null {
  let current = node
  let hashed = false

  if (isOption(current)) {
    hashed = true
    current = current[1]
  }

  const name = asString(current)
  if (name === 'Slot' || name === 'UntrustedSlot') {
    return { encoding: 'components', hashed }
  }
  if (name === 'HashedSlot') {
    return { encoding: 'components', hashed: true }
  }
  if (name === 'slot') {
    const fields = getContainerFields(protocolTypes.slot)
    const first = fields?.[0]?.name
    if (first === 'blockId') return { encoding: 'legacy', hashed }
    if (first === 'present') return { encoding: 'present', hashed }
    return null
  }

  const inlineFields = getContainerFields(current)
  if (inlineFields) {
    const first = inlineFields[0]?.name
    if (first === 'blockId') return { encoding: 'legacy', hashed }
    if (first === 'present') return { encoding: 'present', hashed }
    if (first === 'itemCount') return { encoding: 'components', hashed }
  }

  return null
}

/**
 * Builds a canonical packet name → numeric ID index from a protocol direction.
 *
 * minecraft-data stores packet IDs as mapper keys, sometimes in hexadecimal (`0x23`).
 */
export function buildPacketMap(sideTypes: Record<string, unknown>): Map<string, number> {
  const packetContainer = getContainerFields(sideTypes.packet)
  if (!packetContainer) return new Map()

  const nameField = packetContainer.find((field) => field.name === 'name')
  const mapper = asArray(nameField?.type)
  if (!mapper || mapper[0] !== 'mapper') return new Map()

  const options = asRecord(mapper[1])
  const mappings = asRecord(options?.mappings)
  if (!mappings) return new Map()

  const result = new Map<string, number>()
  for (const [key, value] of Object.entries(mappings)) {
    const name = asString(value)
    const id = Number(key)
    if (name !== null && Number.isInteger(id) && id >= 0) {
      result.set(name, id)
    }
  }
  return result
}
