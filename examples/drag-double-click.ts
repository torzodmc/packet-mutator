// Drag and double-click: the two actions Mineflayer cannot send.
import { builtinMutations, createActionQueue, createProfile, createSession } from '../dist/index.js'

const session = createSession({
  profile: createProfile('1.20.4'),
  window: {
    windowId: 0,
    type: 'minecraft:inventory',
    slotCount: 46,
    slots: Array.from({ length: 46 }, (_, slot) =>
      slot === 20 || slot === 21 ? { itemId: 1, count: 20, name: 'stone' } : null,
    ),
    cursor: { itemId: 1, count: 10, name: 'stone' },
  },
})

const queue = createActionQueue(session)
queue.on('dispatch', ({ plan }) => {
  console.log(`send ${plan.kind}: ${plan.intents.length} packet(s)`)
  for (const intent of plan.intents) {
    console.log(`  slot=${String(intent.params.slot)} button=${String(intent.params.mouseButton)}`)
  }
})
queue.on('timeout', ({ error }) => console.error('unconfirmed action', error))

const drag = session.drag({ slots: [9, 10, 11], mouse: 'left' })
queue.enqueue(drag)
console.log('predicted slots:', session.state.slots.slice(9, 12), 'cursor:', session.state.cursor)

// Double-click collects matching stacks onto the cursor; a stale state ID mutation demonstrates
// how a replay/proxy can deliberately desynchronize the server for testing.
const double = session.doubleClick(22).mutations(
  builtinMutations.setStateId((packet) => (packet.params.stateId as number) - 1),
)
console.log('double-click mutated stateId:', double.intents[0]?.params.stateId)
console.log('collected cursor:', double.expected.cursor)
