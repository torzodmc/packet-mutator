import { createBot } from 'mineflayer'
import type { Bot } from 'mineflayer'

import { createMineflayerAdapter } from '../../src/index.js'
import type { MinecraftProtocolAdapter } from '../../src/index.js'

export const LIVE = process.env.LIVE_MC === '1'
export const MC_VERSION = process.env.MC_VERSION ?? '1.20.4'
export const MC_HOST = process.env.MC_HOST ?? 'localhost'
export const MC_PORT = Number(process.env.MC_PORT ?? 25565)

export interface LiveBot {
  readonly bot: Bot
  readonly adapter: MinecraftProtocolAdapter
  readonly close: () => Promise<void>
}

export async function createLiveBot(version = MC_VERSION): Promise<LiveBot> {
  const bot = createBot({
    host: MC_HOST,
    port: MC_PORT,
    username: 'packet_mutator',
    auth: 'offline',
    version,
  })
  await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('timed out waiting for spawn')), 60_000)
    bot.once('spawn', () => {
      clearTimeout(timeout)
      resolve()
    })
    bot.once('error', (error) => {
      clearTimeout(timeout)
      reject(error)
    })
  })

  const adapter = createMineflayerAdapter(bot)
  const close = async (): Promise<void> => {
    adapter.dispose()
    bot.end()
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  return { bot, adapter, close }
}

export async function waitFor(condition: () => boolean, description: string, timeoutMs = 10_000): Promise<void> {
  const started = Date.now()
  while (!condition()) {
    if (Date.now() - started > timeoutMs) {
      throw new Error(`timed out waiting for ${description}`)
    }
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
}

export async function give(bot: Bot, item: string, count: number): Promise<void> {
  const before = bot.inventory
    .items()
    .filter((stack) => stack.name === item)
    .reduce((total, stack) => total + stack.count, 0)
  bot.chat(`/give @p ${item} ${count}`)
  await waitFor(
    () =>
      bot.inventory
        .items()
        .filter((stack) => stack.name === item)
        .reduce((total, stack) => total + stack.count, 0) >= before + count,
    `/${'give'} ${item} ${count}`,
  )
}

export async function clearInventory(bot: Bot): Promise<void> {
  bot.chat('/clear')
  await waitFor(() => bot.inventory.items().length === 0, 'inventory cleared')
}
