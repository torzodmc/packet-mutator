import { createItemCodec } from '../item/item-codec.js'
import { itemEqual } from '../item/equality.js'
import type { ItemStack } from '../item/types.js'
import { menuForSnapshot, resolveMenuDefinition } from '../menu/registry.js'
import type { MenuDefinition } from '../menu/types.js'
import type { WindowSnapshot } from '../state/types.js'
import { isInteger } from '../util/object.js'
import type { VersionProfile } from '../version/types.js'
import { createAuditReport, makeFinding } from './types.js'
import type { AuditOptions, AuditReport, Finding } from './types.js'

export interface WindowAuditInput extends AuditOptions {
  readonly profile: VersionProfile
  readonly window: WindowSnapshot
  readonly menu?: MenuDefinition | string
  /** Earlier snapshot used for state-id regression checks. */
  readonly previous?: WindowSnapshot
  /** Expected cursor, for example from a pending prediction. */
  readonly expectedCursor?: ItemStack | null
}

function auditItem(
  profile: VersionProfile,
  codec: ReturnType<typeof createItemCodec>,
  item: ItemStack,
  path: string,
  findings: Finding[],
): void {
  if (!isInteger(item.itemId) || item.itemId < 0) {
    findings.push(makeFinding('UNKNOWN_ITEM_ID', 'error', 'item id must be non-negative', { path }))
  } else if (profile.itemName(item.itemId) === undefined) {
    findings.push(
      makeFinding('UNKNOWN_ITEM_ID', 'error', `item id ${item.itemId} is not in the registry`, {
        path,
        actual: item.itemId,
      }),
    )
  }

  const hasExtraData = item.nbt !== undefined || (item.components?.added.length ?? 0) > 0
  if (item.count === 0) {
    if (hasExtraData) {
      findings.push(
        makeFinding('EMPTY_ITEM_WITH_DATA', 'warn', 'empty item carries NBT or components', { path }),
      )
    }
    findings.push(makeFinding('ITEM_COUNT_OUT_OF_RANGE', 'error', 'item count is zero', { path }))
    return
  }
  const max = codec.maxStackSize(item)
  if (!isInteger(item.count) || item.count < 1 || item.count > max) {
    findings.push(
      makeFinding('ITEM_COUNT_OUT_OF_RANGE', 'error', `item count must be 1-${max}`, {
        path,
        actual: item.count,
        expected: max,
      }),
    )
  }

  const components = item.components
  if (components) {
    for (const component of components.added) {
      if (typeof component.type !== 'string' || component.type.length === 0) {
        findings.push(makeFinding('INVALID_COMPONENT', 'error', 'component type is missing', { path }))
        continue
      }
      if (component.data === undefined && component.hash === undefined) {
        findings.push(
          makeFinding('INVALID_COMPONENT', 'error', 'component has neither data nor a hash', {
            path,
            actual: component.type,
          }),
        )
      }
      if (profile.features.hashedClick && component.data !== undefined && component.hash === undefined) {
        findings.push(
          makeFinding(
            'HASHED_SLOT_REQUIRED',
            'info',
            'click packets on this version require component hashes',
            { path, actual: component.type },
          ),
        )
      }
    }
    for (const type of components.removed) {
      if (typeof type !== 'string' || type.length === 0) {
        findings.push(
          makeFinding('INVALID_COMPONENT', 'error', 'removed component type is invalid', { path }),
        )
      }
    }
  }
}

/** Pure structural audit of a window snapshot and its menu layout. */
export function auditWindow(input: WindowAuditInput): AuditReport {
  const { profile, window } = input
  const findings: Finding[] = []
  const codec = createItemCodec(profile)
  const resolution =
    typeof input.menu === 'string'
      ? resolveMenuDefinition(input.menu, { profile, slotCount: window.slotCount })
      : input.menu !== undefined
        ? { menu: input.menu, warnings: [] }
        : menuForSnapshot(window, { profile })

  for (const warning of resolution.warnings) {
    const code = warning.split(':')[0] ?? 'UNKNOWN_MENU_LAYOUT'
    findings.push(makeFinding(code, 'warn', warning))
  }

  if (window.slots.length !== window.slotCount) {
    findings.push(
      makeFinding(
        'WINDOW_SLOT_COUNT_MISMATCH',
        'error',
        `snapshot has ${window.slots.length} slots but slotCount is ${window.slotCount}`,
        { expected: window.slotCount, actual: window.slots.length },
      ),
    )
  }

  const ranges = [
    ['inventoryRange', resolution.menu.inventoryRange],
    ['hotbarRange', resolution.menu.hotbarRange],
  ] as const
  const occupied = new Set<number>()
  for (const [name, range] of ranges) {
    const empty = range.end < range.start
    if (empty) continue
    if (range.start < 0 || range.end >= window.slotCount || range.end < range.start) {
      findings.push(
        makeFinding('INVENTORY_RANGE_INVALID', 'error', `${name} is outside the window`, {
          path: name,
          actual: range,
        }),
      )
      continue
    }
    for (let slot = range.start; slot <= range.end; slot += 1) {
      if (occupied.has(slot)) {
        findings.push(
          makeFinding('INVENTORY_RANGE_INVALID', 'error', `${name} overlaps another player range`, {
            path: name,
            actual: slot,
          }),
        )
        break
      }
      occupied.add(slot)
    }
  }

  if (
    window.selectedHotbar !== undefined &&
    (window.selectedHotbar < 0 || window.selectedHotbar > 8)
  ) {
    findings.push(
      makeFinding('SLOT_INDEX_OUT_OF_RANGE', 'error', 'selected hotbar slot must be 0-8', {
        actual: window.selectedHotbar,
      }),
    )
  }

  window.slots.forEach((item, index) => {
    if (item) auditItem(profile, codec, item, `slots[${index}]`, findings)
  })
  if (window.cursor) auditItem(profile, codec, window.cursor, 'cursor', findings)

  if (
    input.previous?.stateId !== undefined &&
    window.stateId !== undefined &&
    window.stateId < input.previous.stateId
  ) {
    findings.push(
      makeFinding('STATE_ID_REGRESSION', 'warn', 'state id went backwards', {
        expected: input.previous.stateId,
        actual: window.stateId,
      }),
    )
  }

  if (input.expectedCursor !== undefined && !itemEqual(input.expectedCursor, window.cursor)) {
    findings.push(
      makeFinding('CURSOR_MISMATCH', 'warn', 'cursor differs from the expected value', {
        expected: input.expectedCursor,
        actual: window.cursor,
      }),
    )
  }

  return createAuditReport(findings, input)
}
