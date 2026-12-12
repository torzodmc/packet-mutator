import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { builtinMutations } from '../../src/index.js'
import type { ItemStack } from '../../src/index.js'
import type { LiveBot } from './helpers.js'
import { LIVE, MC_VERSION, clearInventory, createLiveBot, give, waitFor } from './helpers.js'

function canonical(item: { type: number; count: number; name?: string } | null): ItemStack | null {
  return item ? { itemId: item.type, count: item.count, ...(item.name ? { name: item.name } : {}) } : null
}

function syncFromBot(live: LiveBot): void {
  live.adapter.session.resync({
    windowId: 0,
    type: 'minecraft:inventory',
    slotCount: 46,
    slots: live.bot.inventory.slots.map((item) => canonical(item)),
    cursor: canonical(live.bot.inventory.selectedItem),
    ...(live.adapter.session.stateId === undefined
      ? {}
      : { stateId: live.adapter.session.stateId }),
  })
}

async function expectInSync(live: LiveBot): Promise<void> {
  await waitFor(() => {
    const slots = live.adapter.session.state.slots
    return live.bot.inventory.slots.every((item, index) => {
      const expected = slots[index] ?? null
      const actual = canonical(item)
      if ((expected === null) !== (actual === null)) return false
      if (expected === null || actual === null) return true
      return expected.itemId === actual.itemId && expected.count === actual.count
    })
  }, 'client and server inventories to agree')
}

async function settle(live: LiveBot): Promise<void> {
  await waitFor(() => live.adapter.session.pending.length === 0, 'actions to settle')
  await expectInSync(live)
}

describe.skipIf(!LIVE)(`live vanilla server (${MC_VERSION})`, () => {
  let live: LiveBot

  beforeAll(async () => {
    live = await createLiveBot()
  }, 90_000)

  afterAll(async () => {
    await live?.close()
  })

  beforeEach(async () => {
    await clearInventory(live.bot)
    syncFromBot(live)
  }, 30_000)

  it('picks up a stack with a normal click', async () => {
    await give(live.bot, 'stone', 64)
    syncFromBot(live)
    live.adapter.sendNow(live.adapter.session.click({ slot: 36 }))
    await settle(live)
    expect(live.adapter.session.state.cursor?.count).toBe(64)
    expect(live.bot.inventory.selectedItem?.count).toBe(64)
  })

  it('shift-clicks a stack from the hotbar into the main inventory', async () => {
    await give(live.bot, 'stone', 64)
    syncFromBot(live)
    live.adapter.sendNow(live.adapter.session.shiftClick(36))
    await settle(live)
    expect(live.adapter.session.state.slots[36]).toBeNull()
    expect(live.adapter.session.state.slots[9]?.count).toBe(64)
  })

  it('swaps a stack with a hotbar key and with the offhand', async () => {
    await give(live.bot, 'stone', 64)
    syncFromBot(live)
    live.adapter.sendNow(live.adapter.session.swapWithHotbar(9, 0))
    await settle(live)
    expect(live.adapter.session.state.slots[9]?.count).toBe(64)

    if (live.bot.supportFeature('doesntHaveOffHandSlot')) return
    live.adapter.sendNow(live.adapter.session.swapWithOffhand(9))
    await settle(live)
    expect(live.adapter.session.state.slots[45]?.count).toBe(64)
  })

  it('drops one item from a stack', async () => {
    await give(live.bot, 'stone', 64)
    syncFromBot(live)
    live.adapter.sendNow(live.adapter.session.drop({ slot: 36, amount: 'one' }))
    await settle(live)
    expect(live.adapter.session.state.slots[36]?.count).toBe(63)
  })

  it('performs an even left drag', async () => {
    await give(live.bot, 'stone', 64)
    syncFromBot(live)
    live.adapter.sendNow(live.adapter.session.click({ slot: 36 }))
    await settle(live)

    live.adapter.sendNow(live.adapter.session.drag({ slots: [9, 10, 11, 12], mouse: 'left' }))
    await settle(live)
    for (const slot of [9, 10, 11, 12]) {
      expect(live.adapter.session.state.slots[slot]?.count).toBe(16)
      expect(live.bot.inventory.slots[slot]?.count).toBe(16)
    }
  })

  it('performs a single-item right drag', async () => {
    await give(live.bot, 'stone', 64)
    syncFromBot(live)
    live.adapter.sendNow(live.adapter.session.click({ slot: 36 }))
    await settle(live)

    live.adapter.sendNow(live.adapter.session.drag({ slots: [9, 10, 11], mouse: 'right' }))
    await settle(live)
    for (const slot of [9, 10, 11]) {
      expect(live.adapter.session.state.slots[slot]?.count).toBe(1)
    }
    expect(live.adapter.session.state.cursor?.count).toBe(61)
  })

  it('collects matching stacks with a double-click', async () => {
    await give(live.bot, 'stone', 64)
    await give(live.bot, 'stone', 64)
    syncFromBot(live)
    // Right-click takes half (32), leaving 32 in the slot.
    live.adapter.sendNow(live.adapter.session.click({ slot: 36, button: 'right' }))
    await settle(live)

    const plan = live.adapter.session.doubleClick(9)
    live.adapter.sendNow(plan)
    await settle(live)
    expect(live.adapter.session.state.cursor?.count).toBe(plan.click?.cursorItem?.count)
    expect(live.bot.inventory.selectedItem?.count).toBe(plan.click?.cursorItem?.count)
  })

  it('recovers from a deliberately stale state id', async () => {
    if (!live.adapter.session.profile.features.stateId) return
    await give(live.bot, 'stone', 64)
    syncFromBot(live)

    const plan = live.adapter.session.click({ slot: 36 }).mutations(builtinMutations.setStateId(0))
    live.adapter.sendNow(plan)
    // The server corrects us; the session must not stay desynchronized or get kicked.
    await waitFor(() => live.adapter.session.pending.length === 0, 'stale click to resolve')
    await expectInSync(live)
  })

  it('sends duplicated clicks without a kick or a permanent desync', async () => {
    await give(live.bot, 'stone', 64)
    syncFromBot(live)
    const plan = live.adapter.session
      .click({ slot: 36 })
      .mutations(builtinMutations.duplicate({ count: 2, spacingMs: 25 }))
    live.adapter.sendNow(plan)
    await waitFor(() => live.adapter.session.pending.length === 0, 'duplicated click to resolve')
    await expectInSync(live)
  })
})
