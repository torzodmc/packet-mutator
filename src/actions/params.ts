import { validatePacket } from '../codec/validation.js'
import type { ItemCodec } from '../item/item-codec.js'
import type { ComponentHasher, ItemStack } from '../item/types.js'
import type { SlotPatch, WindowSnapshot } from '../state/types.js'
import { PacketValidationError } from '../util/errors.js'
import { isInteger } from '../util/object.js'
import type { VersionProfile } from '../version/types.js'
import type { ActionWarning } from './types.js'

export const HASHED_SAFE_MODE_WARNING = 'HASHED_CLICK_SAFE_MODE'

export interface ClickPacketInput {
  readonly windowId: number
  readonly slot: number
  readonly button: number
  readonly mode: number
  /** State before the packet. Supplies legacy `item` values and the default stateId. */
  readonly before: WindowSnapshot
  /** Exact post-state diff. Omit for server-authoritative predictions and no-op drag steps. */
  readonly changedSlots?: readonly SlotPatch[]
  /** Post-state cursor. Omit to send the pre-state cursor unchanged (drag start/add steps). */
  readonly cursorItem?: ItemStack | null
  readonly legacyActionId?: number
  readonly hasher?: ComponentHasher
  /** Force the 1.21.5+ safe encoding even when a hasher is configured. */
  readonly safeHashedClick?: boolean
}

export interface ClickPacket {
  readonly params: Record<string, unknown>
  readonly warnings: readonly ActionWarning[]
}

/** The item a legacy click packet echoes for the clicked slot. */
export function legacyClickItem(
  profile: VersionProfile,
  before: WindowSnapshot,
  slot: number,
  mode: number,
): ItemStack | null {
  if (mode === 2 || mode === 4) return null
  if (slot === -999) return null
  if (mode === 1 && profile.features.quickMoveClickSendsEmptyItem) return null
  return before.slots[slot] ?? null
}

function hashedSafeMode(input: ClickPacketInput, profile: VersionProfile): boolean {
  if (!profile.features.hashedClick) return false
  return input.safeHashedClick === true || input.hasher === undefined
}

/**
 * Builds version-shaped `window_click` params and validates them.
 *
 * Modern packets carry the predicted `changedSlots`/`cursorItem`; legacy packets echo the clicked
 * slot's item and the next action number. On 1.21.5+ the default is the documented safe mode
 * (empty changedSlots, null cursorItem) unless a component hasher is available.
 */
export function buildClickParams(
  profile: VersionProfile,
  items: ItemCodec,
  input: ClickPacketInput,
): ClickPacket {
  const features = profile.features
  const params: Record<string, unknown> = {
    windowId: input.windowId,
    slot: input.slot,
    mouseButton: input.button,
    mode: input.mode,
  }

  if (features.stateId) {
    params.stateId = input.before.stateId ?? 0
  }
  if (features.actionId) {
    const action = input.legacyActionId ?? input.before.actionId ?? 0
    if (!isInteger(action) || action < 0 || action > 32767) {
      throw new PacketValidationError('legacy action number must be an integer 0-32767', {
        action,
      })
    }
    params.action = action
  }

  const warnings: ActionWarning[] = []

  if (features.changedSlots) {
    if (hashedSafeMode(input, profile)) {
      params.changedSlots = []
      params.cursorItem = null
      warnings.push({
        code: HASHED_SAFE_MODE_WARNING,
        message:
          '1.21.5+ click slots are component hashes; sending empty changedSlots and a null ' +
          'cursorItem because no ComponentHasher is configured',
      })
    } else {
      const hasher = input.hasher
      params.changedSlots = (input.changedSlots ?? []).map((entry) => ({
        location: entry.slot,
        item: items.toNotch(entry.item, {
          scope: 'click',
          ...(hasher === undefined ? {} : { hasher }),
        }),
      }))
      params.cursorItem = items.toNotch(
        input.cursorItem === undefined ? input.before.cursor : input.cursorItem,
        { scope: 'click', ...(hasher === undefined ? {} : { hasher }) },
      )
    }
  } else {
    params.item = items.toNotch(legacyClickItem(profile, input.before, input.slot, input.mode), {
      scope: 'full',
    })
  }

  validatePacket(
    profile,
    { direction: 'serverbound', name: profile.packets.click, params },
    { slotCount: input.before.slotCount },
  )

  return { params, warnings }
}
