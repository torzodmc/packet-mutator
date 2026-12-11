declare module 'minecraft-data' {
  export interface ProtocolVersionInfo {
    version: number
    minecraftVersion: string
    majorVersion: string
    releaseType?: string
    usesNetty?: boolean
  }

  export interface WindowSlotData {
    name: string
    index: number
    size?: number
    inventorySlot?: number
  }

  export interface WindowData {
    id: string
    name: string
    slots: WindowSlotData[]
    openedWith?: Array<{ type: 'block' | 'entity'; id: number }>
    properties?: string[]
  }

  export interface ItemData {
    id: number
    name: string
    displayName?: string
    stackSize?: number
    maxDurability?: number
    [key: string]: unknown
  }

  export interface VersionData {
    version: ProtocolVersionInfo
    protocol: Record<string, unknown>
    windows: Record<string, WindowData>
    windowsByName: Record<string, WindowData>
    items: ItemData[]
    itemsByName: Record<string, ItemData>
    recipes?: unknown
    [key: string]: unknown
  }

  function minecraftData(version: string | number): VersionData | null
  export = minecraftData
}
