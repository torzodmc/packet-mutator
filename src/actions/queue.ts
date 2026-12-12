import type { Session } from '../state/session.js'
import type { PendingAction } from '../state/types.js'
import { TypedEmitter } from '../util/emitter.js'
import { ConfirmationTimeoutError, MutationLimitError } from '../util/errors.js'
import type {
  ActionPlan,
  ActionQueueEventListener,
  ActionQueueEvents,
  ActionQueueOptions,
  QueuedAction,
  QueuedActionState,
} from './types.js'

interface MutableEntry {
  readonly plan: ActionPlan
  state: QueuedActionState
  readonly enqueuedAt: number
  dispatchedAt?: number
  settledAt?: number
  action?: PendingAction
  error?: unknown
}

function snapshotOf(entry: MutableEntry): QueuedAction {
  return { ...entry }
}

/**
 * Adapter-facing action queue.
 *
 * Plans are committed and dispatched in FIFO order, at most `maxInFlight` awaiting confirmation
 * (one by default, so exact predictions and legacy action numbers stay consistent). A drag plan
 * counts as a single in-flight action despite containing several packets.
 *
 * The queue owns no timers: adapters call `checkTimeouts()` from their own scheduler and send
 * intents from the `dispatch` event.
 */
export class ActionQueue {
  readonly session: Session
  readonly maxInFlight: number
  readonly maxQueue: number
  readonly timeoutMs: number

  private readonly emitter = new TypedEmitter<ActionQueueEvents>()
  private readonly now: () => number
  private readonly waiting: MutableEntry[] = []
  private readonly inFlight = new Map<string, MutableEntry>()
  private readonly entries = new Map<string, MutableEntry>()
  private readonly onSettled: (payload: {
    readonly action: PendingAction
  }) => void
  private readonly onRejected: (payload: {
    readonly action: PendingAction
    readonly reason: string
  }) => void

  constructor(session: Session, options: ActionQueueOptions = {}) {
    this.session = session
    this.maxInFlight = options.maxInFlight ?? 1
    this.maxQueue = options.maxQueue ?? 1024
    this.timeoutMs = options.timeoutMs ?? (session.profile.features.transaction ? 5000 : 2000)
    this.now = options.now ?? Date.now
    if (!Number.isInteger(this.maxInFlight) || this.maxInFlight < 1) {
      throw new MutationLimitError('maxInFlight', this.maxInFlight, 1)
    }

    this.onSettled = ({ action }) => {
      this.finish(action.id, 'settled')
    }
    this.onRejected = ({ action, reason }) => {
      this.finish(action.id, 'rejected', reason)
    }
    session.on('settled', this.onSettled)
    session.on('rejected', this.onRejected)
  }

  on<K extends keyof ActionQueueEvents>(event: K, listener: ActionQueueEventListener<K>): this {
    this.emitter.on(event, listener)
    return this
  }

  off<K extends keyof ActionQueueEvents>(event: K, listener: ActionQueueEventListener<K>): this {
    this.emitter.off(event, listener)
    return this
  }

  get size(): number {
    return this.waiting.length
  }

  get inFlightCount(): number {
    return this.inFlight.size
  }

  get idle(): boolean {
    return this.waiting.length === 0 && this.inFlight.size === 0
  }

  get pending(): readonly QueuedAction[] {
    return [...this.waiting, ...this.inFlight.values()].map(snapshotOf)
  }

  /** Adds a plan to the queue. Dispatches immediately when a slot is free. */
  enqueue(plan: ActionPlan): QueuedAction {
    if (this.entries.has(plan.id)) {
      throw new MutationLimitError('duplicatePlan', 1, 0)
    }
    if (this.waiting.length >= this.maxQueue) {
      throw new MutationLimitError('queue', this.waiting.length + 1, this.maxQueue)
    }
    const entry: MutableEntry = {
      plan,
      state: 'queued',
      enqueuedAt: this.now(),
    }
    this.entries.set(plan.id, entry)
    this.waiting.push(entry)
    this.pump()
    return snapshotOf(entry)
  }

  /** Cancels a queued or in-flight plan. In-flight plans are rolled back. */
  cancel(planId: string): QueuedAction | undefined {
    const entry = this.entries.get(planId)
    if (!entry) return undefined
    if (entry.state === 'queued') {
      const index = this.waiting.indexOf(entry)
      if (index !== -1) this.waiting.splice(index, 1)
      entry.state = 'cancelled'
    } else if (entry.state === 'dispatched') {
      entry.state = 'cancelled'
      for (const [actionId, candidate] of this.inFlight) {
        if (candidate === entry) this.inFlight.delete(actionId)
      }
      entry.plan.rollback()
    } else {
      return snapshotOf(entry)
    }
    this.pump()
    return snapshotOf(entry)
  }

  /**
   * Rolls back and removes in-flight actions whose confirmation took longer than `timeoutMs`.
   * Returns the timed-out entries. Adapters decide when to call this.
   */
  checkTimeouts(now: number = this.now()): readonly QueuedAction[] {
    const expired: QueuedAction[] = []
    for (const [actionId, entry] of [...this.inFlight]) {
      if (entry.dispatchedAt === undefined || now - entry.dispatchedAt < this.timeoutMs) continue
      this.inFlight.delete(actionId)
      entry.state = 'timeout'
      entry.settledAt = now
      entry.error = new ConfirmationTimeoutError(entry.plan.id, this.timeoutMs)
      entry.plan.rollback()
      expired.push(snapshotOf(entry))
      this.emitter.emit('timeout', {
        plan: entry.plan,
        entry: snapshotOf(entry),
        error: entry.error,
      })
    }
    if (expired.length > 0) this.pump()
    return expired
  }

  /** Detaches the session listeners. Queued plans are left untouched. */
  dispose(): void {
    this.session.off('settled', this.onSettled)
    this.session.off('rejected', this.onRejected)
    this.emitter.removeAllListeners()
  }

  private finish(actionId: string, state: 'settled' | 'rejected', reason?: string): void {
    const entry = this.inFlight.get(actionId)
    if (!entry) return
    this.inFlight.delete(actionId)
    entry.state = state
    entry.settledAt = this.now()
    if (reason !== undefined) entry.error = reason
    const snapshot = snapshotOf(entry)
    if (state === 'settled') {
      this.emitter.emit('settled', { plan: entry.plan, entry: snapshot })
    } else {
      this.emitter.emit('rejected', { plan: entry.plan, entry: snapshot, ...(reason === undefined ? {} : { reason }) })
    }
    this.pump()
  }

  private pump(): void {
    let dispatched = false
    while (this.inFlight.size < this.maxInFlight && this.waiting.length > 0) {
      const entry = this.waiting.shift()
      if (!entry) break

      let action: PendingAction
      try {
        action = entry.plan.commit()
      } catch (error) {
        entry.state = 'cancelled'
        entry.error = error
        this.emitter.emit('error', { plan: entry.plan, error })
        continue
      }

      entry.action = action
      entry.state = 'dispatched'
      entry.dispatchedAt = this.now()
      dispatched = true

      if (action.status === 'pending') {
        this.inFlight.set(action.id, entry)
      }

      this.emitter.emit('dispatch', { plan: entry.plan, entry: snapshotOf(entry) })

      if (action.status !== 'pending') {
        entry.state = 'settled'
        entry.settledAt = this.now()
        this.emitter.emit('settled', { plan: entry.plan, entry: snapshotOf(entry) })
      }
    }
    if (dispatched && this.idle) {
      this.emitter.emit('drained', {})
    }
  }
}

export function createActionQueue(session: Session, options: ActionQueueOptions = {}): ActionQueue {
  return new ActionQueue(session, options)
}
