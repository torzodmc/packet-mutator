// The library does not proxy: it returns scheduled packets and the caller owns the transport.
import { createProfile, createRuleEngine, loadRules } from '../dist/index.js'

const profile = createProfile('1.20.4')
const file = loadRules({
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
})

const engine = createRuleEngine({ profile, rules: file.rules, onError: 'drop' })

const decoded = {
  direction: 'serverbound' as const,
  name: 'window_click',
  params: {
    windowId: 0,
    stateId: 12,
    slot: -999,
    mouseButton: 2,
    mode: 5,
    changedSlots: [],
    cursorItem: { present: false },
  },
}

const result = engine.process(decoded, { now: 0 })
for (const scheduled of result.packets) {
  console.log(`forward at t+${scheduled.dueAt}ms (rule ${scheduled.ruleId ?? 'none'})`)
  // proxy.schedule(scheduled.dueAt, () => proxy.forward(scheduled.packet))
}
console.log('stats:', engine.stats())
