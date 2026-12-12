// Capture → replay with mutations → audit, all in memory.
import {
  JournalWriter,
  MemoryJournalStream,
  MemoryPacketSink,
  auditJournal,
  createCodec,
  createProfile,
  createSession,
  replayJournal,
} from '../dist/index.js'

const profile = createProfile('1.20.4')
const session = createSession({
  profile,
  window: {
    windowId: 0,
    type: 'minecraft:inventory',
    slotCount: 46,
    slots: Array.from({ length: 46 }, (_, slot) =>
      slot === 36 ? { itemId: 1, count: 5, name: 'stone' } : null,
    ),
    cursor: null,
  },
})

const stream = new MemoryJournalStream()
const writer = new JournalWriter({ stream, profile, includeRaw: true })
writer.header({ menu: 'minecraft:inventory', metadata: { example: 'journal-replay' } })
writer.snapshot(session.serverState)

const codec = createCodec(profile)
const plan = session.click({ slot: 36 })
writer.action(plan)
for (const intent of plan.intents) {
  const encoded = codec.encode({ direction: 'serverbound', name: intent.name, params: intent.params })
  writer.packet(
    { direction: 'serverbound', name: intent.name, params: intent.params, raw: encoded.buffer },
    { actionId: plan.id, origin: 'synthetic' },
  )
}
plan.commit()
session.apply({
  direction: 'clientbound',
  name: 'window_items',
  params: {
    windowId: 0,
    stateId: 1,
    items: session.state.slots.map((item) => session.items.toNotch(item, { scope: 'full' })),
    carriedItem: session.items.toNotch(session.state.cursor, { scope: 'full' }),
  },
})
writer.packet(
  {
    direction: 'clientbound',
    name: 'window_items',
    params: {
      windowId: 0,
      stateId: 1,
      items: session.state.slots.map((item) => session.items.toNotch(item, { scope: 'full' })),
      carriedItem: session.items.toNotch(session.state.cursor, { scope: 'full' }),
    },
  },
  { at: 20 },
)
await writer.close()

const sink = new MemoryPacketSink()
const report = await replayJournal(stream.toString(), {
  profile,
  sink,
  mode: 'wire',
  mutations: [
    {
      id: 'duplicate-clicks',
      match: { direction: 'serverbound', name: 'window_click' },
      effects: [{ op: 'duplicate', count: 2, spacingMs: 25 }],
    },
  ],
})
console.log('replay ok:', report.ok, 'emitted:', report.emitted, 'mutations:', report.mutations)

const audit = await auditJournal(stream.toString(), { profile })
console.log('audit ok:', audit.ok, 'findings:', audit.findings.length)
