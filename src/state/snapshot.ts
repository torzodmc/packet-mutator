import { cloneValue } from '../util/clone.js'
import { deepEqual } from '../util/deep-equal.js'
import { PacketValidationError } from '../util/errors.js'
import { fromJsonSafe, toJsonSafe } from '../util/json.js'
import { asArray, asRecord, isInteger } from '../util/object.js'
import { itemEqual } from '../item/equality.js'
import { normalizeItemStack } from '../item/normalize.js'
import type { ItemStack } from '../item/types.js'
import type { GameMode, WindowSnapshot, WindowSnapshotInput } from './types.js'

const GAME_MODES: readonly GameMode[] = ['survival', 'creative', 'adventure', 'spectator']

function fail(message: string, details?: Record<string, unknown>): never {
  throw new PacketValidationError(message, details)
}

function readInteger(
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

function readGameMode(value: unknown, path: string): GameMode {
  if (typeof value !== 'string' || !GAME_MODES.includes(value as GameMode)) {
    fail(`${path} must be one of ${GAME_MODES.join(', ')}`, { path, value })
  }
  return value as GameMode
}

/** Validates and fills defaults for a snapshot supplied by a caller. */
export function normalizeSnapshot(
  input: WindowSnapshotInput,
  defaults: { gameMode?: GameMode; revision?: number } = {},
): WindowSnapshot {
  const record = asRecord(input)
  if (!record) fail('window snapshot must be an object')

  const windowId = readInteger(record.windowId ?? 0, 'windowId', 0, 32767)
  const rawSlots = asArray(record.slots)
  if (record.slots !== undefined && !rawSlots) fail('slots must be an array')

  const defaultType = windowId === 0 ? 'minecraft:inventory' : 'minecraft:container'
  const type = record.type ?? defaultType
  if (typeof type !== 'string' || type.length === 0) {
    fail('type must be a non-empty string', { windowId })
  }

  const inferredSlotCount =
    rawSlots !== null ? rawSlots.length : windowId === 0 && record.slotCount === undefined ? 46 : 0
  const slotCount = readInteger(record.slotCount ?? inferredSlotCount, 'slotCount', 0, 1024)

  if (rawSlots && rawSlots.length > slotCount) {
    fail('slots has more entries than slotCount', {
      slotCount,
      slots: rawSlots.length,
    })
  }

  const slots: (ItemStack | null)[] = []
  for (let i = 0; i < slotCount; i += 1) {
    const entry = rawSlots?.[i]
    if (entry === undefined || entry === null) {
      slots.push(null)
      continue
    }
    slots.push(normalizeItemStack(entry, `slots[${i}]`))
  }

  const cursor =
    record.cursor === undefined || record.cursor === null
      ? null
      : normalizeItemStack(record.cursor, 'cursor')

  const gameMode =
    record.gameMode === undefined
      ? (defaults.gameMode ?? 'survival')
      : readGameMode(record.gameMode, 'gameMode')

  const revision =
    record.revision === undefined
      ? (defaults.revision ?? 0)
      : readInteger(record.revision, 'revision', 0, Number.MAX_SAFE_INTEGER)

  const stateId =
    record.stateId === undefined
      ? undefined
      : readInteger(record.stateId, 'stateId', -1, 2147483647)

  const actionId =
    record.actionId === undefined
      ? undefined
      : readInteger(record.actionId, 'actionId', 0, 32767)

  const selectedHotbar =
    record.selectedHotbar === undefined
      ? undefined
      : readInteger(record.selectedHotbar, 'selectedHotbar', 0, 8)

  return {
    windowId,
    type,
    ...(record.title === undefined ? {} : { title: cloneValue(record.title) }),
    slotCount,
    slots,
    cursor,
    ...(stateId === undefined ? {} : { stateId }),
    ...(actionId === undefined ? {} : { actionId }),
    gameMode,
    revision,
    ...(selectedHotbar === undefined ? {} : { selectedHotbar }),
  }
}

export function cloneSnapshot(snapshot: WindowSnapshot): WindowSnapshot {
  return cloneValue(snapshot) as WindowSnapshot
}

/** Compares everything except `revision` and the informational `name`/`raw` item fields. */
export function snapshotContentEqual(a: WindowSnapshot, b: WindowSnapshot): boolean {
  if (
    a.windowId !== b.windowId ||
    a.type !== b.type ||
    a.slotCount !== b.slotCount ||
    a.stateId !== b.stateId ||
    a.actionId !== b.actionId ||
    a.gameMode !== b.gameMode ||
    a.selectedHotbar !== b.selectedHotbar ||
    !deepEqual(a.title ?? null, b.title ?? null) ||
    !itemEqual(a.cursor, b.cursor)
  ) {
    return false
  }

  if (a.slots.length !== b.slots.length) return false
  for (let i = 0; i < a.slots.length; i += 1) {
    if (!itemEqual(a.slots[i] ?? null, b.slots[i] ?? null)) return false
  }
  return true
}

/** JSON-safe representation for journals and fixture files. */
export function serializeSnapshot(snapshot: WindowSnapshot): Record<string, unknown> {
  const safe = toJsonSafe(cloneSnapshot(snapshot))
  if (!asRecord(safe)) fail('serialized snapshot is not an object')
  return safe as Record<string, unknown>
}

export function deserializeSnapshot(value: unknown): WindowSnapshot {
  const plain = fromJsonSafe(value)
  const record = asRecord(plain)
  if (!record) fail('snapshot JSON must be an object')
  return normalizeSnapshot(record as unknown as WindowSnapshotInput)
}
