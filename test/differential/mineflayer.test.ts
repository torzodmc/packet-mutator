import { createRequire } from 'node:module'

import { describe, expect, it } from 'vitest'
import type { Bot } from 'mineflayer'

const require = createRequire(import.meta.url)

interface PrismarineItem {
  readonly type: number
  readonly count: number
  readonly name?: string
}

interface PrismarineItemClass {
  new (type: number, count: number): PrismarineItem
  toNotch(item: PrismarineItem | null): Record<string, unknown>
}

const prismarineItem = require('prismarine-item') as (
  registry: unknown,
) => PrismarineItemClass

import { createCodec } from '../../src/index.js'
import type { Session } from '../../src/index.js'
import { createMineflayerBotWithFakeClient, type FakeClient } from '../harness/fake-client.js'
import { sessionFor, stone } from '../unit/actions/helpers.js'

/** Semantic comparison: scalar fields plus canonical items (notch metadata differs by library). */
function expectParamsEqual(
  session: Session,
  mine: Record<string, unknown> | undefined,
  theirs: Record<string, unknown>,
): void {
  expect(mine).toBeDefined()
  const actual = mine as Record<string, unknown>
  for (const field of ['windowId', 'slot', 'mouseButton', 'mode'] as const) {
    expect(actual[field], field).toBe(theirs[field])
  }
  expect(actual.stateId, 'stateId').toBe(theirs.stateId)
  expect(actual.action, 'action').toBe(theirs.action)

  const mineSlots = actual.changedSlots as Array<{ location: number; item: unknown }> | undefined
  const theirSlots = theirs.changedSlots as Array<{ location: number; item: unknown }> | undefined
  expect(mineSlots === undefined, 'changedSlots presence').toBe(theirSlots === undefined)
  if (mineSlots && theirSlots) {
    expect(mineSlots.map((entry) => entry.location)).toEqual(
      theirSlots.map((entry) => entry.location),
    )
    mineSlots.forEach((entry, index) => {
      const other = theirSlots[index]
      expect(
        session.items.equal(session.items.fromNotch(entry.item), session.items.fromNotch(other?.item)),
        `changedSlots[${entry.location}]`,
      ).toBe(true)
    })
  }

  for (const field of ['cursorItem', 'item'] as const) {
    if (actual[field] === undefined && theirs[field] === undefined) continue
    expect(
      session.items.equal(session.items.fromNotch(actual[field]), session.items.fromNotch(theirs[field])),
      field,
    ).toBe(true)
  }
}

interface Setup {
  readonly bot: Bot
  readonly client: FakeClient
  readonly session: Session
  readonly empty: unknown
  confirm(packet: Record<string, unknown>): void
}

async function setup(
  version: string,
  entries: Readonly<Record<number, { id: number; count: number }>> = {
    9: { id: 1, count: 5 },
    36: { id: 2, count: 3 },
  },
): Promise<Setup> {
  const { bot, client, ready } = createMineflayerBotWithFakeClient(version)
  await ready
  const Item = prismarineItem(bot.registry)
  const empty = Item.toNotch(null)
  const items = Array.from({ length: 46 }, () => empty)
  for (const [slot, entry] of Object.entries(entries)) {
    items[Number(slot)] = Item.toNotch(new Item(entry.id, entry.count))
  }
  client.receive('window_items', { windowId: 0, stateId: 1, items, carriedItem: empty })

  const canonical: Record<number, ReturnType<typeof stone>> = {}
  for (const [slot, entry] of Object.entries(entries)) {
    canonical[Number(slot)] = { itemId: entry.id, count: entry.count }
  }
  const session = sessionFor(version, { entries: canonical, stateId: 1 })

  return {
    bot,
    client,
    session,
    empty,
    confirm(packet) {
      client.receive('window_items', { windowId: 0, stateId: 2, items, carriedItem: empty, ...packet })
    },
  }
}

async function clickAndCapture(
  { bot, client }: Setup,
  slot: number,
  button: number,
  mode: number,
): Promise<{ promise: Promise<void>; params: Record<string, unknown> }> {
  const before = client.writes.length
  const promise = bot.clickWindow(slot, button, mode)
  const started = Date.now()
  while (client.writes.slice(before).every((packet) => packet.name !== 'window_click')) {
    if (Date.now() - started > 2000) throw new Error('Mineflayer did not write window_click')
    await new Promise((resolve) => setTimeout(resolve, 2))
    // A rejected click (for example an unimplemented mode) must not hang the harness.
    const settled = await Promise.race([
      promise.then(() => 'resolved', () => 'rejected'),
      Promise.resolve('pending'),
    ])
    if (settled === 'rejected') {
      await expect(promise).rejects.toThrow()
      throw new Error('Mineflayer rejected the click before writing')
    }
  }
  const packet = client.writes.slice(before).find((entry) => entry.name === 'window_click')
  if (!packet) throw new Error('window_click was not captured')
  return { promise, params: packet.params }
}

const CLICKS: Array<{ name: string; slot: number; button: number; mode: number }> = [
  { name: 'pickup left', slot: 36, button: 0, mode: 0 },
  { name: 'pickup right', slot: 36, button: 1, mode: 0 },
  { name: 'shift-click main to hotbar', slot: 9, button: 0, mode: 1 },
  { name: 'hotbar swap', slot: 9, button: 0, mode: 2 },
  { name: 'drop one', slot: 36, button: 0, mode: 4 },
  { name: 'drop stack', slot: 36, button: 1, mode: 4 },
]

const FULL_VERSIONS = ['1.8.8', '1.16.5', '1.17.1', '1.20.4']
const PICKUP_VERSIONS = ['1.12.2', '1.17', '1.20.6', '1.21.4']

describe('Mineflayer differential (window_click params)', () => {
  for (const version of FULL_VERSIONS) {
    describe(version, () => {
      for (const click of CLICKS) {
        it(`matches ${click.name}`, async () => {
          const harness = await setup(version)
          const { promise, params } = await clickAndCapture(harness, click.slot, click.button, click.mode)

          const mine = harness.session
            .click({ slot: click.slot, button: click.button === 1 ? 'right' : 'left' })
          const plan =
            click.mode === 0
              ? mine
              : click.mode === 1
                ? harness.session.shiftClick(click.slot)
                : click.mode === 2
                  ? harness.session.swapWithHotbar(click.slot, click.button)
                  : harness.session.drop({
                      slot: click.slot,
                      amount: click.button === 0 ? 'one' : 'stack',
                    })
          const params2 = plan.intents[0]?.params
          expectParamsEqual(harness.session, params2, params)

          // Settle Mineflayer's promise so the harness never leaves a pending click.
          if (harness.bot.supportFeature('transactionPacketExists')) {
            harness.client.receive('transaction', {
              windowId: 0,
              action: params.action,
              accepted: true,
            })
          } else {
            harness.confirm({})
          }
          await promise
          plan.commit()
        })
      }
    })
  }

  for (const version of PICKUP_VERSIONS) {
    it(`matches pickup on ${version}`, async () => {
      const harness = await setup(version)
      const { promise, params } = await clickAndCapture(harness, 36, 0, 0)
      const plan = harness.session.click({ slot: 36 })
      expectParamsEqual(harness.session, plan.intents[0]?.params, params)

      if (harness.bot.supportFeature('transactionPacketExists')) {
        harness.client.receive('transaction', { windowId: 0, action: params.action, accepted: true })
      } else {
        harness.confirm({})
      }
      await promise
      plan.commit()
    })
  }

  it('rolls back rejected legacy transactions like Mineflayer', async () => {
    const harness = await setup('1.16.5')
    const { promise, params } = await clickAndCapture(harness, 36, 0, 0)
    const plan = harness.session.click({ slot: 36 })
    plan.commit()
    expect(harness.session.state.cursor).toEqual({ itemId: 2, count: 3 })

    harness.client.receive('transaction', { windowId: 0, action: params.action, accepted: false })
    await expect(promise).rejects.toThrow(/rejected/i)

    const result = harness.session.apply({
      direction: 'clientbound',
      name: 'transaction',
      params: { windowId: 0, action: params.action, accepted: false },
    })
    expect(result.rejected).toHaveLength(1)
    expect(harness.session.state.slots[36]).toEqual({ itemId: 2, count: 3 })
    expect(harness.session.state.cursor).toBeNull()
  })

  it('fills the drag/double-click gap Mineflayer leaves unimplemented', async () => {
    const harness = await setup('1.20.4')
    await expect(harness.bot.clickWindow(9, 1, 5)).rejects.toThrow(/unimplemented/)
    await expect(harness.bot.clickWindow(9, 0, 6)).rejects.toThrow(/unimplemented/)

    const session = sessionFor('1.20.4', { cursor: stone(10), entries: { 9: stone(2) } })
    const drag = session.drag({ slots: [9, 10, 11], mouse: 'left' })
    const codec = createCodec(session.profile)
    expect(drag.intents.map((intent) => intent.params.mouseButton)).toEqual([0, 1, 1, 1, 2])
    expect(() => drag.encode(codec)).not.toThrow()

    const double = session.doubleClick(12)
    expect(double.intents[0]?.params.mode).toBe(6)
    expect(() => double.encode(codec)).not.toThrow()
  })
})
