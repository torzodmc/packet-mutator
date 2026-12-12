import { PacketValidationError } from '../util/errors.js'
import { asArray, asRecord, isInteger } from '../util/object.js'
import type { Direction, VersionProfile } from '../version/types.js'

export interface PacketValidationContext {
  /** Number of slots in the open window, when known. */
  slotCount?: number
  /** Diagnostic escape hatch; malformed packets are never validated strictly with this on. */
  allowUnknownFields?: boolean
}

export interface ValidatablePacket {
  readonly direction: Direction
  readonly name: string
  readonly params: Record<string, unknown>
}

function fail(message: string, details?: Record<string, unknown>): never {
  throw new PacketValidationError(message, details)
}

function requireRecord(value: unknown, path: string): Record<string, unknown> {
  const record = asRecord(value)
  if (!record) fail(`${path} must be an object`, { path })
  return record
}

function requireArray(value: unknown, path: string): unknown[] {
  const array = asArray(value)
  if (!array) fail(`${path} must be an array`, { path })
  return array
}

function requireInteger(
  value: unknown,
  path: string,
  min: number,
  max: number,
): number {
  if (!isInteger(value) || value < min || value > max) {
    fail(`${path} must be an integer between ${min} and ${max}`, { path, value, min, max })
  }
  return value
}

function requireBoolean(value: unknown, path: string): boolean {
  if (typeof value !== 'boolean') fail(`${path} must be a boolean`, { path })
  return value
}

function requireString(value: unknown, path: string): string {
  if (typeof value !== 'string') fail(`${path} must be a string`, { path })
  return value
}

function checkUnknownFields(
  record: Record<string, unknown>,
  allowed: readonly string[],
  packet: string,
  context: PacketValidationContext,
): void {
  if (context.allowUnknownFields) return
  const allowedSet = new Set(allowed)
  for (const key of Object.keys(record)) {
    if (!allowedSet.has(key)) {
      fail(`Unknown field "${key}" in ${packet}`, { packet, field: key, allowed })
    }
  }
}

function checkOnlyFields(
  record: Record<string, unknown>,
  allowed: readonly string[],
  path: string,
): void {
  for (const key of Object.keys(record)) {
    if (!allowed.includes(key)) {
      fail(`Unexpected field "${key}" in ${path}`, { path, field: key, allowed })
    }
  }
}

function checkWindowId(value: unknown, path: string, min = 0): number {
  return requireInteger(value, path, min, 255)
}

/** Validates a full (non-hashed) slot value for this version. */
export function validateFullSlot(
  profile: VersionProfile,
  value: unknown,
  path: string,
): void {
  const record = requireRecord(value, path)
  const encoding = profile.features.slotEncoding

  if (encoding === 'legacy') {
    const blockId = requireInteger(record.blockId, `${path}.blockId`, -1, 32767)
    if (blockId === -1) {
      checkOnlyFields(record, ['blockId'], path)
      return
    }
    requireInteger(record.itemCount, `${path}.itemCount`, 1, 255)
    requireInteger(record.itemDamage, `${path}.itemDamage`, 0, 32767)
    checkOnlyFields(record, ['blockId', 'itemCount', 'itemDamage', 'nbtData'], path)
    return
  }

  if (encoding === 'present') {
    const present = requireBoolean(record.present, `${path}.present`)
    if (!present) {
      checkOnlyFields(record, ['present'], path)
      return
    }
    requireInteger(record.itemId, `${path}.itemId`, 0, 1_000_000)
    requireInteger(record.itemCount, `${path}.itemCount`, 1, 255)
    checkOnlyFields(record, ['present', 'itemId', 'itemCount', 'nbtData'], path)
    return
  }

  const itemCount = requireInteger(record.itemCount, `${path}.itemCount`, 0, 255)
  if (itemCount === 0) {
    checkOnlyFields(record, ['itemCount'], path)
    return
  }

  requireInteger(record.itemId, `${path}.itemId`, 0, 1_000_000)
  const components = requireArray(record.components, `${path}.components`)
  const removed = requireArray(record.removeComponents, `${path}.removeComponents`)
  // node-minecraft-protocol's deserializer echoes these component counts; accept them so decoded
  // packets can be re-encoded, while every other unknown field stays rejected.
  checkOnlyFields(
    record,
    [
      'itemId',
      'itemCount',
      'components',
      'removeComponents',
      'addedComponentCount',
      'removedComponentCount',
    ],
    path,
  )
  if (record.addedComponentCount !== undefined) {
    requireInteger(record.addedComponentCount, `${path}.addedComponentCount`, 0, 1024)
  }
  if (record.removedComponentCount !== undefined) {
    requireInteger(record.removedComponentCount, `${path}.removedComponentCount`, 0, 1024)
  }

  for (let i = 0; i < components.length; i += 1) {
    const component = requireRecord(components[i], `${path}.components[${i}]`)
    requireString(component.type, `${path}.components[${i}].type`)
    if (Object.prototype.hasOwnProperty.call(component, 'hash')) {
      fail(`${path}.components[${i}] is a hashed component; full slots use data`, { path })
    }
    checkOnlyFields(component, ['type', 'data'], `${path}.components[${i}]`)
  }

  for (let i = 0; i < removed.length; i += 1) {
    const component = requireRecord(removed[i], `${path}.removeComponents[${i}]`)
    requireString(component.type, `${path}.removeComponents[${i}].type`)
    checkOnlyFields(component, ['type'], `${path}.removeComponents[${i}]`)
  }
}

/** Validates a 1.21.5+ hashed slot. `null` is the valid empty representation. */
export function validateHashedSlot(value: unknown, path: string): void {
  if (value === null) return
  const record = requireRecord(value, path)

  requireInteger(record.itemId, `${path}.itemId`, 0, 1_000_000)
  requireInteger(record.itemCount, `${path}.itemCount`, 1, 255)
  const components = requireArray(record.components, `${path}.components`)
  const removed = requireArray(record.removeComponents, `${path}.removeComponents`)
  checkOnlyFields(record, ['itemId', 'itemCount', 'components', 'removeComponents'], path)

  for (let i = 0; i < components.length; i += 1) {
    const component = requireRecord(components[i], `${path}.components[${i}]`)
    requireString(component.type, `${path}.components[${i}].type`)
    requireInteger(component.hash, `${path}.components[${i}].hash`, -2147483648, 2147483647)
    if (Object.prototype.hasOwnProperty.call(component, 'data')) {
      fail(`${path}.components[${i}] carries data; hashed slots use hash`, { path })
    }
    checkOnlyFields(component, ['type', 'hash'], `${path}.components[${i}]`)
  }

  for (let i = 0; i < removed.length; i += 1) {
    const component = requireRecord(removed[i], `${path}.removeComponents[${i}]`)
    requireString(component.type, `${path}.removeComponents[${i}].type`)
    checkOnlyFields(component, ['type'], `${path}.removeComponents[${i}]`)
  }
}

export function isEmptyFullSlot(profile: VersionProfile, value: unknown): boolean {
  const record = asRecord(value)
  if (!record) return false
  switch (profile.features.slotEncoding) {
    case 'legacy':
      return record.blockId === -1
    case 'present':
      return record.present === false
    case 'components':
      return record.itemCount === 0
  }
}

function validateChangedSlots(
  profile: VersionProfile,
  value: unknown,
  context: PacketValidationContext,
): void {
  const changed = requireArray(value, 'changedSlots')
  if (changed.length > 1024) {
    fail('changedSlots contains too many entries', { count: changed.length })
  }

  const seen = new Set<number>()
  for (let i = 0; i < changed.length; i += 1) {
    const entry = requireRecord(changed[i], `changedSlots[${i}]`)
    checkOnlyFields(entry, ['location', 'item'], `changedSlots[${i}]`)
    const location = requireInteger(entry.location, `changedSlots[${i}].location`, 0, 32767)
    if (context.slotCount !== undefined && location >= context.slotCount) {
      fail(`changedSlots[${i}].location is outside the window`, {
        location,
        slotCount: context.slotCount,
      })
    }
    if (seen.has(location)) {
      fail(`changedSlots contains duplicate location ${location}`, { location })
    }
    seen.add(location)

    if (profile.features.hashedClick) {
      validateHashedSlot(entry.item, `changedSlots[${i}].item`)
    } else {
      validateFullSlot(profile, entry.item, `changedSlots[${i}].item`)
    }
  }
}

function validateItemField(
  profile: VersionProfile,
  value: unknown,
  mode: number,
): void {
  validateFullSlot(profile, value, 'item')

  if (mode === 2 || mode === 4) {
    if (!isEmptyFullSlot(profile, value)) {
      fail('This click mode requires an empty item field', { mode, item: value })
    }
    return
  }

  if (mode === 1 && profile.features.quickMoveClickSendsEmptyItem) {
    if (!isEmptyFullSlot(profile, value)) {
      fail('Quick-move clicks on this version require an empty item field', { mode, item: value })
    }
  }
}

function validateModeAndButton(mode: number, button: number, slot: number): void {
  switch (mode) {
    case 0:
      if (button !== 0 && button !== 1) {
        fail('Pickup mode requires button 0 (left) or 1 (right)', { mode, button })
      }
      return
    case 1:
      if (button !== 0 && button !== 1) {
        fail('Quick-move mode requires button 0 (left) or 1 (right)', { mode, button })
      }
      if (slot < 0) fail('Quick-move mode requires a slot inside the window', { mode, slot })
      return
    case 2:
      if (!((button >= 0 && button <= 8) || button === 40)) {
        fail('Swap mode requires a hotbar button 0-8 or 40 (offhand)', { mode, button })
      }
      if (slot < 0) fail('Swap mode requires a slot inside the window', { mode, slot })
      return
    case 3:
      if (button !== 2) fail('Clone mode requires button 2', { mode, button })
      if (slot < 0) fail('Clone mode requires a slot inside the window', { mode, slot })
      return
    case 4:
      if (button !== 0 && button !== 1) {
        fail('Drop mode requires button 0 (one) or 1 (stack)', { mode, button })
      }
      if (slot < 0) fail('Drop mode requires a slot inside the window', { mode, slot })
      return
    case 5: {
      const start = button === 0 || button === 4 || button === 8
      const add = button === 1 || button === 5 || button === 9
      const end = button === 2 || button === 6 || button === 10
      if (!start && !add && !end) {
        fail('Drag mode button must be a start, add, or end button', { mode, button })
      }
      if ((start || end) && slot !== -999) {
        fail('Drag start and end packets must target slot -999', { mode, button, slot })
      }
      if (add && slot < 0) {
        fail('Drag add packets must target a real slot', { mode, button, slot })
      }
      return
    }
    case 6:
      if (button !== 0) fail('Double-click mode requires button 0', { mode, button })
      if (slot < 0) fail('Double-click mode requires a slot inside the window', { mode, slot })
      return
    default:
      fail('Click mode must be between 0 and 6', { mode })
  }
}

function validateClick(
  profile: VersionProfile,
  params: Record<string, unknown>,
  context: PacketValidationContext,
): void {
  const features = profile.features
  const allowed = ['windowId', 'slot', 'mouseButton', 'mode']
  if (features.stateId) allowed.push('stateId')
  if (features.actionId) allowed.push('action')
  if (features.changedSlots) allowed.push('changedSlots', 'cursorItem')
  else allowed.push('item')
  checkUnknownFields(params, allowed, 'window_click', context)

  checkWindowId(params.windowId, 'windowId')
  if (features.stateId) {
    requireInteger(params.stateId, 'stateId', -1, 2147483647)
  }
  if (features.actionId) {
    requireInteger(params.action, 'action', -32768, 32767)
  }

  const slot = requireInteger(params.slot, 'slot', -999, 32767)
  if (slot < 0 && slot !== -999) {
    fail('slot must be -999 or a non-negative slot index', { slot })
  }
  if (slot >= 0 && context.slotCount !== undefined && slot >= context.slotCount) {
    fail('slot is outside the window', { slot, slotCount: context.slotCount })
  }

  const mode = requireInteger(params.mode, 'mode', 0, 6)
  const button = requireInteger(params.mouseButton, 'mouseButton', -128, 127)
  validateModeAndButton(mode, button, slot)

  if (features.changedSlots) {
    validateChangedSlots(profile, params.changedSlots, context)
    if (features.hashedClick) {
      validateHashedSlot(params.cursorItem, 'cursorItem')
    } else {
      validateFullSlot(profile, params.cursorItem, 'cursorItem')
    }
  } else {
    validateItemField(profile, params.item, mode)
  }
}

function validateWindowItems(
  profile: VersionProfile,
  params: Record<string, unknown>,
  context: PacketValidationContext,
): void {
  const features = profile.features
  const allowed = ['windowId', 'items']
  if (features.stateId) allowed.push('stateId', 'carriedItem')
  checkUnknownFields(params, allowed, 'window_items', context)

  checkWindowId(params.windowId, 'windowId')
  if (features.stateId) {
    requireInteger(params.stateId, 'stateId', 0, 2147483647)
  }

  const items = requireArray(params.items, 'items')
  if (items.length > 1024) fail('window_items contains too many slots', { count: items.length })
  if (context.slotCount !== undefined && items.length !== context.slotCount) {
    fail('window_items slot count does not match the window', {
      count: items.length,
      slotCount: context.slotCount,
    })
  }
  for (let i = 0; i < items.length; i += 1) {
    validateFullSlot(profile, items[i], `items[${i}]`)
  }

  if (features.stateId) {
    validateFullSlot(profile, params.carriedItem, 'carriedItem')
  }
}

function validateSetSlot(
  profile: VersionProfile,
  params: Record<string, unknown>,
  context: PacketValidationContext,
): void {
  const allowed = ['windowId', 'slot', 'item']
  if (profile.features.stateId) allowed.push('stateId')
  checkUnknownFields(params, allowed, 'set_slot', context)

  requireInteger(params.windowId, 'windowId', -1, 255)
  if (profile.features.stateId) {
    requireInteger(params.stateId, 'stateId', 0, 2147483647)
  }
  const slot = requireInteger(params.slot, 'slot', -1, 32767)
  if (slot >= 0 && context.slotCount !== undefined && slot >= context.slotCount) {
    fail('set_slot slot is outside the window', { slot, slotCount: context.slotCount })
  }
  validateFullSlot(profile, params.item, 'item')
}

function validateTransaction(
  params: Record<string, unknown>,
  context: PacketValidationContext,
): void {
  checkUnknownFields(params, ['windowId', 'action', 'accepted'], 'transaction', context)
  requireInteger(params.windowId, 'windowId', -1, 127)
  requireInteger(params.action, 'action', -32768, 32767)
  requireBoolean(params.accepted, 'accepted')
}

function validateCloseWindow(
  params: Record<string, unknown>,
  context: PacketValidationContext,
): void {
  checkUnknownFields(params, ['windowId'], 'close_window', context)
  checkWindowId(params.windowId, 'windowId')
}

function validateHeldItemSlot(
  direction: Direction,
  params: Record<string, unknown>,
  context: PacketValidationContext,
): void {
  const field = direction === 'serverbound' ? 'slotId' : 'slot'
  checkUnknownFields(params, [field], 'held_item_slot', context)
  const slot = requireInteger(params[field], field, 0, 40)
  if (slot > 8 && slot !== 40) {
    fail('held_item_slot must be a hotbar index 0-8 or 40 (offhand)', { slot })
  }
}

function validateSetSlotState(
  params: Record<string, unknown>,
  context: PacketValidationContext,
): void {
  checkUnknownFields(params, ['slot_id', 'window_id', 'state'], 'set_slot_state', context)
  requireInteger(params.slot_id, 'slot_id', 0, 32767)
  requireInteger(params.window_id, 'window_id', 0, 255)
  requireBoolean(params.state, 'state')
}

function validateOpenWindow(
  profile: VersionProfile,
  params: Record<string, unknown>,
): void {
  checkWindowId(params.windowId, 'windowId')
  const inventoryType = params.inventoryType
  if (profile.protocolVersion < 477) {
    requireString(inventoryType, 'inventoryType')
    requireString(params.windowTitle, 'windowTitle')
    requireInteger(params.slotCount, 'slotCount', 0, 255)
  } else {
    if (typeof inventoryType !== 'number' && typeof inventoryType !== 'string') {
      fail('inventoryType must be a number or string', { inventoryType })
    }
    if (
      typeof params.windowTitle !== 'string' &&
      typeof params.windowTitle !== 'object'
    ) {
      fail('windowTitle must be a string or NBT object', { windowTitle: params.windowTitle })
    }
  }
}

export function validatePacket(
  profile: VersionProfile,
  packet: ValidatablePacket,
  context: PacketValidationContext = {},
): void {
  switch (packet.name) {
    case 'window_click':
      validateClick(profile, packet.params, context)
      return
    case 'window_items':
      validateWindowItems(profile, packet.params, context)
      return
    case 'set_slot':
      validateSetSlot(profile, packet.params, context)
      return
    case 'set_cursor_item': {
      checkUnknownFields(packet.params, ['contents'], 'set_cursor_item', context)
      validateFullSlot(profile, packet.params.contents, 'contents')
      return
    }
    case 'transaction':
      validateTransaction(packet.params, context)
      return
    case 'close_window':
      validateCloseWindow(packet.params, context)
      return
    case 'held_item_slot':
      validateHeldItemSlot(packet.direction, packet.params, context)
      return
    case 'set_creative_slot': {
      checkUnknownFields(packet.params, ['slot', 'item'], 'set_creative_slot', context)
      requireInteger(packet.params.slot, 'slot', 0, 32767)
      validateFullSlot(profile, packet.params.item, 'item')
      return
    }
    case 'set_player_inventory': {
      checkUnknownFields(packet.params, ['slotId', 'contents'], 'set_player_inventory', context)
      requireInteger(packet.params.slotId, 'slotId', 0, 40)
      validateFullSlot(profile, packet.params.contents, 'contents')
      return
    }
    case 'set_slot_state':
      validateSetSlotState(packet.params, context)
      return
    case 'open_window':
      validateOpenWindow(profile, packet.params)
      return
    default:
      return
  }
}
