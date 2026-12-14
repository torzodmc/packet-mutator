import {
  createClickAction,
  createCloseAction,
  createDragAction,
  createDragHandle,
  createRawAction,
} from '../actions/session-actions.js'
import type {
  ActionOptions,
  ActionPlan,
  BeginDragActionInput,
  ClickActionInput,
  CloseActionInput,
  DragActionInput,
  DragHandle,
  DropActionInput,
  DropCursorActionInput,
  RawActionInput,
} from '../actions/types.js'
import { validatePacket } from '../codec/validation.js'
import type { PacketEnvelope } from '../codec/types.js'
import { createItemCodec } from '../item/item-codec.js'
import type { ItemCodec } from '../item/item-codec.js'
import type { ComponentHasher, ItemStack } from '../item/types.js'
import { getMenuCapabilities, menuForSnapshot } from '../menu/registry.js'
import type { MenuCapabilities, MenuDefinition, PredictionMode } from '../menu/types.js'
import { normalizePacketName } from '../version/profile.js'
import type { VersionProfile } from '../version/types.js'
import { cloneValue } from '../util/clone.js'
import { TypedEmitter } from '../util/emitter.js'
import {
  DesyncError,
  MutationLimitError,
  PacketValidationError,
  StateNotSyncedError,
} from '../util/errors.js'
import { isInteger } from '../util/object.js'
import {
  adoptActual,
  applyPatch,
  clonePatch,
  comparePatchOverlap,
  normalizePatch,
  patchIsEmpty,
} from './patch.js'
import {
  cloneSnapshot,
  deserializeSnapshot,
  normalizeSnapshot,
  serializeSnapshot,
  snapshotContentEqual,
} from './snapshot.js'
import type {
  ApplyResult,
  CloseAction,
  CommitActionInput,
  ConfirmationKind,
  DesyncInfo,
  GameMode,
  OnDesync,
  OutboundPacket,
  PendingAction,
  PendingStatus,
  SessionEventListener,
  SessionEvents,
  SessionOptions,
  StateChangeCause,
  StatePatch,
  WindowSnapshot,
  WindowSnapshotInput,
} from './types.js'
import {
  playerAreaStart,
  playerAreaToWindowSlot,
  playerInventoryToWindowSlot,
  resolveWindowSlotCount,
  resolveWindowType,
} from './window.js'

interface InternalWindow {
  state: WindowSnapshot
  server: WindowSnapshot
  awaitingContents: boolean
}

interface MutableWindowSnapshot {
  windowId: number
  type: string
  title?: unknown
  slotCount: number
  slots: (ItemStack | null)[]
  cursor: ItemStack | null
  stateId?: number
  actionId?: number
  gameMode: GameMode
  revision: number
  selectedHotbar?: number
}

function mutableSnapshot(snapshot: WindowSnapshot): MutableWindowSnapshot {
  return { ...snapshot, slots: [...snapshot.slots] }
}

interface PendingRecord {
  readonly base: PendingAction
  readonly expectedSlots: ReadonlySet<number>
  readonly expectedCursor: boolean
  readonly expectedHotbar: boolean
  readonly confirmedSlots: Set<number>
  confirmedCursor: boolean
  confirmedHotbar: boolean
}

interface Settlement {
  readonly record: PendingRecord
  readonly packet: PacketEnvelope | null
  readonly accepted: boolean
}

interface Rejection {
  readonly record: PendingRecord
  readonly packet: PacketEnvelope
  readonly reason: string
}

interface BufferedWindow {
  readonly items: readonly unknown[]
  readonly carriedItem?: unknown
  readonly stateId?: number
  readonly packet: PacketEnvelope
}

interface ApplyDraft {
  handled: boolean
  readonly name: string
  readonly settled: Settlement[]
  readonly rejected: Rejection[]
  desync?: DesyncInfo
  resync?: {
    readonly reason: SessionEvents['resync']['reason']
    readonly snapshot: WindowSnapshot
  }
  readonly replies: OutboundPacket[]
  readonly warnings: string[]
}

interface ReconcileInput {
  readonly packet: PacketEnvelope
  readonly actual: StatePatch
  readonly serverAfter: WindowSnapshot
}

interface ReconcileOutcome {
  readonly nextState: WindowSnapshot
  readonly settled: Settlement[]
  readonly desync?: DesyncInfo
}

const GAME_MODES: readonly GameMode[] = ['survival', 'creative', 'adventure', 'spectator']

function readInteger(value: unknown, path: string, min: number, max: number): number {
  if (!isInteger(value) || value < min || value > max) {
    throw new PacketValidationError(`${path} must be an integer between ${min} and ${max}`, {
      path,
      value,
      min,
      max,
    })
  }
  return value
}

function publicAction(record: PendingRecord, status: PendingStatus): PendingAction {
  return {
    ...record.base,
    expected: clonePatch(record.base.expected),
    status,
  }
}

function isFullyConfirmed(record: PendingRecord): boolean {
  for (const slot of record.expectedSlots) {
    if (!record.confirmedSlots.has(slot)) return false
  }
  // Vanilla does not echo a correct predicted cursor after an ordinary click.
  // Once every changed slot matches, acceptance of those slot updates also
  // accepts the click's cursor prediction. Cursor-only actions still need an
  // explicit update, and any explicit mismatch is rejected by reconcile().
  if (record.expectedCursor && !record.confirmedCursor && record.expectedSlots.size === 0) {
    return false
  }
  if (record.expectedHotbar && !record.confirmedHotbar) return false
  return true
}

function gameModeFrom(value: unknown): GameMode | undefined {
  if (!isInteger(value) || value < 0 || value > 3) return undefined
  return GAME_MODES[value]
}

/**
 * Tracks the client's view of one open container window and reconciles optimistic predictions
 * against clientbound inventory updates.
 *
 * The session is transport-agnostic: `apply()` consumes decoded clientbound packets and returns
 * any serverbound replies the adapter must send. Mutating methods are synchronous.
 */
export class Session {
  readonly profile: VersionProfile
  readonly items: ItemCodec

  private readonly emitter = new TypedEmitter<SessionEvents>()
  private readonly windows = new Map<number, InternalWindow>()
  private readonly buffered = new Map<number, BufferedWindow>()
  private readonly maxPendingActions: number
  private readonly onDesync: OnDesync
  private readonly strictConfirmation: boolean
  private readonly idPrefix: string
  private readonly hasher: ComponentHasher | undefined
  private readonly menuOption: MenuDefinition | string | undefined
  private readonly predictionDefault: PredictionMode
  private readonly closeActionDefault: CloseAction

  private currentId: number
  private revisionCounter: number
  private nextActionIdValue: number
  private actionCounter = 0
  private planCounter = 0
  private pendingRecords: PendingRecord[] = []
  private lastClosedWindow: { windowId: number; slotCount: number; inventoryStart: number } | null =
    null

  constructor(options: SessionOptions) {
    this.profile = options.profile
    this.maxPendingActions = options.maxPendingActions ?? 64
    this.onDesync = options.onDesync ?? 'emit'
    this.strictConfirmation = options.strictConfirmation ?? false
    this.idPrefix = options.idPrefix ?? 'action'
    this.hasher = options.hasher
    this.menuOption = options.menu
    this.predictionDefault = options.prediction ?? 'auto'
    this.closeActionDefault = options.closeAction ?? 'packet_only'

    this.items = createItemCodec(
      options.profile,
      options.hasher === undefined ? {} : { hasher: options.hasher },
    )

    const initial = normalizeSnapshot(options.window, {
      ...(options.gameMode === undefined ? {} : { gameMode: options.gameMode }),
      revision: 0,
    })
    this.currentId = initial.windowId
    this.revisionCounter = initial.revision
    this.nextActionIdValue = initial.actionId ?? 0
    this.windows.set(initial.windowId, {
      state: initial,
      server: cloneSnapshot(initial),
      awaitingContents: initial.slotCount === 0,
    })
  }

  // ---------------------------------------------------------------------------------------------
  // Public state
  // ---------------------------------------------------------------------------------------------

  get state(): WindowSnapshot {
    return cloneSnapshot(this.current.state)
  }

  get serverState(): WindowSnapshot {
    return cloneSnapshot(this.current.server)
  }

  get pending(): readonly PendingAction[] {
    return this.pendingRecords.map((record) => publicAction(record, 'pending'))
  }

  get revision(): number {
    return this.revisionCounter
  }

  get windowId(): number {
    return this.currentId
  }

  get awaitingContents(): boolean {
    return this.current.awaitingContents
  }

  get gameMode(): GameMode {
    return this.current.state.gameMode
  }

  /** Prediction capabilities for the currently open menu. */
  get capabilities(): MenuCapabilities {
    const resolution = menuForSnapshot(this.current.state, {
      profile: this.profile,
      ...(this.hasher === undefined ? {} : { hasher: this.hasher }),
    })
    return getMenuCapabilities(resolution.menu, {
      profile: this.profile,
      ...(this.hasher === undefined ? {} : { hasher: this.hasher }),
    })
  }

  get selectedHotbar(): number | undefined {
    return this.current.state.selectedHotbar
  }

  get stateId(): number | undefined {
    return this.current.state.stateId
  }

  get nextActionId(): number {
    return this.nextActionIdValue
  }

  get maxPending(): number {
    return this.maxPendingActions
  }

  /** Configured menu override used by semantic actions, if any. */
  get menu(): MenuDefinition | string | undefined {
    return this.menuOption
  }

  /** Default prediction mode for semantic actions. */
  get predictionMode(): PredictionMode {
    return this.predictionDefault
  }

  get closeAction(): CloseAction {
    return this.closeActionDefault
  }

  get componentHasher(): ComponentHasher | undefined {
    return this.hasher
  }

  /** Allocates a unique semantic plan id. Does not change window state. */
  allocatePlanId(): string {
    this.planCounter += 1
    return `${this.idPrefix}-plan-${this.planCounter}`
  }

  snapshot(): WindowSnapshot {
    return cloneSnapshot(this.current.state)
  }

  serialize(): Record<string, unknown> {
    return serializeSnapshot(this.current.state)
  }

  toJSON(): Record<string, unknown> {
    return this.serialize()
  }

  static deserialize(value: unknown): WindowSnapshot {
    return deserializeSnapshot(value)
  }

  // ---------------------------------------------------------------------------------------------
  // Events
  // ---------------------------------------------------------------------------------------------

  on<K extends keyof SessionEvents>(event: K, listener: SessionEventListener<K>): this {
    this.emitter.on(event, listener)
    return this
  }

  once<K extends keyof SessionEvents>(event: K, listener: SessionEventListener<K>): this {
    this.emitter.once(event, listener)
    return this
  }

  off<K extends keyof SessionEvents>(event: K, listener: SessionEventListener<K>): this {
    this.emitter.off(event, listener)
    return this
  }

  removeAllListeners(event?: keyof SessionEvents): this {
    this.emitter.removeAllListeners(event)
    return this
  }

  // ---------------------------------------------------------------------------------------------
  // Action tracking
  // ---------------------------------------------------------------------------------------------

  /** Allocates the next legacy action number (1–32767). Returns undefined on 1.17+. */
  allocateActionId(): number | undefined {
    if (!this.profile.features.actionId) return undefined
    this.nextActionIdValue = this.nextActionIdValue === 32767 ? 1 : this.nextActionIdValue + 1
    this.syncActionId()
    return this.nextActionIdValue
  }

  /**
   * Applies a predicted patch to the session state and registers it for confirmation.
   *
   * M4 builds semantic ActionPlans on top of this primitive. The patch values are absolute
   * post-action values, not incremental deltas.
   */
  commitAction(input: CommitActionInput): PendingAction {
    this.assertSynced()
    const expected = normalizePatch(input.expected, {
      slotCount: this.current.state.slotCount,
      path: 'expected',
    })

    let confirmation: ConfirmationKind
    if (input.requiresConfirmation === false) {
      confirmation = 'immediate'
    } else if (input.confirmation !== undefined && input.confirmation !== 'auto') {
      confirmation = input.confirmation
    } else if (input.legacyActionId !== undefined || this.profile.features.actionId) {
      confirmation = 'transaction'
    } else if (patchIsEmpty(expected)) {
      confirmation = 'immediate'
    } else {
      confirmation = 'update'
    }

    let legacyActionId = input.legacyActionId
    if (legacyActionId !== undefined) {
      readInteger(legacyActionId, 'legacyActionId', 0, 32767)
      if (!this.profile.features.actionId) {
        throw new PacketValidationError(
          `legacyActionId is not available on ${this.profile.version}`,
          { version: this.profile.version, legacyActionId },
        )
      }
    }

    if (this.strictConfirmation && confirmation !== 'immediate' && this.pendingRecords.length > 0) {
      throw new MutationLimitError('pendingActions', this.pendingRecords.length + 1, 1)
    }
    if (confirmation !== 'immediate' && this.pendingRecords.length >= this.maxPendingActions) {
      throw new MutationLimitError(
        'pendingActions',
        this.pendingRecords.length + 1,
        this.maxPendingActions,
      )
    }

    if (
      confirmation === 'transaction' &&
      legacyActionId === undefined &&
      this.profile.features.actionId
    ) {
      legacyActionId = this.allocateActionId()
    }
    if (legacyActionId !== undefined) {
      this.nextActionIdValue = legacyActionId
      this.syncActionId()
    }

    const nextState = applyPatch(this.current.state, expected)
    if (!snapshotContentEqual(this.current.state, nextState)) {
      this.commitWindowState(nextState, this.current.server, 'commit')
    }

    this.actionCounter += 1
    const id = `${this.idPrefix}-${this.actionCounter}`
    const base: PendingAction = {
      id,
      planId: input.planId ?? id,
      kind: input.kind ?? 'click',
      windowId: this.currentId,
      expected,
      confirmation,
      ...(legacyActionId === undefined ? {} : { legacyActionId }),
      createdAtRevision: this.revisionCounter,
      status: confirmation === 'immediate' ? 'settled' : 'pending',
    }

    if (confirmation === 'immediate') return base

    const record: PendingRecord = {
      base,
      expectedSlots: new Set((expected.slots ?? []).map((entry) => entry.slot)),
      expectedCursor: expected.cursor !== undefined,
      expectedHotbar: expected.selectedHotbar !== undefined,
      confirmedSlots: new Set(),
      confirmedCursor: false,
      confirmedHotbar: false,
    }
    this.pendingRecords.push(record)
    return publicAction(record, 'pending')
  }

  /** Removes pending actions. With `adoptServer`, the predicted state snaps back to the server. */
  abortPending(options: { adoptServer?: boolean } = {}): PendingAction[] {
    const aborted = this.pendingRecords.map((record) => publicAction(record, 'aborted'))
    this.pendingRecords = []

    if (options.adoptServer && !snapshotContentEqual(this.current.state, this.current.server)) {
      const nextState = cloneSnapshot(this.current.server)
      this.commitWindowState(nextState, this.current.server, 'rollback')
    }

    return aborted
  }

  /**
   * Removes one pending action and rebuilds the predicted state from the last server snapshot
   * plus the remaining pending actions, in their original order.
   */
  rollbackAction(actionId: string): PendingAction | undefined {
    const index = this.pendingRecords.findIndex((record) => record.base.id === actionId)
    if (index === -1) return undefined

    const [record] = this.pendingRecords.splice(index, 1)
    if (record === undefined) return undefined
    const aborted = publicAction(record, 'aborted')

    let nextState = cloneSnapshot(this.current.server)
    for (const remaining of this.pendingRecords) {
      nextState = applyPatch(nextState, remaining.base.expected)
    }
    if (!snapshotContentEqual(this.current.state, nextState)) {
      this.commitWindowState(nextState, this.current.server, 'rollback')
    }
    return aborted
  }

  // ---------------------------------------------------------------------------------------------
  // Semantic actions (M4)
  // ---------------------------------------------------------------------------------------------

  /** Normal left/right click. */
  click(input: ClickActionInput): ActionPlan {
    const button = input.button === 'right' ? 1 : input.button === 'left' ? 0 : (input.button ?? 0)
    return createClickAction(
      this,
      'click',
      { mode: 'pickup', slot: input.slot, button },
      input,
    )
  }

  shiftClick(slot: number, options: ActionOptions = {}): ActionPlan {
    return createClickAction(this, 'shiftClick', { mode: 'quickMove', slot, button: 0 }, options)
  }

  swapWithHotbar(slot: number, hotbarIndex: number, options: ActionOptions = {}): ActionPlan {
    return createClickAction(
      this,
      'swap',
      { mode: 'swap', slot, button: hotbarIndex },
      options,
    )
  }

  swapWithOffhand(slot: number, options: ActionOptions = {}): ActionPlan {
    return createClickAction(this, 'swap', { mode: 'swap', slot, button: 40 }, options)
  }

  /** Creative middle-click clone. */
  clone(slot: number, options: ActionOptions = {}): ActionPlan {
    return createClickAction(this, 'clone', { mode: 'clone', slot, button: 2 }, options)
  }

  /** Drops one item or the whole stack from a slot. */
  drop(input: DropActionInput): ActionPlan {
    return createClickAction(
      this,
      'drop',
      { mode: 'throw', slot: input.slot, button: input.amount === 'one' ? 0 : 1 },
      input,
    )
  }

  /** Drops the carried stack with an outside click. Left drops all, right drops one. */
  dropCursor(input: DropCursorActionInput = {}): ActionPlan {
    return createClickAction(
      this,
      'drop',
      { mode: 'pickup', slot: -999, button: input.amount === 'one' ? 1 : 0 },
      input,
    )
  }

  /** A complete drag, including start, one add per painted slot, and end. */
  drag(input: DragActionInput): ActionPlan {
    return createDragAction(this, input)
  }

  /** Lower-level drag builder. Add slots, then call `end()` to obtain the plan. */
  beginDrag(input: BeginDragActionInput = {}): DragHandle {
    return createDragHandle(this, input)
  }

  doubleClick(slot: number, options: ActionOptions = {}): ActionPlan {
    return createClickAction(this, 'doubleClick', { mode: 'pickupAll', slot, button: 0 }, options)
  }

  /** Closes the current container and returns to the player inventory on commit. */
  close(input: CloseActionInput = {}): ActionPlan {
    return createCloseAction(this, input)
  }

  /** Sends an arbitrary version-shaped packet with optional prediction. */
  sendRaw(input: RawActionInput): ActionPlan {
    return createRawAction(this, input)
  }

  // ---------------------------------------------------------------------------------------------
  // Packet application
  // ---------------------------------------------------------------------------------------------

  apply(packet: PacketEnvelope): ApplyResult {
    if (packet.direction !== 'clientbound') {
      throw new PacketValidationError('Session.apply only accepts clientbound packets', {
        direction: packet.direction,
        name: packet.name,
      })
    }

    const name = normalizePacketName(packet.name)
    const draft: ApplyDraft = {
      handled: false,
      name,
      settled: [],
      rejected: [],
      replies: [],
      warnings: [],
    }
    const beforeRevision = this.revisionCounter

    if (!this.profile.hasPacket(name, 'clientbound')) {
      this.emitter.emit('debug', {
        message: `Ignoring clientbound packet "${name}" which is not available on ${this.profile.version}`,
        packet,
      })
      return {
        handled: false,
        name,
        stateChanged: false,
        settled: [],
        rejected: [],
        replies: [],
        warnings: [],
      }
    }

    switch (name) {
      case 'open_window':
        this.handleOpenWindow(packet, draft)
        break
      case 'open_horse_window':
        this.handleOpenHorseWindow(packet, draft)
        break
      case 'window_items':
        this.handleWindowItems(packet, draft)
        break
      case 'set_slot':
        this.handleSetSlot(packet, draft)
        break
      case 'set_cursor_item':
        this.handleSetCursorItem(packet, draft)
        break
      case 'set_player_inventory':
        this.handleSetPlayerInventory(packet, draft)
        break
      case 'close_window':
        this.handleCloseWindow(packet, draft)
        break
      case 'transaction':
        this.handleTransaction(packet, draft)
        break
      case 'held_item_slot':
        this.handleHeldItemSlot(packet, draft)
        break
      case 'game_state_change':
        this.handleGameStateChange(packet, draft)
        break
      default:
        this.emitter.emit('debug', {
          message: `Ignoring non-inventory clientbound packet "${name}"`,
          packet,
        })
        break
    }

    for (const settlement of draft.settled) {
      this.emitter.emit('settled', {
        action: publicAction(settlement.record, 'settled'),
        packet: settlement.packet,
        accepted: settlement.accepted,
      })
    }

    for (const rejection of draft.rejected) {
      this.emitter.emit('rejected', {
        action: publicAction(rejection.record, 'rejected'),
        packet: rejection.packet,
        reason: rejection.reason,
      })
    }

    if (draft.desync) {
      this.emitter.emit('desync', draft.desync)
      if (this.onDesync === 'throw') {
        throw new DesyncError({
          actionId: draft.desync.action?.id,
          slots: draft.desync.slots,
          cursor: draft.desync.cursor,
          packet: draft.desync.packet?.name,
        })
      }
      if (this.onDesync === 'resync') {
        draft.resync = {
          reason: 'desync',
          snapshot: cloneSnapshot(this.current.state),
        }
      }
    }

    if (draft.resync) {
      this.emitter.emit('resync', {
        snapshot: cloneSnapshot(draft.resync.snapshot),
        reason: draft.resync.reason,
      })
    }

    return {
      handled: draft.handled,
      name,
      stateChanged: this.revisionCounter !== beforeRevision,
      settled: draft.settled.map((settlement) =>
        publicAction(settlement.record, 'settled'),
      ),
      rejected: draft.rejected.map((rejection) => publicAction(rejection.record, 'rejected')),
      ...(draft.desync === undefined ? {} : { desync: draft.desync }),
      ...(draft.resync === undefined ? {} : { resync: draft.resync }),
      replies: draft.replies,
      warnings: draft.warnings,
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Snapshot control
  // ---------------------------------------------------------------------------------------------

  resync(snapshot: WindowSnapshotInput): WindowSnapshot {
    const normalized = normalizeSnapshot(snapshot, {
      gameMode: this.current.state.gameMode,
      revision: this.revisionCounter,
    })
    return this.applyResync(normalized, 'manual')
  }

  /**
   * Drops all tracked state after a respawn or dimension change.
   *
   * Without an argument the session resets to a fresh 46-slot player inventory.
   */
  reset(window?: WindowSnapshotInput): WindowSnapshot {
    const current = this.current.state
    const input: WindowSnapshotInput =
      window ?? {
        windowId: 0,
        type: 'minecraft:inventory',
        slotCount: 46,
        slots: new Array(46).fill(null),
        cursor: null,
        ...(this.profile.features.actionId ? { actionId: this.nextActionIdValue } : {}),
        gameMode: current.gameMode,
        ...(current.selectedHotbar === undefined
          ? {}
          : { selectedHotbar: current.selectedHotbar }),
      }
    const normalized = normalizeSnapshot(input, {
      gameMode: current.gameMode,
      revision: this.revisionCounter,
    })
    return this.applyResync(normalized, 'server-reset')
  }

  // ---------------------------------------------------------------------------------------------
  // Internal helpers
  // ---------------------------------------------------------------------------------------------

  private applyResync(
    normalized: WindowSnapshot,
    reason: SessionEvents['resync']['reason'],
  ): WindowSnapshot {
    const before = cloneSnapshot(this.current.state)
    this.pendingRecords = []
    this.buffered.clear()
    this.lastClosedWindow = null
    this.currentId = normalized.windowId
    if (normalized.actionId !== undefined) this.nextActionIdValue = normalized.actionId

    this.revisionCounter += 1
    const state = { ...normalized, revision: this.revisionCounter }
    const server = { ...cloneSnapshot(normalized), revision: this.revisionCounter }
    this.windows.set(this.currentId, {
      state,
      server,
      awaitingContents: normalized.slotCount === 0,
    })

    this.emitter.emit('state', {
      before,
      after: cloneSnapshot(state),
      cause: 'resync',
    })
    this.emitter.emit('resync', {
      snapshot: cloneSnapshot(state),
      reason,
    })
    return cloneSnapshot(state)
  }

  private get current(): InternalWindow {
    const window = this.windows.get(this.currentId)
    if (!window) {
      throw new StateNotSyncedError(`window ${this.currentId} is missing from the session`)
    }
    return window
  }

  /** Throws `StateNotSyncedError` while the initial window contents are missing. */
  assertSynced(): void {
    if (this.current.awaitingContents) {
      throw new StateNotSyncedError(
        `window ${this.currentId} is waiting for its initial window_items`,
      )
    }
  }

  private commitWindowState(
    nextState: WindowSnapshot,
    nextServer: WindowSnapshot,
    cause: StateChangeCause,
  ): boolean {
    const window = this.current
    const predictedChanged = !snapshotContentEqual(window.state, nextState)
    const serverChanged = !snapshotContentEqual(window.server, nextServer)
    if (!predictedChanged && !serverChanged) return false

    const before = cloneSnapshot(window.state)
    this.revisionCounter += 1
    window.state = { ...nextState, revision: this.revisionCounter }
    window.server = { ...nextServer, revision: this.revisionCounter }

    if (predictedChanged) {
      this.emitter.emit('state', {
        before,
        after: cloneSnapshot(window.state),
        cause,
      })
    }
    return true
  }

  private replaceCurrentWindow(
    windowId: number,
    state: WindowSnapshot,
    server: WindowSnapshot,
    awaitingContents: boolean,
    cause: StateChangeCause,
  ): void {
    const before = cloneSnapshot(this.current.state)
    this.revisionCounter += 1
    const nextState = { ...state, revision: this.revisionCounter }
    const nextServer = { ...server, revision: this.revisionCounter }
    this.currentId = windowId
    this.windows.set(windowId, { state: nextState, server: nextServer, awaitingContents })

    this.emitter.emit('state', {
      before,
      after: cloneSnapshot(nextState),
      cause,
    })
  }

  private syncActionId(): void {
    const apply = (snapshot: WindowSnapshot): WindowSnapshot => ({
      ...snapshot,
      actionId: this.nextActionIdValue,
    })
    for (const [windowId, window] of this.windows) {
      this.windows.set(windowId, {
        ...window,
        state: apply(window.state),
        server: apply(window.server),
      })
    }
  }

  private updateStoredWindow(
    windowId: number,
    update: (window: InternalWindow) => InternalWindow | null,
  ): boolean {
    if (windowId === this.currentId) {
      const next = update(this.current)
      if (!next) return false
      return this.commitWindowState(next.state, next.server, 'server-update')
    }

    const window = this.windows.get(windowId)
    if (!window) return false
    const next = update(window)
    if (!next) return false

    const changed =
      !snapshotContentEqual(window.state, next.state) ||
      !snapshotContentEqual(window.server, next.server)
    if (!changed) {
      this.windows.set(windowId, next)
      return false
    }

    this.revisionCounter += 1
    this.windows.set(windowId, {
      state: { ...next.state, revision: this.revisionCounter },
      server: { ...next.server, revision: this.revisionCounter },
      awaitingContents: next.awaitingContents,
    })
    return true
  }

  private reconcile(input: ReconcileInput): ReconcileOutcome {
    const window = this.current
    const predicted = window.state
    const settled: Settlement[] = []

    let desync: DesyncInfo | undefined

    for (let index = 0; index < this.pendingRecords.length; index += 1) {
      const record = this.pendingRecords[index]
      if (!record) continue
      const comparison = comparePatchOverlap(record.base.expected, input.actual)
      if (!comparison.overlap) continue

      const mismatch =
        comparison.slots.length > 0 ||
        comparison.cursor !== undefined ||
        comparison.hotbar !== undefined
      if (mismatch) {
        desync = {
          action: publicAction(record, 'desynced'),
          packet: input.packet,
          expected: clonePatch(record.base.expected),
          actual: clonePatch(input.actual),
          slots: comparison.slots,
          ...(comparison.cursor === undefined ? {} : { cursor: comparison.cursor }),
          ...(comparison.hotbar === undefined ? {} : { hotbar: comparison.hotbar }),
        }
        break
      }

      for (const entry of record.base.expected.slots ?? []) {
        if (input.actual.slots?.some((actual) => actual.slot === entry.slot)) {
          record.confirmedSlots.add(entry.slot)
        }
      }
      if (record.expectedCursor && input.actual.cursor !== undefined) {
        record.confirmedCursor = true
      }
      if (record.expectedHotbar && input.actual.selectedHotbar !== undefined) {
        record.confirmedHotbar = true
      }
    }

    if (desync) {
      this.pendingRecords = []
      const nextState = cloneSnapshot(input.serverAfter)
      return {
        nextState: {
          ...nextState,
          actionId: this.nextActionIdValue,
          revision: predicted.revision,
        },
        settled,
        desync,
      }
    }

    for (let index = 0; index < this.pendingRecords.length; ) {
      const record = this.pendingRecords[index]
      if (!record) {
        this.pendingRecords.splice(index, 1)
        continue
      }
      if (record.expectedSlots.size > 0) {
        for (const slot of record.expectedSlots) {
          if (slot >= input.serverAfter.slotCount) {
            const expectedItem = record.base.expected.slots?.find(
              (entry) => entry.slot === slot,
            )?.item
            desync = {
              action: publicAction(record, 'desynced'),
              packet: input.packet,
              expected: clonePatch(record.base.expected),
              actual: clonePatch(input.actual),
              slots: [
                {
                  slot,
                  expected: expectedItem ?? null,
                  actual: null,
                },
              ],
            }
            break
          }
        }
      }
      if (desync) {
        this.pendingRecords = []
        return {
          nextState: {
            ...cloneSnapshot(input.serverAfter),
            actionId: this.nextActionIdValue,
            revision: predicted.revision,
          },
          settled,
          desync,
        }
      }

      if (record.base.confirmation !== 'transaction' && isFullyConfirmed(record)) {
        settled.push({ record, packet: input.packet, accepted: true })
        this.pendingRecords.splice(index, 1)
      } else {
        index += 1
      }
    }

    const protectedSlots = new Set<number>()
    let protectedCursor = false
    let protectedHotbar = false
    for (const record of this.pendingRecords) {
      for (const slot of record.expectedSlots) protectedSlots.add(slot)
      if (record.expectedCursor) protectedCursor = true
      if (record.expectedHotbar) protectedHotbar = true
    }

    let nextState = adoptActual(
      predicted,
      input.actual,
      protectedSlots,
      protectedCursor,
      protectedHotbar,
    )

    if (nextState.slots.length !== input.serverAfter.slotCount) {
      const slots = [...nextState.slots]
      slots.length = input.serverAfter.slotCount
      for (let index = 0; index < slots.length; index += 1) {
        if (slots[index] === undefined) slots[index] = null
      }
      nextState = { ...nextState, slotCount: input.serverAfter.slotCount, slots }
    }

    nextState = {
      ...nextState,
      windowId: input.serverAfter.windowId,
      type: input.serverAfter.type,
      ...(input.serverAfter.title === undefined ? {} : { title: input.serverAfter.title }),
      slotCount: input.serverAfter.slotCount,
      ...(input.serverAfter.stateId === undefined
        ? {}
        : { stateId: input.serverAfter.stateId }),
      gameMode: input.serverAfter.gameMode,
      ...(input.serverAfter.selectedHotbar === undefined
        ? {}
        : { selectedHotbar: input.serverAfter.selectedHotbar }),
      actionId: this.nextActionIdValue,
      revision: predicted.revision,
    }

    return {
      nextState,
      settled,
      ...(desync === undefined ? {} : { desync }),
    }
  }

  private buildServerContent(
    base: WindowSnapshot,
    windowId: number,
    items: readonly (ItemStack | null)[],
    carriedItem: ItemStack | null | undefined,
    stateId: number | undefined,
  ): WindowSnapshot {
    return normalizeSnapshot(
      {
        windowId,
        type: base.type,
        ...(base.title === undefined ? {} : { title: base.title }),
        slotCount: items.length,
        slots: items,
        cursor: carriedItem === undefined ? base.cursor : carriedItem,
        ...(stateId === undefined ? {} : { stateId }),
        actionId: this.nextActionIdValue,
        gameMode: base.gameMode,
        ...(base.selectedHotbar === undefined
          ? {}
          : { selectedHotbar: base.selectedHotbar }),
        revision: base.revision,
      },
      { revision: base.revision },
    )
  }

  private convertItems(itemsRaw: readonly unknown[], path = 'items'): (ItemStack | null)[] {
    return itemsRaw.map((raw, index) => {
      try {
        return this.items.fromNotch(raw)
      } catch (error) {
        throw new PacketValidationError(`Invalid item in ${path}[${index}]`, {
          path: `${path}[${index}]`,
          reason: error instanceof Error ? error.message : String(error),
        })
      }
    })
  }

  private ackTransaction(windowId: number, action: number): OutboundPacket {
    return {
      direction: 'serverbound',
      name: 'transaction',
      params: { windowId, action, accepted: true },
    }
  }

  private validateIncoming(name: string, packet: PacketEnvelope): void {
    validatePacket(this.profile, {
      direction: 'clientbound',
      name,
      params: packet.params,
    })
  }

  /** Reports a server update carrying an older state ID. The value is still adopted. */
  private noteStaleStateId(
    stateId: number | undefined,
    currentStateId: number | undefined,
    packet: PacketEnvelope,
    draft: ApplyDraft,
  ): boolean {
    if (stateId === undefined || currentStateId === undefined) return false
    if (stateId >= currentStateId) return false

    draft.warnings.push(`Server sent stale stateId ${stateId} (current ${currentStateId})`)
    this.emitter.emit('debug', {
      message: 'Server sent a stale stateId',
      packet,
      details: { stateId, current: currentStateId },
    })
    return true
  }

  // ---------------------------------------------------------------------------------------------
  // Clientbound handlers
  // ---------------------------------------------------------------------------------------------

  private handleOpenWindow(packet: PacketEnvelope, draft: ApplyDraft): void {
    this.validateIncoming('open_window', packet)
    const params = packet.params
    const windowId = readInteger(params.windowId, 'windowId', 0, 32767)
    const explicitSlotCount =
      isInteger(params.slotCount) && params.slotCount > 0 ? params.slotCount : undefined
    const type = resolveWindowType(
      this.profile,
      params.inventoryType,
      windowId,
      explicitSlotCount,
    )
    const slotCount =
      windowId === 0
        ? (explicitSlotCount ?? 46)
        : resolveWindowSlotCount(type, explicitSlotCount)

    this.openWindow(
      windowId,
      type,
      params.windowTitle,
      slotCount,
      packet,
      draft,
      'open-window',
    )
  }

  private handleOpenHorseWindow(packet: PacketEnvelope, draft: ApplyDraft): void {
    const windowId = readInteger(packet.params.windowId, 'windowId', 0, 32767)
    const storage = readInteger(packet.params.nbSlots, 'nbSlots', 0, 1024)
    this.openWindow(
      windowId,
      'minecraft:horse',
      'Horse',
      storage + 36,
      packet,
      draft,
      'open-window',
    )
  }

  private openWindow(
    windowId: number,
    type: string,
    title: unknown,
    slotCount: number,
    packet: PacketEnvelope,
    draft: ApplyDraft,
    resyncReason: SessionEvents['resync']['reason'],
  ): void {
    if (windowId === 0) {
      type = 'minecraft:inventory'
      slotCount = Math.max(slotCount, 46)
    }

    this.pendingRecords = []
    this.lastClosedWindow = null

    const base = normalizeSnapshot(
      {
        windowId,
        type,
        ...(title === undefined ? {} : { title }),
        slotCount,
        slots: new Array(slotCount).fill(null),
        cursor: null,
        actionId: this.nextActionIdValue,
        gameMode: this.current.state.gameMode,
        ...(this.current.state.selectedHotbar === undefined
          ? {}
          : { selectedHotbar: this.current.state.selectedHotbar }),
        revision: this.revisionCounter,
      },
      { revision: this.revisionCounter },
    )

    const buffered = this.buffered.get(windowId)
    this.buffered.delete(windowId)

    let state = base
    let server = cloneSnapshot(base)
    const awaitingContents = buffered === undefined

    if (buffered) {
      const items = this.convertItems(buffered.items)
      const carried =
        buffered.carriedItem === undefined
          ? base.cursor
          : this.items.fromNotch(buffered.carriedItem)
      server = this.buildServerContent(base, windowId, items, carried, buffered.stateId)
      state = cloneSnapshot(server)
    }

    draft.handled = true
    this.replaceCurrentWindow(windowId, state, server, awaitingContents, 'open-window')
    draft.resync = {
      reason: resyncReason,
      snapshot: cloneSnapshot(this.current.state),
    }
  }

  private handleWindowItems(packet: PacketEnvelope, draft: ApplyDraft): void {
    this.validateIncoming('window_items', packet)
    const params = packet.params
    const windowId = readInteger(params.windowId, 'windowId', 0, 32767)
    if (!Array.isArray(params.items)) {
      throw new PacketValidationError('window_items.items must be an array')
    }

    const items = this.convertItems(params.items)
    const carried =
      params.carriedItem === undefined
        ? undefined
        : this.items.fromNotch(params.carriedItem)
    const stateId =
      isInteger(params.stateId) && params.stateId >= 0 ? params.stateId : undefined

    draft.handled = true

    if (windowId === this.currentId) {
      const stale = this.noteStaleStateId(
        stateId,
        this.current.server.stateId,
        packet,
        draft,
      )
      const serverAfter = this.buildServerContent(
        this.current.server,
        windowId,
        items,
        carried,
        stateId ?? this.current.server.stateId,
      )
      const actual: StatePatch = {
        slots: serverAfter.slots.map((item, slot) => ({ slot, item })),
        ...(carried === undefined ? {} : { cursor: carried }),
      }
      const outcome = this.reconcile({ packet, actual, serverAfter })

      this.current.awaitingContents = false
      this.commitWindowState(outcome.nextState, serverAfter, 'server-update')
      draft.settled.push(...outcome.settled)
      if (outcome.desync) draft.desync = outcome.desync
      draft.resync = {
        reason: stale ? 'state-id' : 'window-items',
        snapshot: cloneSnapshot(this.current.state),
      }
      return
    }

    const stored = this.windows.get(windowId)
    if (stored) {
      const serverAfter = this.buildServerContent(stored.server, windowId, items, carried, stateId)
      this.updateStoredWindow(windowId, () => ({
        state: cloneSnapshot(serverAfter),
        server: serverAfter,
        awaitingContents: false,
      }))
      return
    }

    this.buffered.set(windowId, {
      items: params.items,
      ...(params.carriedItem === undefined ? {} : { carriedItem: params.carriedItem }),
      ...(stateId === undefined ? {} : { stateId }),
      packet,
    })

    if (this.lastClosedWindow && windowId === this.lastClosedWindow.windowId) {
      this.copyTrailingPlayerArea(items)
    }

    this.emitter.emit('debug', {
      message: `Buffered window_items for unknown window ${windowId}`,
      packet,
    })
  }

  private copyTrailingPlayerArea(items: readonly (ItemStack | null)[]): void {
    const closed = this.lastClosedWindow
    if (!closed) return
    if (items.length !== closed.slotCount) return

    this.updateStoredWindow(0, (window) => {
      const state = cloneSnapshot(window.state)
      const server = cloneSnapshot(window.server)
      const slots = [...state.slots]
      const serverSlots = [...server.slots]
      let changed = false

      for (let index = closed.inventoryStart; index < closed.inventoryStart + 36; index += 1) {
        if (index >= items.length) break
        const target = playerAreaToWindowSlot(index, closed.slotCount)
        if (target === undefined || target >= slots.length) continue
        const item = items[index] ?? null
        slots[target] = cloneValue(item)
        serverSlots[target] = cloneValue(item)
        changed = true
      }

      if (!changed) return null
      return {
        state: { ...state, slots },
        server: { ...server, slots: serverSlots },
        awaitingContents: window.awaitingContents,
      }
    })
  }

  private handleSetSlot(packet: PacketEnvelope, draft: ApplyDraft): void {
    this.validateIncoming('set_slot', packet)
    const params = packet.params
    const windowId = readInteger(params.windowId, 'windowId', -1, 32767)
    const slot = readInteger(params.slot, 'slot', -1, 32767)
    const item = this.items.fromNotch(params.item)
    const stateId =
      isInteger(params.stateId) && params.stateId >= 0 ? params.stateId : undefined

    draft.handled = true

    if (windowId === this.currentId) {
      const stale = this.noteStaleStateId(stateId, this.current.server.stateId, packet, draft)
      const serverAfter = mutableSnapshot(this.current.server)
      if (stateId !== undefined) serverAfter.stateId = stateId

      const actual: StatePatch =
        slot === -1
          ? { cursor: item }
          : { slots: [{ slot, item }] }

      if (slot >= 0 && slot >= serverAfter.slotCount) {
        draft.warnings.push(`Ignoring set_slot for out-of-range slot ${slot}`)
        this.emitter.emit('debug', {
          message: 'Ignoring set_slot for out-of-range slot',
          packet,
          details: { slot, slotCount: serverAfter.slotCount },
        })
        return
      }

      if (slot === -1) {
        serverAfter.cursor = cloneValue(item)
      } else {
        serverAfter.slots[slot] = cloneValue(item)
      }

      const outcome = this.reconcile({ packet, actual, serverAfter })
      this.commitWindowState(outcome.nextState, serverAfter, 'server-update')
      draft.settled.push(...outcome.settled)
      if (outcome.desync) draft.desync = outcome.desync
      if (stale) {
        draft.resync = {
          reason: 'state-id',
          snapshot: cloneSnapshot(this.current.state),
        }
      }
      return
    }

    if (this.windows.has(windowId)) {
      this.updateStoredWindow(windowId, (window) => {
        const state = mutableSnapshot(window.state)
        const server = mutableSnapshot(window.server)
        if (stateId !== undefined) {
          state.stateId = stateId
          server.stateId = stateId
        }
        if (slot === -1) {
          state.cursor = cloneValue(item)
          server.cursor = cloneValue(item)
        } else if (slot >= 0 && slot < state.slotCount) {
          state.slots[slot] = cloneValue(item)
          server.slots[slot] = cloneValue(item)
        } else {
          return null
        }
        return { state, server, awaitingContents: window.awaitingContents }
      })
      return
    }

    const closed = this.lastClosedWindow
    if (closed && windowId === closed.windowId && slot >= closed.inventoryStart) {
      const target = playerAreaToWindowSlot(slot, closed.slotCount)
      if (target !== undefined) {
        this.updateStoredWindow(0, (window) => {
          if (target >= window.state.slotCount) return null
          const state = cloneSnapshot(window.state)
          const server = cloneSnapshot(window.server)
          ;(state.slots as (ItemStack | null)[])[target] = cloneValue(item)
          ;(server.slots as (ItemStack | null)[])[target] = cloneValue(item)
          return { state, server, awaitingContents: window.awaitingContents }
        })
      }
      return
    }

    draft.warnings.push(`Ignoring set_slot for unknown window ${windowId}`)
    this.emitter.emit('debug', {
      message: 'Ignoring set_slot for unknown window',
      packet,
      details: { windowId, slot },
    })
  }

  private handleSetCursorItem(packet: PacketEnvelope, draft: ApplyDraft): void {
    this.validateIncoming('set_cursor_item', packet)
    const item = this.items.fromNotch(packet.params.contents)
    draft.handled = true

    const serverAfter = mutableSnapshot(this.current.server)
    serverAfter.cursor = cloneValue(item)
    const outcome = this.reconcile({ packet, actual: { cursor: item }, serverAfter })
    this.commitWindowState(outcome.nextState, serverAfter, 'server-update')
    draft.settled.push(...outcome.settled)
    if (outcome.desync) draft.desync = outcome.desync
  }

  private handleSetPlayerInventory(packet: PacketEnvelope, draft: ApplyDraft): void {
    if (!this.profile.hasPacket('set_player_inventory', 'clientbound')) {
      return
    }
    this.validateIncoming('set_player_inventory', packet)
    const slotId = readInteger(packet.params.slotId, 'slotId', 0, 40)
    const target = playerInventoryToWindowSlot(slotId)
    const item = this.items.fromNotch(packet.params.contents)
    draft.handled = true

    if (this.currentId === 0) {
      const serverAfter = mutableSnapshot(this.current.server)
      serverAfter.slots[target] = cloneValue(item)
      const outcome = this.reconcile({
        packet,
        actual: { slots: [{ slot: target, item }] },
        serverAfter,
      })
      this.commitWindowState(outcome.nextState, serverAfter, 'server-update')
      draft.settled.push(...outcome.settled)
      if (outcome.desync) draft.desync = outcome.desync
      return
    }

    this.updateStoredWindow(0, (window) => {
      if (target >= window.state.slotCount) return null
      const state = mutableSnapshot(window.state)
      const server = mutableSnapshot(window.server)
      state.slots[target] = cloneValue(item)
      server.slots[target] = cloneValue(item)
      return { state, server, awaitingContents: window.awaitingContents }
    })
  }

  private handleCloseWindow(packet: PacketEnvelope, draft: ApplyDraft): void {
    this.validateIncoming('close_window', packet)
    const windowId = readInteger(packet.params.windowId, 'windowId', 0, 32767)
    draft.handled = true

    if (windowId !== this.currentId) {
      const stored = this.windows.get(windowId)
      if (stored) {
        this.windows.delete(windowId)
        this.emitter.emit('debug', {
          message: `Removed stored window ${windowId} after close_window`,
          packet,
        })
      }
      return
    }

    if (windowId === 0) {
      this.emitter.emit('debug', {
        message: 'Ignoring close_window for the player inventory',
        packet,
      })
      return
    }

    const snapshot = this.closeCurrentWindowState()
    if (snapshot !== null) {
      draft.resync = { reason: 'close-window', snapshot }
    }
  }

  /**
   * Returns to the player inventory without waiting for a server `close_window`.
   * Used by `close()` plans; the server echo is idempotent afterwards.
   */
  closeWindowLocally(): WindowSnapshot {
    const snapshot = this.closeCurrentWindowState()
    if (snapshot === null) return this.state
    this.emitter.emit('resync', { snapshot: cloneSnapshot(snapshot), reason: 'close-window' })
    return snapshot
  }

  private closeCurrentWindowState(): WindowSnapshot | null {
    const windowId = this.currentId
    if (windowId === 0) return null

    const current = this.current.state
    const storedPlayer = this.windows.get(0)
    const base = storedPlayer
      ? cloneSnapshot(storedPlayer.state)
      : normalizeSnapshot(
          {
            windowId: 0,
            type: 'minecraft:inventory',
            slotCount: 46,
            slots: new Array(46).fill(null),
            cursor: null,
            actionId: this.nextActionIdValue,
            gameMode: current.gameMode,
            ...(current.selectedHotbar === undefined
              ? {}
              : { selectedHotbar: current.selectedHotbar }),
            revision: this.revisionCounter,
          },
          { revision: this.revisionCounter },
        )

    const slots = [...base.slots]
    const sourceStart = playerAreaStart(current.slotCount)
    for (let index = 0; index < 36; index += 1) {
      const source = current.slots[sourceStart + index] ?? null
      const target = 9 + index
      if (target < slots.length) slots[target] = cloneValue(source)
    }

    const playerState: WindowSnapshot = {
      ...base,
      slots,
      cursor: storedPlayer?.state.cursor ?? null,
      actionId: this.nextActionIdValue,
    }

    this.pendingRecords = []
    this.lastClosedWindow = {
      windowId,
      slotCount: current.slotCount,
      inventoryStart: sourceStart,
    }
    this.replaceCurrentWindow(
      0,
      playerState,
      cloneSnapshot(playerState),
      false,
      'close-window',
    )
    this.windows.delete(windowId)
    return cloneSnapshot(this.current.state)
  }

  private handleTransaction(packet: PacketEnvelope, draft: ApplyDraft): void {
    this.validateIncoming('transaction', packet)
    const params = packet.params
    const windowId = readInteger(params.windowId, 'windowId', -1, 32767)
    const action = readInteger(params.action, 'action', -32768, 32767)
    const accepted = params.accepted === true
    draft.handled = true

    let exactIndex = -1
    for (let index = 0; index < this.pendingRecords.length; index += 1) {
      const record = this.pendingRecords[index]
      if (
        record?.base.legacyActionId === action &&
        record.base.windowId === windowId
      ) {
        exactIndex = index
        break
      }
    }

    if (exactIndex === -1) {
      draft.replies.push(this.ackTransaction(windowId, action))
      draft.warnings.push(`Acknowledged unknown transaction ${windowId}/${action}`)
      this.emitter.emit('debug', {
        message: 'Acknowledged unknown transaction',
        packet,
        details: { windowId, action },
      })
      return
    }

    const earlier = this.pendingRecords.slice(0, exactIndex)
    const exact = this.pendingRecords[exactIndex]
    if (!exact) return

    for (const record of earlier) {
      this.pendingRecords.splice(this.pendingRecords.indexOf(record), 1)
      draft.settled.push({ record, packet: null, accepted: true })
      this.applyExpectedToServer(record)
    }

    this.pendingRecords.splice(this.pendingRecords.indexOf(exact), 1)

    if (accepted) {
      draft.settled.push({ record: exact, packet, accepted: true })
      this.applyExpectedToServer(exact)
      return
    }

    draft.rejected.push({
      record: exact,
      packet,
      reason: 'the server rejected the click transaction',
    })
    this.pendingRecords = this.pendingRecords.filter(
      (record) => record.base.windowId !== windowId,
    )
    const nextState = cloneSnapshot(this.current.server)
    this.commitWindowState(nextState, this.current.server, 'rollback')
  }

  private applyExpectedToServer(record: PendingRecord): void {
    const nextServer = applyPatch(this.current.server, record.base.expected)
    this.commitWindowState(this.current.state, nextServer, 'settle')
  }

  private handleHeldItemSlot(packet: PacketEnvelope, draft: ApplyDraft): void {
    this.validateIncoming('held_item_slot', packet)
    const slot = readInteger(packet.params.slot, 'slot', 0, 40)
    if (slot > 8) {
      draft.warnings.push(`Ignoring held_item_slot with non-hotbar slot ${slot}`)
      return
    }
    draft.handled = true

    if (this.current.state.selectedHotbar === slot) return

    const nextState = { ...this.current.state, selectedHotbar: slot }
    const nextServer = { ...this.current.server, selectedHotbar: slot }
    this.commitWindowState(nextState, nextServer, 'hotbar')

    const stored = this.windows.get(0)
    if (stored && this.currentId !== 0) {
      this.windows.set(0, {
        ...stored,
        state: { ...stored.state, selectedHotbar: slot },
        server: { ...stored.server, selectedHotbar: slot },
      })
    }
  }

  private handleGameStateChange(packet: PacketEnvelope, draft: ApplyDraft): void {
    const reason = packet.params.reason
    const isModeChange =
      reason === 'change_game_mode' || reason === 3 || reason === '3'
    if (!isModeChange) return

    const mode = gameModeFrom(packet.params.gameMode)
    if (!mode) {
      draft.warnings.push('Ignoring game_state_change with an invalid game mode')
      return
    }
    draft.handled = true
    if (this.current.state.gameMode === mode) return

    const nextState = { ...this.current.state, gameMode: mode }
    const nextServer = { ...this.current.server, gameMode: mode }
    this.commitWindowState(nextState, nextServer, 'game-mode')

    for (const [windowId, window] of this.windows) {
      if (windowId === this.currentId) continue
      this.windows.set(windowId, {
        ...window,
        state: { ...window.state, gameMode: mode },
        server: { ...window.server, gameMode: mode },
      })
    }
  }
}

export function createSession(options: SessionOptions): Session {
  return new Session(options)
}
