// Requires a running server; the example only wires the adapter, it does not connect by itself.
//   node examples/mineflayer-bot.ts localhost 25565
import { createBot } from 'mineflayer'

import { createMineflayerAdapter, createProfile } from '../dist/index.js'

const [host = 'localhost', port = '25565'] = process.argv.slice(2)
const bot = createBot({
  host,
  port: Number(port),
  username: 'packet-mutator',
  auth: 'offline',
  version: '1.20.4',
})

bot.once('spawn', () => {
  const adapter = createMineflayerAdapter(bot, { profile: createProfile(bot.version) })

  // Wait for the initial inventory sync before acting.
  const inventory = bot.inventory
  const slot = 36
  adapter.session.resync({
    windowId: 0,
    type: 'minecraft:inventory',
    slotCount: 46,
    slots: inventory.slots.map((item) =>
      item ? { itemId: item.type, count: item.count, name: item.name } : null,
    ),
    cursor: null,
  })

  const plan = adapter.session.shiftClick(slot)
  adapter.send(plan)
  console.log('shift-click queued; pending:', adapter.session.pending.length)

  bot.once('end', () => adapter.dispose())
})
