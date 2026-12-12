import type { Codec, EncodedPacket } from '../codec/types.js'
import type {
  ClickPrediction,
  DragDistribution,
  DragMouse,
  MenuDefinition,
  PredictionMode,
} from '../menu/types.js'
import type { MutationRule } from '../mutation/types.js'
import type {
  GameMode,
  PendingAction,
  StatePatch,
} from '../state/types.js'

export type ActionKind =
  | 'click'
  | 'shiftClick'
  | 'swap'
  | 'clone'
  | 'drop'
  | 'drag'
  | 'doubleClick'
  | 'close'
  | 'raw'

export interface ActionWarning {
  readonly code: string
  readonly message: string
}

export interface PacketIntentMeta {
  readonly actionId: string
  readonly windowId: number
  readonly slot?: number
  readonly mode?: number
  readonly button?: number
  readonly stateId?: number
  readonly legacyAction?: number
  readonly dragPhase?: 'start' | 'add' | 'end'
  /** Virtual-time offset assigned by the mutation pipeline. */
  readonly dueAt?: number
  /** Rule responsible for this intent, when mutated. */
  readonly ruleId?: string
}

/** One serverbound packet an adapter should send. */
export interface PacketIntent {
  readonly direction: 'serverbound'
  readonly name: string
  readonly params: Record<string, unknown>
  readonly meta: PacketIntentMeta
  /** Predicted state caused by this specific packet, when it changes anything. */
  readonly expected?: StatePatch
}

export interface ActionPlan {
  readonly id: string
  readonly kind: ActionKind
  readonly intents: readonly PacketIntent[]
  readonly expected: StatePatch
  readonly requiresConfirmation: boolean
  readonly prediction: 'exact' | 'server'
  readonly warnings: readonly ActionWarning[]
  /** Rules already applied to this plan's intents by `mutations()`. */
  readonly mutationRules: readonly MutationRule[]
  /** The click prediction this plan was built from, when there is one. */
  readonly click: ClickPrediction | undefined
  readonly committed: boolean

  /** Applies the predicted state and registers confirmation. Idempotent. */
  commit(): PendingAction
  /** Removes this plan's pending action and restores the predicted state. */
  rollback(): PendingAction | undefined
  /** Encodes every intent without committing. */
  encode(codec: Codec): EncodedPacket[]
  /** Returns a new draft plan with additional mutation rules attached. */
  mutations(...rules: readonly MutationRule[]): ActionPlan
}

export interface ActionOptions {
  readonly prediction?: PredictionMode
  readonly menu?: MenuDefinition | string
  readonly gameMode?: GameMode
}

export interface ClickActionInput extends ActionOptions {
  readonly slot: number
  readonly button?: 'left' | 'right' | 0 | 1
}

export interface DropActionInput extends ActionOptions {
  readonly slot: number
  readonly amount?: 'one' | 'stack'
}

export interface DropCursorActionInput extends ActionOptions {
  readonly amount?: 'one' | 'stack'
}

export interface DragActionInput extends ActionOptions {
  readonly slots: readonly number[]
  readonly mouse?: DragMouse
  readonly distribution?: DragDistribution
}

export interface BeginDragActionInput extends ActionOptions {
  readonly mouse?: DragMouse
  readonly distribution?: DragDistribution
}

export interface CloseActionInput extends ActionOptions {
  /** Overrides the session's configured close behavior. */
  readonly closeAction?: 'packet_only' | 'outside_click_then_packet'
  /** Drop the carried stack with an outside click before closing. */
  readonly dropCursorFirst?: boolean
}

export interface RawActionInput extends ActionOptions {
  readonly name: string
  readonly params: Record<string, unknown>
  /**
   * `true` predicts a `window_click` from its params. A `StatePatch` supplies explicit expected
   * values. Omit for no prediction.
   */
  readonly predict?: boolean | StatePatch
}

export interface DragHandle {
  readonly mouse: DragMouse
  readonly distribution: DragDistribution
  readonly slots: readonly number[]
  readonly active: boolean
  addSlot(slot: number): this
  end(): ActionPlan
  cancel(): void
}

export type QueuedActionState =
  | 'queued'
  | 'dispatched'
  | 'settled'
  | 'rejected'
  | 'timeout'
  | 'cancelled'

export interface QueuedAction {
  readonly plan: ActionPlan
  readonly state: QueuedActionState
  readonly enqueuedAt: number
  readonly dispatchedAt?: number
  readonly settledAt?: number
  readonly action?: PendingAction
  readonly error?: unknown
}

export interface ActionQueueOptions {
  /** Actions allowed to await confirmation at once. Defaults to 1. */
  readonly maxInFlight?: number
  /** Maximum number of queued (not yet dispatched) plans. Defaults to 1024. */
  readonly maxQueue?: number
  /** Confirmation timeout. Defaults to 5000ms for legacy transactions, 2000ms otherwise. */
  readonly timeoutMs?: number
  /** Clock used for queue bookkeeping. No timers are created. */
  readonly now?: () => number
}

export interface ActionQueueEvents {
  /** The adapter should send the plan's intents. The plan is already committed. */
  dispatch: { readonly plan: ActionPlan; readonly entry: QueuedAction }
  settled: { readonly plan: ActionPlan; readonly entry: QueuedAction }
  rejected: { readonly plan: ActionPlan; readonly entry: QueuedAction; readonly reason?: string }
  timeout: { readonly plan: ActionPlan; readonly entry: QueuedAction; readonly error: unknown }
  drained: Record<string, never>
  error: { readonly plan?: ActionPlan; readonly error: unknown }
}

export type ActionQueueEventName = keyof ActionQueueEvents
export type ActionQueueEventListener<K extends ActionQueueEventName> = (
  payload: ActionQueueEvents[K],
) => void
