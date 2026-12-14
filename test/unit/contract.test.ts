import { describe, expect, it } from 'vitest'

import {
  CLICK_CONTRACT,
  PacketValidationError,
  toCanonicalItem,
  toClickInput,
  toClickIntent,
} from '../../src/index.js'
import { sessionFor, stone } from './actions/helpers.js'

const options = { sessionId: 'session-1', at: 1_000 }

describe('suite/1 click adapter', () => {
  it('emits an exact click intent that round-trips back to click input', () => {
    const session = sessionFor('1.21.4', { entries: { 36: stone(5) }, stateId: 7 })
    const plan = session.click({ slot: 36 })
    const intent = toClickIntent(plan, options)

    expect(intent.v).toBe(CLICK_CONTRACT)
    expect(intent).toMatchObject({
      sessionId: 'session-1',
      id: plan.id,
      at: 1_000,
      windowId: 0,
      slot: 36,
      mode: 0,
      button: 0,
      stateId: 7,
      prediction: {
        kind: 'exact',
        changedSlots: [{ slot: 36, item: null }],
        cursorItem: { v: 'suite.item/1', itemId: 1, count: 5 },
        basis: 'simulated',
        warnings: [],
      },
      requireSettlement: false,
    })
    expect(intent.actionId).toBeUndefined()

    expect(toClickInput(intent)).toEqual({ slot: 36, button: 0, prediction: 'exact' })
    const rebuilt = session.click(toClickInput(intent))
    expect(rebuilt.prediction).toBe('exact')
    expect(rebuilt.intents[0]?.params).toMatchObject({ slot: 36, mouseButton: 0, mode: 0 })
  })

  it('emits the documented safe prediction for server-authoritative plans', () => {
    const session = sessionFor('1.21.4', { entries: { 36: stone(5) }, stateId: 7 })
    const plan = session.click({ slot: 36, prediction: 'server' })
    const intent = toClickIntent(plan, options)

    expect(intent.prediction).toEqual({
      kind: 'safe',
      changedSlots: [],
      cursorItem: null,
      basis: 'none',
      warnings: [],
    })
    expect(toClickInput(intent)).toEqual({ slot: 36, button: 0, prediction: 'server' })
  })

  it('keeps component data and hashes in canonical items', () => {
    const item = toCanonicalItem({
      itemId: 1,
      count: 1,
      components: {
        added: [
          { type: 'minecraft:custom_name', data: { text: 'Vault Key' } },
          { type: 'minecraft:damage', hash: -1 },
        ],
        removed: ['minecraft:custom_data'],
      },
    })

    expect(item).toEqual({
      v: 'suite.item/1',
      itemId: 1,
      count: 1,
      components: {
        added: [
          { type: 'minecraft:custom_name', data: { text: 'Vault Key' } },
          { type: 'minecraft:damage', hash: 'ffffffff' },
        ],
        removed: ['minecraft:custom_data'],
      },
    })
    expect(toCanonicalItem({ itemId: 0, count: 1 })).toBeNull()
  })

  it('rejects plans that are not a single click packet', () => {
    const session = sessionFor('1.21.4', {
      entries: { 36: stone(5), 37: stone(2) },
      cursor: stone(3),
    })
    const drag = session.drag({ slots: [36, 37] })
    expect(() => toClickIntent(drag, options)).toThrow(/exactly one packet/)
  })

  it('cannot rebuild non-pickup or unsendable intents', () => {
    const session = sessionFor('1.21.4', { entries: { 36: stone(5), 37: stone(2) } })
    const quickMove = toClickIntent(session.shiftClick(36), options)
    expect(quickMove.mode).toBe(1)
    expect(() => toClickInput(quickMove)).toThrow(/mode 1/)

    const pickup = session.click({ slot: 36 })
    const safe = toClickIntent(pickup, options)
    expect(() =>
      toClickInput({
        ...safe,
        prediction: { ...safe.prediction, kind: 'none' },
      }),
    ).toThrow(/sendable prediction/)
  })

  it('reports safe prediction for 1.21.5+ hashed clicks without a hasher', () => {
    const plan = sessionFor('1.21.11', { entries: { 36: stone(5) } }).click({ slot: 36 })
    const intent = toClickIntent(plan, options)
    expect(intent.prediction.kind).toBe('safe')
    expect(intent.prediction.basis).toBe('none')
    expect(intent.prediction.changedSlots).toEqual([])
    expect(intent.prediction.cursorItem).toBeNull()
    expect(intent.prediction.warnings.join('\n')).toMatch(/HASHED_CLICK_SAFE_MODE/)
    expect(toClickInput(intent).prediction).toBe('server')
  })

  it('rejects invalid canonical envelopes', () => {
    const intent = toClickIntent(sessionFor('1.21.4', { entries: { 36: stone(5) } }).click({ slot: 36 }), options)
    expect(() => toClickInput({ ...intent, v: 'suite.click/2' as never })).toThrow(PacketValidationError)
    expect(() => toClickInput({ ...intent, at: -1 })).toThrow(/at /)
    expect(() => toClickInput({ ...intent, mode: 7 as never })).toThrow(/mode/)
  })
})
