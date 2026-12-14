import { describe, expect, it } from 'vitest'

import {
  ConfirmationTimeoutError,
  MutationLimitError,
  createActionQueue,
} from '../../../src/index.js'
import type { ActionPlan, Session } from '../../../src/index.js'
import { confirmWindowItems, sessionFor, stone } from './helpers.js'

function setup(options: { maxInFlight?: number; maxQueue?: number; timeoutMs?: number } = {}) {
  let clock = 0
  const session = sessionFor('1.20.4', { entries: { 36: stone(5), 37: stone(4) } })
  const queue = createActionQueue(session, { ...options, now: () => clock })
  const dispatched: ActionPlan[] = []
  const settled: string[] = []
  queue.on('dispatch', ({ plan }) => dispatched.push(plan))
  queue.on('settled', ({ plan }) => settled.push(plan.id))
  return {
    session,
    queue,
    dispatched,
    settled,
    advance(ms: number): void {
      clock += ms
    },
  }
}

function settle(session: Session): void {
  session.apply(confirmWindowItems(session))
}

/** An exact raw click that explicitly requests pending confirmation. */
function pendingClick(session: Session, slot: number): ActionPlan {
  return session.sendRaw({
    name: 'window_click',
    predict: true,
    params: {
      windowId: session.windowId,
      slot,
      mouseButton: 0,
      mode: 0,
      stateId: session.stateId ?? 0,
      changedSlots: [],
      cursorItem: { present: false },
    },
  })
}

describe('action queue', () => {
  it('dispatches one plan at a time and waits for settlement', () => {
    const { session, queue, dispatched, settled } = setup()
    const first = pendingClick(session, 36)
    const second = pendingClick(session, 37)

    queue.enqueue(first)
    queue.enqueue(second)

    expect(dispatched.map((plan) => plan.id)).toEqual([first.id])
    expect(queue.inFlightCount).toBe(1)
    expect(queue.size).toBe(1)
    expect(session.state.slots[36]).toBeNull()
    expect(session.state.slots[37]).toEqual(stone(4))

    settle(session)
    expect(settled).toEqual([first.id])
    expect(dispatched.map((plan) => plan.id)).toEqual([first.id, second.id])
    expect(session.state.cursor).toEqual(stone(4))

    settle(session)
    expect(settled).toEqual([first.id, second.id])
    expect(queue.idle).toBe(true)
  })

  it('treats a multi-packet drag as one in-flight action', () => {
    const clock = 0
    const session = sessionFor('1.8.8', { cursor: stone(10) })
    const queue = createActionQueue(session, { now: () => clock })
    const batches: number[] = []
    queue.on('dispatch', ({ plan }) => batches.push(plan.intents.length))

    queue.enqueue(session.drag({ slots: [9, 10, 11], mouse: 'left' }))
    expect(batches).toEqual([5])
    expect(queue.inFlightCount).toBe(1)

    session.apply({
      direction: 'clientbound',
      name: 'transaction',
      params: { windowId: 0, action: 5, accepted: true },
    })
    expect(queue.idle).toBe(true)
  })

  it('does not hold up the queue for actions that need no confirmation', () => {
    const { session, queue, dispatched, settled } = setup()
    // Empty slot + empty cursor: an exact no-op with immediate confirmation.
    const noop = session.click({ slot: 20 })
    const next = pendingClick(session, 36)
    queue.enqueue(noop)
    queue.enqueue(next)

    expect(dispatched.map((plan) => plan.id)).toEqual([noop.id, next.id])
    expect(settled).toEqual([noop.id])
    expect(queue.inFlightCount).toBe(1)
  })

  it('times out unconfirmed actions and rolls them back', () => {
    const { session, queue, advance } = setup({ timeoutMs: 50 })
    const plan = pendingClick(session, 36)
    const timeouts: unknown[] = []
    queue.on('timeout', ({ error }) => timeouts.push(error))

    queue.enqueue(plan)
    expect(session.state.cursor).toEqual(stone(5))

    advance(49)
    expect(queue.checkTimeouts()).toEqual([])
    advance(1)
    const expired = queue.checkTimeouts()
    expect(expired).toHaveLength(1)
    expect(expired[0]?.state).toBe('timeout')
    expect(timeouts[0]).toBeInstanceOf(ConfirmationTimeoutError)
    expect(session.state.slots[36]).toEqual(stone(5))
    expect(session.state.cursor).toBeNull()
    expect(queue.idle).toBe(true)
  })

  it('continues with the next plan after a timeout', () => {
    const { session, queue, dispatched, advance } = setup({ timeoutMs: 10 })
    const first = pendingClick(session, 36)
    const second = pendingClick(session, 37)
    queue.enqueue(first)
    queue.enqueue(second)
    expect(dispatched).toHaveLength(1)

    advance(11)
    queue.checkTimeouts()
    expect(dispatched.map((plan) => plan.id)).toEqual([first.id, second.id])
  })

  it('rejects queue overflow and duplicate plans', () => {
    const { session, queue } = setup({ maxQueue: 1 })
    const first = pendingClick(session, 36)
    const second = pendingClick(session, 37)
    queue.enqueue(first)
    queue.enqueue(second)

    expect(() => queue.enqueue(pendingClick(session, 38))).toThrow(MutationLimitError)
    expect(() => queue.enqueue(second)).toThrow(MutationLimitError)
  })

  it('cancels queued plans and rolls back in-flight ones', () => {
    const { session, queue } = setup()
    const first = pendingClick(session, 36)
    const second = pendingClick(session, 37)
    queue.enqueue(first)
    queue.enqueue(second)

    expect(queue.cancel(second.id)?.state).toBe('cancelled')
    expect(queue.size).toBe(0)
    expect(queue.cancel(first.id)?.state).toBe('cancelled')
    expect(session.state.slots[36]).toEqual(stone(5))
    expect(queue.idle).toBe(true)
  })

  it('reports legacy transaction rejections and moves on', () => {
    const clock = 0
    const session = sessionFor('1.8.8', { entries: { 36: stone(5), 37: stone(4) } })
    const queue = createActionQueue(session, { now: () => clock })
    const dispatched: string[] = []
    const rejected: string[] = []
    queue.on('dispatch', ({ plan }) => dispatched.push(plan.id))
    queue.on('rejected', ({ plan, reason }) => rejected.push(`${plan.id}:${reason ?? ''}`))

    const first = session.click({ slot: 36 })
    const second = session.click({ slot: 37 })
    queue.enqueue(first)
    queue.enqueue(second)
    expect(dispatched).toEqual([first.id])

    session.apply({
      direction: 'clientbound',
      name: 'transaction',
      params: { windowId: 0, action: 1, accepted: false },
    })

    expect(rejected).toHaveLength(1)
    expect(rejected[0]).toContain(first.id)
    expect(dispatched).toEqual([first.id, second.id])
    // Rejection rolled the predicted pickup back.
    expect(session.state.slots[36]).toEqual(stone(5))
  })
})
