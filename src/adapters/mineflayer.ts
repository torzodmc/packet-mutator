import { createProfile } from '../version/profile.js'
import type { VersionProfile } from '../version/types.js'
import type { WindowSnapshotInput } from '../state/types.js'
import type { Session } from '../state/session.js'
import { MinecraftProtocolAdapter } from './client.js'
import type { MineflayerBotLike } from './types.js'

export interface MineflayerAdapterOptions {
  /** Defaults to `createProfile(bot.version)`. */
  readonly profile?: VersionProfile
  readonly window?: WindowSnapshotInput
  readonly session?: Session
}

/**
 * Uses a Mineflayer bot's own protocol client for transport.
 *
 * The adapter deliberately does not use `bot.clickWindow`, Mineflayer's inventory prediction, or
 * any global patching. Do not mix `bot.clickWindow`/`bot.creative` inventory calls with an active
 * adapter session: both would mutate the same server window. Server packets remain authoritative.
 */
export function createMineflayerAdapter(
  bot: MineflayerBotLike,
  options: MineflayerAdapterOptions = {},
): MinecraftProtocolAdapter {
  const profile = options.profile ?? createProfile(bot.version)
  return new MinecraftProtocolAdapter(bot._client, {
    profile,
    ...(options.window === undefined ? {} : { window: options.window }),
    ...(options.session === undefined ? {} : { session: options.session }),
  })
}
