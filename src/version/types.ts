export type Direction = 'serverbound' | 'clientbound'

/** How a full inventory slot is encoded on the wire. */
export type SlotEncoding = 'legacy' | 'present' | 'components'

/** How `changedSlots[].item` and `cursorItem` are encoded in click packets. */
export type ClickEncoding = 'full' | 'hashed'

/** Which mechanism confirms a container action. */
export type ConfirmationMode = 'transaction' | 'slot-update' | 'state-id'

export interface VersionFeatures {
  /** 1.17.1+: the click packet carries a state ID. */
  readonly stateId: boolean
  /** 1.8–1.16.5: the click packet carries a legacy action number. */
  readonly actionId: boolean
  /** 1.8–1.16.5: the server answers clicks with a transaction packet. */
  readonly transaction: boolean
  /** 1.17+: the click packet carries changedSlots. */
  readonly changedSlots: boolean
  /** 1.17+: the click packet carries cursorItem. */
  readonly cursorItem: boolean
  /** 1.21.5+: click slots are component hashes (`option<HashedSlot>`). */
  readonly hashedClick: boolean
  /** 1.20.5+: full slots carry component patches instead of NBT. */
  readonly components: boolean
  readonly slotEncoding: SlotEncoding
  readonly clickEncoding: ClickEncoding
  readonly confirmation: ConfirmationMode
  /** 1.21.2+: a dedicated set_cursor_item packet exists. */
  readonly setCursorItem: boolean
  /** 1.20.4+: the client acknowledges set_slot with set_slot_state. */
  readonly setSlotState: boolean
  readonly creativeSlot: boolean
  /** 1.12–1.16.5: quick-move clicks send an empty item field. */
  readonly quickMoveClickSendsEmptyItem: boolean
  /** 1.21.3+: set_slot is not acknowledged by a normal create-click path. */
  readonly noAckOnCreateSetSlot: boolean
  readonly clickModeType: 'i8' | 'varint'
  readonly windowIdType: 'u8' | 'ContainerID'
}

export interface PacketNames {
  readonly click: string
  readonly windowItems: string
  readonly setSlot: string
  readonly setCursorItem: string | null
  readonly openWindow: string
  readonly closeWindow: string
  readonly heldItemSlot: string
  readonly creativeSlot: string | null
  readonly setSlotState: string | null
  readonly transaction: string | null
}

export interface ProtocolVersionInfo {
  readonly version: number
  readonly minecraftVersion: string
  readonly majorVersion: string
  readonly releaseType?: string
  readonly usesNetty?: boolean
}

export interface WindowSlotData {
  readonly name: string
  readonly index: number
  readonly size?: number
  readonly inventorySlot?: number
}

export interface WindowData {
  readonly id: string
  readonly name: string
  readonly slots: WindowSlotData[]
  readonly openedWith?: Array<{ type: 'block' | 'entity'; id: number }>
  readonly properties?: string[]
}

export interface ItemData {
  readonly id: number
  readonly name: string
  readonly displayName?: string
  readonly stackSize?: number
  readonly maxDurability?: number
  readonly [key: string]: unknown
}

export interface ProtocolSideData {
  readonly types: Record<string, unknown>
}

export interface ProtocolData {
  readonly types: Record<string, unknown>
  readonly play: {
    readonly toServer: ProtocolSideData
    readonly toClient: ProtocolSideData
  }
}

export interface VersionData {
  readonly version: ProtocolVersionInfo
  readonly protocol: ProtocolData
  readonly windows: Record<string, WindowData>
  readonly windowsByName: Record<string, WindowData>
  readonly items: ItemData[]
  readonly itemsByName: Record<string, ItemData>
  readonly [key: string]: unknown
}

export interface VersionProfile {
  /** Version string the caller asked for (may be an alias). */
  readonly version: string
  /** Canonical Minecraft version reported by minecraft-data. */
  readonly resolvedVersion: string
  readonly protocolVersion: number
  readonly features: Readonly<VersionFeatures>
  readonly packets: Readonly<PacketNames>

  hasPacket(name: string, direction: Direction): boolean
  packetId(name: string, direction: Direction): number
  packetName(id: number, direction: Direction): string | undefined
  packetNames(direction: Direction): string[]

  /** Version-correct representation of an empty slot for full or click contexts. */
  emptySlot(scope?: 'full' | 'click'): Record<string, unknown> | null

  supports(feature: string): boolean
  itemName(itemId: number): string | undefined
  itemId(name: string): number | undefined
  itemStackSize(itemId: number): number | undefined
}
