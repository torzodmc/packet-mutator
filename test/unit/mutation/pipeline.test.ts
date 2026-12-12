import { describe, expect, it } from 'vitest'

import {
  MutationLimitError,
  PacketValidationError,
  ReorderBuffer,
  RuleValidationError,
  builtinMutations,
  compareVersions,
  createProfile,
  mutate,
  reorder,
  versionInRange,
} from '../../../src/index.js'
import type { PacketEnvelope, WindowSnapshot } from '../../../src/index.js'

const profile = createProfile('1.20.4')

function windowState(): WindowSnapshot {
  return {
    windowId: 0,
    type: 'minecraft:inventory',
    slotCount: 46,
    slots: new Array(46).fill(null),
    cursor: null,
    gameMode: 'survival',
    revision: 0,
  }
}

function clickPacket(params: Record<string, unknown> = {}): PacketEnvelope {
  return {
    direction: 'serverbound',
    name: 'window_click',
    params: {
      windowId: 0,
      slot: 36,
      mouseButton: 0,
      mode: 0,
      stateId: 3,
      changedSlots: [{ location: 36, item: { present: false } }],
      cursorItem: { present: true, itemId: 1, itemCount: 5 },
      ...params,
    },
  }
}

function run(
  packets: readonly PacketEnvelope[],
  rules: Parameters<typeof mutate>[1],
  options: Partial<Parameters<typeof mutate>[2]> = {},
) {
  return mutate(packets, rules, { profile, session: windowState(), ...options })
}

describe('duplicate and delay', () => {
  it('duplicates a click with virtual spacing and leaves the input untouched', () => {
    const input = clickPacket()
    const before = structuredClone(input)
    const result = run([input], [builtinMutations.duplicate({ count: 2, spacingMs: 50 })])

    expect(result.packets).toHaveLength(2)
    expect(result.packets.map((packet) => packet.dueAt)).toEqual([0, 50])
    expect(result.packets.map((packet) => packet.seq)).toEqual([0, 1])
    expect(input).toEqual(before)
    expect(result.packets[0]?.packet).not.toBe(input)
    expect(result.packets[1]?.packet).not.toBe(result.packets[0]?.packet)
  })

  it('defaults to two copies and zero spacing', () => {
    const result = run([clickPacket()], [builtinMutations.duplicate()])
    expect(result.packets).toHaveLength(2)
    expect(result.packets.map((packet) => packet.dueAt)).toEqual([0, 0])
  })

  it('schedules delayed packets in stable due-time order', () => {
    const first = clickPacket({ slot: 36 })
    const second = clickPacket({ slot: 37 })
    const result = run(
      [first, second],
      [
        {
          id: 'delay-first',
          match: { slot: 36 },
          effects: [{ op: 'delay', ms: 100 }],
        },
      ],
    )
    expect(result.packets.map((packet) => packet.packet.params.slot)).toEqual([37, 36])
    expect(result.packets.map((packet) => packet.dueAt)).toEqual([0, 100])
  })

  it('enforces duplicate and delay limits', () => {
    expect(() => run([clickPacket()], [builtinMutations.duplicate({ count: 17 })])).toThrow(
      MutationLimitError,
    )
    expect(() => run([clickPacket()], [builtinMutations.delay({ ms: 30_001 })])).toThrow(
      MutationLimitError,
    )
    expect(() =>
      run([clickPacket()], [builtinMutations.duplicate({ count: 4 })], {
        limits: { maxQueue: 3 },
      }),
    ).toThrow(MutationLimitError)
  })
})

describe('field mutations', () => {
  it('makes a stale state id with a literal or a function', () => {
    const literal = run([clickPacket()], [builtinMutations.setStateId(0)])
    expect(literal.packets[0]?.packet.params.stateId).toBe(0)

    const computed = run(
      [clickPacket({ stateId: 7 })],
      [builtinMutations.setStateId((packet) => (packet.params.stateId as number) - 1)],
    )
    expect(computed.packets[0]?.packet.params.stateId).toBe(6)
  })

  it('omits a changed slot', () => {
    const input = clickPacket({
      changedSlots: [
        { location: 36, item: { present: false } },
        { location: 37, item: { present: true, itemId: 1, itemCount: 2 } },
      ],
    })
    const result = run(
      [input],
      [
        builtinMutations.setChangedSlots((slots) =>
          slots.filter((slot) => (slot as { location: number }).location !== 37),
        ),
      ],
    )
    expect(result.packets[0]?.packet.params.changedSlots).toEqual([
      { location: 36, item: { present: false } },
    ])
  })

  it('replaces the cursor item', () => {
    const result = run([clickPacket()], [builtinMutations.setCursorItem(null)])
    expect(result.packets[0]?.packet.params.cursorItem).toEqual({ present: false })
  })

  it('sets nested values with params-relative and absolute pointers', () => {
    const result = run(
      [clickPacket()],
      [
        builtinMutations.set('changedSlots/0/item', { present: true, itemId: 1, itemCount: 64 }),
        builtinMutations.set('/params/stateId', 0),
        builtinMutations.setParams('mode', 1),
      ],
    )
    const params = result.packets[0]?.packet.params
    expect(params?.stateId).toBe(0)
    expect(params?.mode).toBe(1)
    expect(params?.changedSlots).toEqual([
      { location: 36, item: { present: true, itemId: 1, itemCount: 64 } },
    ])
  })

  it('deletes and merges fields', () => {
    const result = run(
      [clickPacket()],
      [
        { id: 'merge', effects: [{ op: 'merge', path: '/meta', value: { tag: 'x' } }] },
        { id: 'delete', effects: [{ op: 'delete', path: 'cursorItem' }] },
      ],
      { allowInvalid: true },
    )
    expect(result.packets[0]?.packet.params.cursorItem).toBeUndefined()
    expect(result.packets[0]?.packet.meta).toMatchObject({ tag: 'x' })
  })

  it('replaces a whole packet', () => {
    const result = run(
      [clickPacket()],
      [
        builtinMutations.replacePacket({
          name: 'close_window',
          params: { windowId: 0 },
        }),
      ],
    )
    expect(result.packets[0]?.packet.name).toBe('close_window')
    expect(result.packets[0]?.packet.params).toEqual({ windowId: 0 })
  })

  it('observes with tap without changing the packet', () => {
    const seen: string[] = []
    const result = run(
      [clickPacket()],
      [builtinMutations.tap((packet) => seen.push(packet.name))],
    )
    expect(seen).toEqual(['window_click'])
    expect(result.trace[0]).toMatchObject({ ruleId: 'tap', matched: true, effects: ['tap'] })
    expect(result.packets).toHaveLength(1)
  })
})

describe('reordering', () => {
  it('moves entries inside a batch', () => {
    expect(reorder(['a', 'b', 'c'], 0, 2)).toEqual(['b', 'c', 'a'])
    expect(reorder(['a', 'b', 'c'], 2, 0)).toEqual(['c', 'a', 'b'])
    expect(() => reorder(['a'], 0, 3)).toThrow(RuleValidationError)
  })

  it('applies reorder effects to the output batch', () => {
    const result = run(
      [clickPacket({ slot: 36 }), clickPacket({ slot: 37 })],
      [{ id: 'swap', effects: [{ op: 'reorder', from: 0, to: 1 }] }],
    )
    expect(result.packets.map((packet) => packet.packet.params.slot)).toEqual([37, 36])
  })

  it('provides a bounded streaming reorder buffer', () => {
    const buffer = new ReorderBuffer<string>({ maxQueue: 2 })
    buffer.push('a')
    buffer.push('b')
    expect(() => buffer.push('c')).toThrow(MutationLimitError)
    buffer.move(0, 1)
    expect(buffer.flush()).toEqual(['b', 'a'])
    expect(buffer.size).toBe(0)
  })
})

describe('validation and error modes', () => {
  it('rejects invalid output by default', () => {
    expect(() =>
      run([clickPacket()], [builtinMutations.set('slot', 999)]),
    ).toThrow(PacketValidationError)
  })

  it('drops invalid output with a finding when configured', () => {
    const result = run([clickPacket()], [builtinMutations.set('slot', 999)], {
      onError: 'drop',
    })
    expect(result.packets).toEqual([])
    expect(result.findings.map((finding) => finding.code)).toEqual(['MUTATION_OUTPUT_INVALID'])
  })

  it('forwards the original packet when configured', () => {
    const input = clickPacket()
    const result = run([input], [builtinMutations.set('slot', 999)], {
      onError: 'forward-original',
    })
    expect(result.packets).toHaveLength(1)
    expect(result.packets[0]?.packet.params.slot).toBe(36)
    expect(result.findings).toHaveLength(1)
  })

  it('allows invalid packets in diagnostic mode', () => {
    const result = run([clickPacket()], [builtinMutations.set('slot', 999)], {
      allowInvalid: true,
    })
    expect(result.packets[0]?.packet.params.slot).toBe(999)
  })

  it('encodes outputs when requested', () => {
    const result = run([clickPacket()], [builtinMutations.duplicate({ count: 2 })], {
      encode: true,
    })
    expect(result.encoded).toHaveLength(2)
    expect(result.encoded?.[0]?.name).toBe('window_click')
    expect(result.encoded?.[0]?.buffer.length).toBeGreaterThan(0)
  })
})

describe('matching', () => {
  it('matches name, mode, button, windowId, and stateId ranges', () => {
    const dragEnd = clickPacket({ mode: 5, mouseButton: 2, slot: -999 })
    const normal = clickPacket()
    const rules = [
      {
        id: 'drag-end',
        match: { name: 'window_click', mode: 5, button: 2, stateId: { gte: 1, lt: 10 } },
        effects: [{ op: 'duplicate' as const, count: 2 }],
      },
    ]
    expect(run([dragEnd], rules).packets).toHaveLength(2)
    expect(run([normal], rules).packets).toHaveLength(1)
    expect(run([normal], rules).trace[0]?.matched).toBe(false)
  })

  it('supports custom predicates and version ranges', () => {
    const rules = [
      {
        id: 'custom',
        match: {
          versionRange: '>=1.17.1 <1.21',
          custom: (packet: { params: Record<string, unknown> }) => packet.params.slot === 36,
        },
        effects: [{ op: 'drop' as const }],
      },
    ]
    expect(run([clickPacket()], rules).packets).toEqual([])
    expect(run([clickPacket({ slot: 37 })], rules).packets).toHaveLength(1)
  })

  it('stops after a rule with stop: true and skips disabled rules', () => {
    const rules = [
      { id: 'off', enabled: false, effects: [{ op: 'drop' as const }] },
      { id: 'first', stop: true, effects: [{ op: 'setStateId' as const, value: 1 }] },
      { id: 'second', effects: [{ op: 'setStateId' as const, value: 2 }] },
    ]
    const result = run([clickPacket()], rules)
    expect(result.packets[0]?.packet.params.stateId).toBe(1)
    expect(result.trace.map((entry) => entry.ruleId)).toEqual(['first'])
  })

  it('compares versions and validates ranges', () => {
    expect(compareVersions('1.20.4', '1.20.1')).toBeGreaterThan(0)
    expect(compareVersions('1.8.8', '1.9')).toBeLessThan(0)
    expect(versionInRange('1.20.4', '>=1.17.1 <1.21')).toBe(true)
    expect(versionInRange('1.8.8', '1.8.x')).toBe(true)
    expect(versionInRange('1.9', '1.8.x')).toBe(false)
    expect(() => versionInRange('1.20.4', 'not-a-range')).toThrow(RuleValidationError)
  })
})
