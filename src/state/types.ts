import type { PacketEnvelope } from '../codec/types.js'
import type { ComponentHasher, ItemStack } from '../item/types.js'
import type { MenuDefinition, PredictionMode } from '../menu/types.js'
import type { VersionProfile } from '../version/types.js'

/** How `close()` behaves on the wire. */
export type CloseAction = 'packet_only' | 'outside_click_then_packet'

export type GameMode = 'survival' | 'creative' | 'adventure' | 'spectator'

/** Canonical window state. Slot arrays are always exactly `slotCount` entries long. */
export interface WindowSnapshot {
  readonly windowId: number
  readonly type: string
  readonly title?: unknown
  readonly slotCount: number
  readonly slots: readonly (ItemStack | null)[]
  readonly cursor: ItemStack | null
  readonly stateId?: number
  readonly actionId?: number
  readonly gameMode: GameMode
  readonly revision: number
  readonly selectedHotbar?: number
}

/** Input accepted by `createSession` and `resync`. Missing fields get safe defaults. */
export interface WindowSnapshotInput {
  readonly windowId?: number
  readonly type?: string
  readonly title?: unknown
  readonly slotCount?: number
  readonly slots?: readonly (ItemStack | null | undefined)[]
  readonly cursor?: ItemStack | null
  readonly stateId?: number
  readonly actionId?: number
  readonly gameMode?: GameMode
  readonly revision?: number
  readonly selectedHotbar?: number
}

export interface SlotPatch {
  readonly slot: number
  readonly item: ItemStack | null
}

/**
 * A set of slot/cursor assignments.
 *
 * Patches are sparse: only fields present are applied. This is used both for a locally predicted
 * action ("expected") and for the fields contained in a clientbound update ("actual").
 */
export interface StatePatch {
  readonly slots?: readonly SlotPatch[]
  readonly cursor?: ItemStack | null
  readonly selectedHotbar?: number
}

export interface SlotMismatch {
  readonly slot: number
  readonly expected: ItemStack | null
  readonly actual: ItemStack | null
}

export interface CursorMismatch {
  readonly expected: ItemStack | null
  readonly actual: ItemStack | null
}

export interface HotbarMismatch {
  readonly expected: number
  readonly actual: number
}

export interface DesyncInfo {
  readonly action?: PendingAction
  readonly packet?: PacketEnvelope
  readonly expected: StatePatch
  readonly actual: StatePatch
  readonly slots: readonly SlotMismatch[]
  readonly cursor?: CursorMismatch
  readonly hotbar?: HotbarMismatch
}

export type PendingKind =
  | 'click'
  | 'shift-click'
  | 'swap'
  | 'clone'
  | 'drop'
  | 'drag'
  | 'double-click'
  | 'close'
  | 'raw'
  | 'custom'

export type PendingStatus = 'pending' | 'settled' | 'rejected' | 'desynced' | 'aborted'
export type ConfirmationKind = 'transaction' | 'update' | 'immediate'

export interface PendingAction {
  readonly id: string
  readonly planId: string
  readonly kind: PendingKind | string
  readonly windowId: number
  readonly expected: StatePatch
  readonly confirmation: ConfirmationKind
  readonly legacyActionId?: number
  readonly createdAtRevision: number
  readonly status: PendingStatus
}

export interface CommitActionInput {
  readonly expected: StatePatch
  readonly kind?: PendingKind | string
  readonly planId?: string
  /** Provide the exact action number written into the click packet. */
  readonly legacyActionId?: number
  /** Defaults are inferred from the version and whether the patch is empty. */
  readonly confirmation?: ConfirmationKind | 'auto'
  /** Set false for actions that intentionally produce no clientbound state update. */
  readonly requiresConfirmation?: boolean
}

export type ResyncReason =
  | 'open-window'
  | 'close-window'
  | 'window-items'
  | 'manual'
  | 'desync'
  | 'state-id'
  | 'server-reset'
  | 'unknown'

export type StateChangeCause =
  | 'initial'
  | 'server-update'
  | 'commit'
  | 'settle'
  | 'rollback'
  | 'resync'
  | 'open-window'
  | 'close-window'
  | 'hotbar'
  | 'game-mode'
  | 'action-id'
  | string

export type OnDesync = 'emit' | 'throw' | 'resync'

export interface SessionOptions {
  readonly profile: VersionProfile
  readonly window: WindowSnapshotInput
  readonly gameMode?: GameMode
  readonly maxPendingActions?: number
  readonly onDesync?: OnDesync
  /** Refuse to pipeline actions: at most one unconfirmed action may be pending. */
  readonly strictConfirmation?: boolean
  readonly idPrefix?: string
  readonly hasher?: ComponentHasher
  /** Explicit menu definition or registry id used by semantic actions. */
  readonly menu?: MenuDefinition | string
  /** Default prediction mode for semantic actions. Defaults to 'auto'. */
  readonly prediction?: PredictionMode
  /** Close behavior. Defaults to 'packet_only'. */
  readonly closeAction?: CloseAction
}

export interface OutboundPacket {
  readonly direction: 'serverbound'
  readonly name: string
  readonly params: Record<string, unknown>
}

export interface ApplyResult {
  readonly handled: boolean
  readonly name: string
  /** True when predicted or server state (including stateId) changed. */
  readonly stateChanged: boolean
  readonly settled: readonly PendingAction[]
  readonly rejected: readonly PendingAction[]
  readonly desync?: DesyncInfo
  readonly resync?: {
    readonly reason: ResyncReason
    readonly snapshot: WindowSnapshot
  }
  /** Serverbound packets the adapter must send (legacy transaction acknowledgements). */
  readonly replies: readonly OutboundPacket[]
  readonly warnings: readonly string[]
}

export interface SessionEvents {
  state: {
    readonly before: WindowSnapshot
    readonly after: WindowSnapshot
    readonly cause: StateChangeCause
  }
  settled: {
    readonly action: PendingAction
    readonly packet: PacketEnvelope | null
    readonly accepted: boolean
  }
  rejected: {
    readonly action: PendingAction
    readonly packet: PacketEnvelope
    readonly reason: string
  }
  desync: DesyncInfo
  resync: {
    readonly snapshot: WindowSnapshot
    readonly reason: ResyncReason
  }
  error: unknown
  debug: {
    readonly message: string
    readonly packet?: PacketEnvelope
    readonly details?: Record<string, unknown>
  }
}

export type SessionEventName = keyof SessionEvents
export type SessionEventListener<K extends SessionEventName> = (
  payload: SessionEvents[K],
) => void
