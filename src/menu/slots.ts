import { itemEqual } from '../item/equality.js'
import { cloneItemStack } from '../item/normalize.js'
import type { ItemStack } from '../item/types.js'
import type { VersionProfile } from '../version/types.js'
import { PacketValidationError } from '../util/errors.js'
import type {
  MenuDefinition,
  SlotContext,
  SlotDefinition,
  SlotKind,
  SlotRange,
} from './types.js'

function fail(message: string, details?: Record<string, unknown>): never {
  throw new PacketValidationError(message, details)
}

function localName(name: string): string {
  return name.startsWith('minecraft:') ? name.slice('minecraft:'.length) : name
}

/** Item max stack size, honouring an explicit override and the 1.20.5+ max_stack_size component. */
export function itemMaxStackSize(
  item: ItemStack,
  options: {
    readonly profile?: VersionProfile
    readonly maxStackSize?: (item: ItemStack) => number
  } = {},
): number {
  if (options.maxStackSize) {
    const value = options.maxStackSize(item)
    if (!Number.isInteger(value) || value < 1) {
      fail('maxStackSize() must return a positive integer', { value, itemId: item.itemId })
    }
    return value
  }

  const component = item.components?.added.find(
    (entry) => localName(entry.type) === 'max_stack_size',
  )
  if (typeof component?.data === 'number' && Number.isInteger(component.data) && component.data > 0) {
    return component.data
  }

  const fromProfile = options.profile?.itemStackSize(item.itemId)
  return fromProfile !== undefined && fromProfile > 0 ? fromProfile : 64
}

/** Vanilla ItemStack.matches without comparing counts. */
export function sameItemType(a: ItemStack, b: ItemStack): boolean {
  return itemEqual({ ...a, count: 1 }, { ...b, count: 1 })
}

/**
 * Returns a copy of `item` with a new count. `raw` is dropped because it describes the old wire
 * value; canonical fields are always authoritative.
 */
export function withCount(item: ItemStack, count: number): ItemStack | null {
  if (count <= 0) return null
  if (!Number.isInteger(count) || count > 255) {
    fail('item count must be an integer between 1 and 255', { count, itemId: item.itemId })
  }
  if (count === item.count) return cloneItemStack(item)
  const { raw: _raw, ...rest } = item
  return { ...rest, count }
}

export function cloneItem(item: ItemStack | null): ItemStack | null {
  return cloneItemStack(item)
}

export function slotDefinition(menu: MenuDefinition, slot: number): SlotDefinition {
  const definition = menu.slots[slot]
  if (!definition) {
    fail(`slot ${slot} is outside menu ${menu.id}`, {
      slot,
      slotCount: menu.slotCount,
      menu: menu.id,
    })
  }
  return definition
}

export function slotInRanges(slot: number, ranges: readonly SlotRange[]): boolean {
  return ranges.some((range) => slot >= range.start && slot <= range.end)
}

/** Inclusive range expansion in vanilla iteration order. */
export function expandRange(range: SlotRange, reverse = false): number[] {
  const slots: number[] = []
  if (range.end < range.start) return slots
  if (reverse) {
    for (let slot = range.end; slot >= range.start; slot -= 1) slots.push(slot)
  } else {
    for (let slot = range.start; slot <= range.end; slot += 1) slots.push(slot)
  }
  return slots
}

/** True when the slot is server-computed or changing it triggers a computed update. */
export function isComputedSlot(menu: MenuDefinition, slot: number): boolean {
  if (menu.computedSlots?.includes(slot)) return true
  const definition = menu.slots[slot]
  if (!definition) return false
  return (
    definition.kind === 'result' ||
    definition.kind === 'output' ||
    definition.onTake === 'consume-inputs'
  )
}

function armorSlotPosition(menu: MenuDefinition, slot: number): number {
  const armor = menu.armorSlots
  if (armor && armor.length > 0) {
    const index = armor.indexOf(slot)
    if (index >= 0) return index
  }
  // Player inventory armor slots are always 5..8 in vanilla.
  return slot - 5
}

function armorAccepts(
  menu: MenuDefinition,
  slot: number,
  item: ItemStack,
  profile: VersionProfile | undefined,
): boolean {
  const position = armorSlotPosition(menu, slot)
  const name = localName(item.name ?? profile?.itemName(item.itemId) ?? '')
  if (name.length === 0) return true

  switch (position) {
    case 0:
      return (
        name.endsWith('_helmet') ||
        name === 'carved_pumpkin' ||
        name === 'jack_o_lantern' ||
        name.endsWith('_head') ||
        name.endsWith('_skull')
      )
    case 1:
      return name.endsWith('_chestplate') || name === 'elytra'
    case 2:
      return name.endsWith('_leggings')
    case 3:
      return name.endsWith('_boots')
    default:
      return false
  }
}

const BEACON_PAYMENTS = new Set([
  'emerald',
  'diamond',
  'gold_ingot',
  'iron_ingot',
  'netherite_ingot',
])

function isBeaconPayment(item: ItemStack, profile: VersionProfile | undefined): boolean {
  const name = localName(item.name ?? profile?.itemName(item.itemId) ?? '')
  return BEACON_PAYMENTS.has(name)
}

export function defaultMayPlace(
  menu: MenuDefinition,
  slot: SlotDefinition,
  item: ItemStack | null,
  ctx: SlotContext,
): boolean {
  if (item === null) return false
  if (slot.mayPlace) return slot.mayPlace(item, ctx)
  switch (slot.kind) {
    case 'result':
    case 'output':
      return false
    case 'armor':
      return armorAccepts(menu, slot.index, item, ctx.profile)
    case 'beacon':
      return isBeaconPayment(item, ctx.profile)
    case 'normal':
    case 'crafting':
    case 'fuel':
    case 'ingredient':
    case 'offhand':
      return true
    default:
      return true
  }
}

export function defaultMayPickup(
  slot: SlotDefinition,
  item: ItemStack | null,
  ctx: SlotContext,
): boolean {
  if (item === null) return false
  if (slot.mayPickup) return slot.mayPickup(item, ctx)
  return true
}

export function maxStackForSlot(
  menu: MenuDefinition,
  slotIndex: number,
  item: ItemStack,
  ctx: SlotContext,
): number {
  const slot = slotDefinition(menu, slotIndex)
  const itemMax = ctx.maxStackSize(item)
  let limit = itemMax
  if (typeof slot.maxStack === 'number') {
    limit = Math.min(limit, slot.maxStack)
  } else if (typeof slot.maxStack === 'function') {
    const value = slot.maxStack(item, ctx)
    if (!Number.isInteger(value) || value < 0) {
      fail('slot maxStack() must return a non-negative integer', {
        value,
        slot: slotIndex,
      })
    }
    limit = Math.min(limit, value)
  }
  return Math.max(0, limit)
}

/** Validates that a menu is internally consistent and matches the supplied slot count. */
export function assertMenuLayout(menu: MenuDefinition, slotCount?: number): void {
  if (!Number.isInteger(menu.slotCount) || menu.slotCount < 0 || menu.slotCount > 1024) {
    fail('menu slotCount must be an integer between 0 and 1024', { menu: menu.id })
  }
  if (menu.slots.length !== menu.slotCount) {
    fail('menu slots length must match slotCount', {
      menu: menu.id,
      slotCount: menu.slotCount,
      slots: menu.slots.length,
    })
  }
  if (slotCount !== undefined && menu.slotCount !== slotCount) {
    fail('menu slotCount does not match the window snapshot', {
      menu: menu.id,
      menuSlotCount: menu.slotCount,
      slotCount,
    })
  }
  for (let index = 0; index < menu.slots.length; index += 1) {
    if (menu.slots[index]?.index !== index) {
      fail('menu slots must be ordered by index', { menu: menu.id, index })
    }
  }
}

export function isKind(value: unknown): value is SlotKind {
  return (
    value === 'normal' ||
    value === 'result' ||
    value === 'crafting' ||
    value === 'armor' ||
    value === 'fuel' ||
    value === 'ingredient' ||
    value === 'output' ||
    value === 'beacon' ||
    value === 'offhand'
  )
}
