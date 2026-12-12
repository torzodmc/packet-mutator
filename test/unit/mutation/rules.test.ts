import { describe, expect, it } from 'vitest'

import {
  PacketValidationError,
  RuleValidationError,
  createProfile,
  createRuleEngine,
  loadRules,
} from '../../../src/index.js'
import type { PacketEnvelope } from '../../../src/index.js'

const profile = createProfile('1.20.4')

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
      changedSlots: [],
      cursorItem: { present: false },
      ...params,
    },
  }
}

const EXAMPLE_FILE = {
  schemaVersion: 1,
  profile: '1.20.4',
  rules: [
    {
      id: 'stale-state-every-click',
      match: { direction: 'serverbound', name: 'window_click' },
      effects: [{ op: 'set', path: '/params/stateId', value: 0 }],
    },
    {
      id: 'duplicate-drag-end',
      match: { direction: 'serverbound', name: 'window_click', mode: 5, button: 2 },
      effects: [{ op: 'duplicate', count: 2, spacingMs: 25 }],
    },
  ],
}

describe('loadRules', () => {
  it('validates the documented example file', () => {
    const file = loadRules(EXAMPLE_FILE)
    expect(file.schemaVersion).toBe(1)
    expect(file.profile).toBe('1.20.4')
    expect(file.rules.map((rule) => rule.id)).toEqual([
      'stale-state-every-click',
      'duplicate-drag-end',
    ])
  })

  it('rejects unsupported schema versions and missing profiles', () => {
    expect(() => loadRules({ ...EXAMPLE_FILE, schemaVersion: 2 })).toThrow(RuleValidationError)
    expect(() => loadRules({ ...EXAMPLE_FILE, profile: '' })).toThrow(RuleValidationError)
    expect(() => loadRules(null)).toThrow(RuleValidationError)
  })

  it('rejects duplicate rule ids and unknown fields', () => {
    expect(() =>
      loadRules({
        ...EXAMPLE_FILE,
        rules: [EXAMPLE_FILE.rules[0], EXAMPLE_FILE.rules[0]],
      }),
    ).toThrow(RuleValidationError)
    expect(() =>
      loadRules({
        ...EXAMPLE_FILE,
        rules: [
          {
            id: 'x',
            match: { nonsense: 1 },
            effects: [{ op: 'drop' }],
          },
        ],
      }),
    ).toThrow(RuleValidationError)
  })

  it('rejects malformed effects', () => {
    const withEffect = (effect: Record<string, unknown>) => ({
      schemaVersion: 1,
      profile: '1.20.4',
      rules: [{ id: 'x', effects: [effect] }],
    })
    expect(() => loadRules(withEffect({ op: 'unknown' }))).toThrow(RuleValidationError)
    expect(() => loadRules(withEffect({ op: 'delay' }))).toThrow(RuleValidationError)
    expect(() => loadRules(withEffect({ op: 'set', path: 'a' }))).toThrow(RuleValidationError)
    expect(() => loadRules(withEffect({ op: 'merge', path: 'a', value: 3 }))).toThrow(
      RuleValidationError,
    )
    expect(() => loadRules(withEffect({ op: 'setChangedSlots', value: 3 }))).toThrow(
      RuleValidationError,
    )
    expect(() => loadRules(withEffect({ op: 'setStateId', value: 'x' }))).toThrow(
      RuleValidationError,
    )
    expect(() => loadRules(withEffect({ op: 'duplicate', count: 0 }))).toThrow(
      RuleValidationError,
    )
  })

  it('rejects functions and custom predicates in JSON rules', () => {
    expect(() =>
      loadRules({
        schemaVersion: 1,
        profile: '1.20.4',
        rules: [
          {
            id: 'x',
            match: { custom: () => true },
            effects: [{ op: 'drop' }],
          },
        ],
      }),
    ).toThrow(RuleValidationError)
    expect(() =>
      loadRules({
        schemaVersion: 1,
        profile: '1.20.4',
        rules: [{ id: 'x', effects: [{ op: 'set', path: 'a', value: () => 1 }] }],
      }),
    ).toThrow(RuleValidationError)
  })

  it('rejects invalid version ranges', () => {
    expect(() =>
      loadRules({
        schemaVersion: 1,
        profile: '1.20.4',
        rules: [
          { id: 'x', match: { versionRange: '>>>1' }, effects: [{ op: 'drop' }] },
        ],
      }),
    ).toThrow(RuleValidationError)
  })
})

describe('rule engine', () => {
  it('applies loaded rules to packets and tracks stats', () => {
    const file = loadRules(EXAMPLE_FILE)
    const engine = createRuleEngine({ profile, rules: file.rules })

    const click = engine.process(clickPacket(), { now: 5 })
    expect(click.packets).toHaveLength(1)
    expect(click.packets[0]?.packet.params.stateId).toBe(0)
    expect(click.packets[0]?.dueAt).toBe(5)

    const dragEnd = engine.process(clickPacket({ mode: 5, mouseButton: 2, slot: -999 }), {
      now: 0,
    })
    expect(dragEnd.packets).toHaveLength(2)
    expect(dragEnd.packets.map((packet) => packet.dueAt)).toEqual([0, 25])

    expect(engine.stats()).toMatchObject({ processed: 2, matched: 2, emitted: 3, dropped: 0 })
    engine.reset()
    expect(engine.stats()).toMatchObject({ processed: 0, emitted: 0 })
  })

  it('forwards clientbound packets untouched unless explicitly allowed', () => {
    const packet: PacketEnvelope = {
      direction: 'clientbound',
      name: 'set_slot',
      params: { windowId: 0, slot: 1, stateId: 0, item: { present: false } },
    }
    const rules = [{ id: 'drop-all', effects: [{ op: 'drop' as const }] }]

    const passthrough = createRuleEngine({ profile, rules })
    const result = passthrough.process(packet)
    expect(result.packets).toHaveLength(1)
    expect(result.packets[0]?.packet).toBe(packet)
    expect(result.trace).toEqual([])

    const allowed = createRuleEngine({ profile, rules, allowClientbound: true })
    expect(allowed.process(packet).packets).toEqual([])
  })

  it('drops invalid output with findings by default', () => {
    const engine = createRuleEngine({
      profile,
      rules: [{ id: 'bad-mode', effects: [{ op: 'set', path: 'mode', value: 9 }] }],
    })
    const result = engine.process(clickPacket())
    expect(result.packets).toEqual([])
    expect(result.findings.map((finding) => finding.code)).toEqual(['MUTATION_OUTPUT_INVALID'])
    expect(engine.stats()).toMatchObject({ dropped: 1, invalid: 1 })
  })

  it('can forward the original on error', () => {
    const engine = createRuleEngine({
      profile,
      onError: 'forward-original',
      rules: [{ id: 'bad-mode', effects: [{ op: 'set', path: 'mode', value: 9 }] }],
    })
    const result = engine.process(clickPacket())
    expect(result.packets[0]?.packet.params.mode).toBe(0)
  })

  it('throws in strict onError mode', () => {
    const engine = createRuleEngine({
      profile,
      onError: 'throw',
      rules: [{ id: 'bad-mode', effects: [{ op: 'set', path: 'mode', value: 9 }] }],
    })
    expect(() => engine.process(clickPacket())).toThrow(PacketValidationError)
    expect(engine.stats().errors).toBe(1)
  })

  it('dry-run returns the plan without updating stats', () => {
    const engine = createRuleEngine({
      profile,
      mode: 'dry-run',
      rules: [{ id: 'dup', effects: [{ op: 'duplicate', count: 2 }] }],
    })
    const result = engine.process(clickPacket())
    expect(result.packets).toHaveLength(2)
    expect(engine.stats().processed).toBe(0)
  })

  it('validates rules at construction time', () => {
    expect(() =>
      createRuleEngine({ profile, rules: [{ id: '', effects: [] }] }),
    ).toThrow(RuleValidationError)
  })
})
