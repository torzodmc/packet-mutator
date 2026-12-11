import registry from 'prismarine-registry'

import type { Registry } from 'prismarine-registry'
import { PacketNotFoundError, UnsupportedVersionError } from '../util/errors.js'
import { getVersionData } from './detect.js'
import {
  buildPacketMap,
  changedSlotItemType,
  getFieldType,
  getPacketContainer,
  getSlotKind,
  hasField,
  packetExists,
  typeName,
} from './schema.js'
import type {
  Direction,
  ItemData,
  PacketNames,
  SlotEncoding,
  VersionData,
  VersionFeatures,
  VersionProfile,
} from './types.js'

const PACKET_ALIASES: Record<string, string> = {
  container_click: 'window_click',
  click_container: 'window_click',
  container_set_content: 'window_items',
  container_set_slot: 'set_slot',
  container_set_data: 'window_property',
  container_close: 'close_window',
  container_set_cursor_item: 'set_cursor_item',
  open_screen: 'open_window',
  set_held_slot: 'held_item_slot',
  set_creative_mode_slot: 'set_creative_slot',
  container_acknowledge: 'set_slot_state',
}

/** Maps post-1.20.5 wiki packet names to the names used by minecraft-data. */
export function normalizePacketName(name: string): string {
  return PACKET_ALIASES[name] ?? name
}

function makeItemIndexes(data: VersionData): {
  namesById: Map<number, string>
  idsByName: Map<string, number>
  itemsById: Map<number, ItemData>
} {
  const namesById = new Map<number, string>()
  const idsByName = new Map<string, number>()
  const itemsById = new Map<number, ItemData>()

  for (const item of Object.values(data.items)) {
    if (!item || typeof item.id !== 'number' || typeof item.name !== 'string') continue
    itemsById.set(item.id, item)
    namesById.set(item.id, item.name)
    idsByName.set(item.name, item.id)
  }

  return { namesById, idsByName, itemsById }
}

function createRegistrySupport(version: string): (feature: string) => boolean {
  let instance: Registry | null = null
  try {
    instance = registry(version)
  } catch {
    instance = null
  }

  return (feature: string): boolean => {
    if (!instance) return false
    try {
      return Boolean(instance.supportFeature(feature))
    } catch {
      return false
    }
  }
}

function emptySlotFor(encoding: SlotEncoding): Record<string, unknown> {
  switch (encoding) {
    case 'legacy':
      return { blockId: -1 }
    case 'present':
      return { present: false }
    case 'components':
      return { itemCount: 0 }
  }
}

export function createProfile(version: string): VersionProfile {
  const data = getVersionData(version)
  const protocolTypes = data.protocol.types
  const toServer = data.protocol.play.toServer.types
  const toClient = data.protocol.play.toClient.types

  const clickFields = getPacketContainer(toServer, 'window_click')
  if (!clickFields) {
    throw new UnsupportedVersionError(version, { reason: 'window_click is missing' })
  }

  const cursorItemType = getFieldType(clickFields, 'cursorItem')
  const changedSlotsType = getFieldType(clickFields, 'changedSlots')
  const itemFieldType = getFieldType(clickFields, 'item')
  const clickSlotType =
    cursorItemType ?? changedSlotItemType(changedSlotsType) ?? itemFieldType

  const slotKind = getSlotKind(clickSlotType, protocolTypes)
  if (!slotKind) {
    throw new UnsupportedVersionError(version, {
      reason: 'unrecognized click slot encoding',
      type: typeName(clickSlotType),
    })
  }

  const slotEncoding = slotKind.encoding
  const hashedClick = slotKind.hashed
  const stateId = hasField(clickFields, 'stateId')
  const actionId = hasField(clickFields, 'action')
  const changedSlots = hasField(clickFields, 'changedSlots')
  const cursorItem = hasField(clickFields, 'cursorItem')
  const transaction = packetExists(toClient, 'transaction')
  const setCursorItem = packetExists(toClient, 'set_cursor_item')
  const setSlotState = packetExists(toServer, 'set_slot_state')
  const creativeSlot = packetExists(toServer, 'set_creative_slot')

  const packets: PacketNames = Object.freeze({
    click: 'window_click',
    windowItems: 'window_items',
    setSlot: 'set_slot',
    setCursorItem: setCursorItem ? 'set_cursor_item' : null,
    openWindow: 'open_window',
    closeWindow: 'close_window',
    heldItemSlot: 'held_item_slot',
    creativeSlot: creativeSlot ? 'set_creative_slot' : null,
    setSlotState: setSlotState ? 'set_slot_state' : null,
    transaction: transaction ? 'transaction' : null,
  })

  const supports = createRegistrySupport(version)
  const protocolVersion = data.version.version

  const features: VersionFeatures = Object.freeze({
    stateId,
    actionId,
    transaction,
    changedSlots,
    cursorItem,
    hashedClick,
    components: slotEncoding === 'components',
    slotEncoding,
    clickEncoding: hashedClick ? 'hashed' : 'full',
    confirmation: stateId ? 'state-id' : transaction ? 'transaction' : 'slot-update',
    setCursorItem,
    setSlotState,
    creativeSlot,
    quickMoveClickSendsEmptyItem:
      supports('quickMoveClickSendsEmptyItem') || (protocolVersion >= 335 && protocolVersion <= 754),
    noAckOnCreateSetSlot: supports('noAckOnCreateSetSlotPacket'),
    clickModeType: typeName(getFieldType(clickFields, 'mode')) === 'varint' ? 'varint' : 'i8',
    windowIdType:
      typeName(getFieldType(clickFields, 'windowId')) === 'ContainerID' ? 'ContainerID' : 'u8',
  })

  const serverbound = buildPacketMap(toServer)
  const clientbound = buildPacketMap(toClient)
  const serverboundByName = new Map(serverbound)
  const clientboundByName = new Map(clientbound)
  const serverboundById = new Map([...serverbound].map(([name, id]) => [id, name]))
  const clientboundById = new Map([...clientbound].map(([name, id]) => [id, name]))

  const { namesById, idsByName, itemsById } = makeItemIndexes(data)

  const mapFor = (direction: Direction): Map<string, number> =>
    direction === 'serverbound' ? serverboundByName : clientboundByName
  const reverseMapFor = (direction: Direction): Map<number, string> =>
    direction === 'serverbound' ? serverboundById : clientboundById

  const profile: VersionProfile = {
    version,
    resolvedVersion: data.version.minecraftVersion,
    protocolVersion,
    features,
    packets,

    hasPacket(name: string, direction: Direction): boolean {
      return mapFor(direction).has(normalizePacketName(name))
    },

    packetId(name: string, direction: Direction): number {
      const canonical = normalizePacketName(name)
      const id = mapFor(direction).get(canonical)
      if (id === undefined) {
        throw new PacketNotFoundError(canonical, direction, version)
      }
      return id
    },

    packetName(id: number, direction: Direction): string | undefined {
      return reverseMapFor(direction).get(id)
    },

    packetNames(direction: Direction): string[] {
      return [...mapFor(direction).keys()]
    },

    emptySlot(scope: 'full' | 'click' = 'full'): Record<string, unknown> | null {
      if (scope === 'click' && hashedClick) return null
      return emptySlotFor(slotEncoding)
    },

    supports,

    itemName(itemId: number): string | undefined {
      return namesById.get(itemId)
    },

    itemId(name: string): number | undefined {
      const normalized = name.startsWith('minecraft:') ? name.slice('minecraft:'.length) : name
      return idsByName.get(normalized)
    },

    itemStackSize(itemId: number): number | undefined {
      const item = itemsById.get(itemId)
      return typeof item?.stackSize === 'number' ? item.stackSize : undefined
    },
  }

  return Object.freeze(profile)
}
