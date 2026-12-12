import type { ComponentHasher, ItemStack } from '../item/types.js'
import type { GameMode, SlotPatch, WindowSnapshot } from '../state/types.js'
import type { VersionProfile } from '../version/types.js'

/** How a menu can be predicted by default. */
export type MenuPrediction = 'exact' | 'server' | 'auto'

/** Caller override for one prediction. */
export type PredictionMode = MenuPrediction

export type SlotKind =
  | 'normal'
  | 'result'
  | 'crafting'
  | 'armor'
  | 'fuel'
  | 'ingredient'
  | 'output'
  | 'beacon'
  | 'offhand'

export type SlotContainer = 'top' | 'player'

/** Inclusive slot range. */
export interface SlotRange {
  readonly start: number
  readonly end: number
}

export interface QuickMoveTarget {
  readonly range: SlotRange
  /** Vanilla `moveItemStackTo(..., reverseDirection)`: iterate from the highest slot down. */
  readonly reverse?: boolean
}

export interface QuickMoveRule {
  /** Slots that trigger this route. */
  readonly slots: readonly SlotRange[]
  /** Attempted in order. Items left over after the first target are offered to the next. */
  readonly targets: readonly QuickMoveTarget[]
}

export interface SlotContext {
  readonly menu: MenuDefinition
  readonly slot: SlotDefinition
  readonly snapshot: WindowSnapshot
  readonly profile?: VersionProfile
  readonly gameMode: GameMode
  /** Maximum stack size of the item itself, before the slot's own limit is applied. */
  readonly maxStackSize: (item: ItemStack) => number
}

/** Plan-compatible name for the slot callback context. */
export type MenuContext = SlotContext

export interface SlotDefinition {
  readonly index: number
  readonly kind: SlotKind
  readonly container: SlotContainer
  /** Slot container limit. The item's own maximum always applies on top of this. */
  readonly maxStack?: number | ((item: ItemStack | null, ctx: SlotContext) => number)
  readonly mayPlace?: (item: ItemStack | null, ctx: SlotContext) => boolean
  readonly mayPickup?: (item: ItemStack | null, ctx: SlotContext) => boolean
  readonly onTake?: 'none' | 'consume-inputs'
}

export interface MenuDefinition {
  readonly id: string
  readonly slotCount: number
  readonly slots: readonly SlotDefinition[]
  readonly quickMove: readonly QuickMoveRule[]
  readonly resultSlots: readonly number[]
  readonly craftingInputSlots?: readonly number[]
  /** Inclusive range of the 27-slot player main inventory inside this window. */
  readonly inventoryRange: SlotRange
  /** Inclusive range of the 9-slot hotbar inside this window. */
  readonly hotbarRange: SlotRange
  readonly offhandSlot?: number
  readonly armorSlots?: readonly number[]
  readonly properties?: readonly string[]
  readonly prediction: MenuPrediction
  /**
   * Slots whose contents depend on server-side computation or whose mutation triggers such a
   * computation (crafting inputs, furnace inputs, result slots, ...).
   */
  readonly computedSlots?: readonly number[]
  readonly aliases?: readonly string[]
}

export interface MenuDefinitionOptions {
  readonly profile?: VersionProfile
  readonly slotCount?: number
  readonly hasher?: ComponentHasher
}

export interface MenuResolution {
  readonly menu: MenuDefinition
  readonly warnings: readonly string[]
}

export type ClickModeName =
  | 'pickup'
  | 'quickMove'
  | 'swap'
  | 'clone'
  | 'throw'
  | 'drag'
  | 'pickupAll'

export type ClickMode = ClickModeName | 0 | 1 | 2 | 3 | 4 | 5 | 6

export type DragMouse = 'left' | 'right' | 'middle'
export type DragDistribution = 'even' | 'single' | 'creative'

export interface ClickInput {
  readonly mode: ClickMode
  /** Slot index, or -999 for clicks outside the window. Not used by drag (use `slots`). */
  readonly slot?: number
  readonly button?: number
  /** Painted slots for a complete drag action. */
  readonly slots?: readonly number[]
  readonly mouse?: DragMouse
  readonly distribution?: DragDistribution
}

export interface PredictionOptions {
  /** Defaults to `auto`. */
  readonly prediction?: PredictionMode
  readonly profile?: VersionProfile
  readonly gameMode?: GameMode
  /** Override item max stack sizes (for example, a custom item registry). */
  readonly maxStackSize?: (item: ItemStack) => number
  readonly hasher?: ComponentHasher
}

export interface DragStep {
  readonly phase: 'start' | 'add' | 'end'
  readonly slot: number
  readonly button: number
  readonly mode: 5
}

export interface DragPrediction {
  readonly mouse: DragMouse
  readonly distribution: DragDistribution
  readonly paintedSlots: readonly number[]
  readonly steps: readonly DragStep[]
}

export interface ClickPrediction {
  readonly mode: ClickModeName
  readonly prediction: 'exact' | 'server'
  readonly menu: MenuDefinition
  readonly before: WindowSnapshot
  readonly after: WindowSnapshot
  /** Sorted ascending. Empty items are included when a slot is emptied. */
  readonly changedSlots: readonly SlotPatch[]
  /** Post-state cursor for exact predictions. `null` for server-authoritative predictions. */
  readonly cursorItem: ItemStack | null
  readonly warnings: readonly string[]
  readonly drag?: DragPrediction
}

export interface MenuCapabilities {
  readonly menuType: string
  readonly slotCount: number
  readonly prediction: MenuPrediction
  readonly exactClick: boolean
  readonly exactQuickMove: boolean
  readonly exactSwap: boolean
  readonly exactClone: boolean
  readonly exactThrow: boolean
  readonly exactDrag: boolean
  readonly exactDoubleClick: boolean
  readonly exactComputedResults: boolean
  readonly exactHashedComponents: boolean
}
