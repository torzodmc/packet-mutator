// Run with `node examples/basic-click.ts` after `npm run build` (Node 22.6+ strips types).
// Published usage: import { createProfile, createSession, createCodec } from 'packet-mutator'
import { createCodec, createProfile, createSession } from '../dist/index.js'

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

const plan = session.click({ slot: 36, button: 'left' })
console.log('mode:', plan.intents[0]?.params.mode, 'stateId:', plan.intents[0]?.params.stateId)
console.log('changedSlots:', JSON.stringify(plan.intents[0]?.params.changedSlots))
console.log('cursorItem:', JSON.stringify(plan.intents[0]?.params.cursorItem))

// Encoding is side-effect free: the session has not changed yet.
const codec = createCodec(profile)
const [encoded] = plan.encode(codec)
console.log('wire bytes:', encoded?.buffer.toString('hex'))

plan.commit()
console.log('after commit: slot 36 =', session.state.slots[36], 'cursor =', session.state.cursor)

// An adapter would now send `encoded.buffer` and feed clientbound packets to session.apply().
const confirmation = session.apply({
  direction: 'clientbound',
  name: 'window_items',
  params: {
    windowId: 0,
    stateId: 1,
    items: session.state.slots.map((item) => session.items.toNotch(item, { scope: 'full' })),
    carriedItem: session.items.toNotch(session.state.cursor, { scope: 'full' }),
  },
})
console.log('settled:', confirmation.settled.map((action) => action.planId))
