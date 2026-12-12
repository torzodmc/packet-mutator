// Generates golden codec fixtures. Run after `npm run build`:
//   node tools/generate-codec-fixtures.ts
//
// Hex comes from minecraft-protocol's serializer (an independent implementation) whenever it
// supports the version/packet; otherwise it falls back to our own codec and says so in `source`.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import minecraftProtocol from 'minecraft-protocol'

const { createSerializer } = minecraftProtocol

import { createCodec, createProfile, createSession } from '../dist/index.js'
import type { PacketEnvelope, Session } from '../dist/index.js'

const VERSIONS = [
  '1.8.8',
  '1.12.2',
  '1.16.5',
  '1.17',
  '1.17.1',
  '1.20.4',
  '1.20.6',
  '1.21.4',
  '1.21.8',
  '1.21.11',
  '26.1',
] as const

const OUT = join('test', 'fixtures', 'codec')

interface Fixture {
  readonly description: string
  readonly direction: 'serverbound' | 'clientbound'
  readonly name: string
  readonly params: Record<string, unknown>
  readonly hex: string
  readonly source: 'minecraft-protocol' | 'packet-mutator'
}

function write(version: string, name: string, testCase: string, fixture: Fixture): void {
  const directory = join(OUT, version)
  mkdirSync(directory, { recursive: true })
  writeFileSync(
    join(directory, `${name}.${testCase}.json`),
    `${JSON.stringify(fixture, null, 2)}\n`,
  )
}

function encodeIndependent(
  version: string,
  direction: 'serverbound' | 'clientbound',
  name: string,
  params: Record<string, unknown>,
): Buffer | undefined {
  try {
    const serializer = createSerializer({
      state: minecraftProtocol.states.PLAY,
      version,
      isServer: direction === 'clientbound',
      customPackets: undefined,
    })
    return serializer.createPacketBuffer({ name, params })
  } catch {
    return undefined
  }
}

function emit(
  version: string,
  envelope: PacketEnvelope,
  testCase: string,
  description: string,
): void {
  const codec = createCodec(createProfile(version))
  const encoded = codec.encode({
    direction: envelope.direction,
    name: envelope.name,
    params: envelope.params,
    slotCount:
      envelope.name === 'window_items' ? (envelope.params.items as unknown[]).length : 46,
  })
  const independent = encodeIndependent(version, envelope.direction, envelope.name, envelope.params)
  write(version, envelope.name, testCase, {
    description,
    direction: envelope.direction,
    name: envelope.name,
    params: envelope.params,
    hex: (independent ?? encoded.buffer).toString('hex'),
    source: independent ? 'minecraft-protocol' : 'packet-mutator',
  })
}

function sessionFor(version: string, withCursor = false): Session {
  return createSession({
    profile: createProfile(version),
    window: {
      windowId: 0,
      type: 'minecraft:inventory',
      slotCount: 46,
      slots: Array.from({ length: 46 }, (_, slot) => {
        if (slot === 9) return { itemId: 1, count: 5, name: 'stone' }
        if (slot === 36) return { itemId: 2, count: 3, name: 'dirt' }
        return null
      }),
      cursor: withCursor ? { itemId: 1, count: 10, name: 'stone' } : null,
      gameMode: 'creative',
    },
  })
}

function emitClicks(version: string): void {
  const base = sessionFor(version)
  const plans: Array<[string, string, ReturnType<Session['click']>]> = [
    ['pickup-left', 'left click picks up the slot stack', base.click({ slot: 36 })],
    ['pickup-right', 'right click picks up half the stack', base.click({ slot: 36, button: 'right' })],
    ['quick-move', 'shift-click moves the stack', base.shiftClick(9)],
    ['swap-hotbar', 'number key swaps with the hotbar', base.swapWithHotbar(9, 0)],
    ['swap-offhand', 'offhand key swaps with the offhand', base.swapWithOffhand(9)],
    ['clone', 'creative middle click clones a full stack', base.clone(36)],
    ['drop-one', 'drop a single item', base.drop({ slot: 36, amount: 'one' })],
    ['drop-stack', 'drop the whole stack', base.drop({ slot: 36, amount: 'stack' })],
    ['double-click', 'double-click collects matching stacks', sessionFor(version, true).doubleClick(12)],
  ]
  for (const [testCase, description, plan] of plans) {
    for (const intent of plan.intents) {
      emit(version, { direction: 'serverbound', name: intent.name, params: intent.params }, testCase, description)
    }
  }

  for (const mouse of ['left', 'right'] as const) {
    const drag = sessionFor(version, true).drag({ slots: [9, 10], mouse })
    drag.intents.forEach((intent, index) => {
      const phase = intent.meta.dragPhase ?? `step-${index}`
      emit(
        version,
        { direction: 'serverbound', name: intent.name, params: intent.params },
        `drag-${mouse}-${phase}`,
        `${mouse} drag ${phase}`,
      )
    })
  }
}

function emitWindowPackets(version: string): void {
  const profile = createProfile(version)
  const session = sessionFor(version)
  const stone = session.items.toNotch({ itemId: 1, count: 5, name: 'stone' }, { scope: 'full' })
  const empty = session.items.toNotch(null, { scope: 'full' })
  const stateId = profile.features.stateId ? { stateId: 7 } : {}

  emit(
    version,
    {
      direction: 'clientbound',
      name: 'set_slot',
      params: { windowId: 0, ...stateId, slot: 36, item: stone },
    },
    'item',
    'set_slot places a stack',
  )
  emit(
    version,
    {
      direction: 'clientbound',
      name: 'set_slot',
      params: { windowId: 0, ...stateId, slot: 36, item: empty },
    },
    'empty',
    'set_slot clears a slot',
  )
  emit(
    version,
    {
      direction: 'clientbound',
      name: 'window_items',
      params: {
        windowId: 0,
        ...stateId,
        items: [empty, stone, empty],
        ...(profile.features.stateId ? { carriedItem: empty } : {}),
      },
    },
    'basic',
    'window_items with one stack',
  )
  if (profile.packets.transaction) {
    emit(
      version,
      {
        direction: 'clientbound',
        name: 'transaction',
        params: { windowId: 0, action: 1, accepted: true },
      },
      'accepted',
      'legacy transaction accepted',
    )
  }
  emit(
    version,
    { direction: 'serverbound', name: 'close_window', params: { windowId: 1 } },
    'basic',
    'close_window',
  )

  if (profile.protocolVersion < 477) {
    emit(
      version,
      {
        direction: 'clientbound',
        name: 'open_window',
        params: {
          windowId: 1,
          inventoryType: 'minecraft:chest',
          windowTitle: 'Chest',
          slotCount: 27,
        },
      },
      'chest',
      'open_window (legacy string type)',
    )
  } else {
    emit(
      version,
      {
        direction: 'clientbound',
        name: 'open_window',
        params: {
          windowId: 1,
          inventoryType: 2,
          windowTitle: profile.features.components
            ? { text: 'Chest' }
            : JSON.stringify({ text: 'Chest' }),
        },
      },
      'chest',
      'open_window (numeric menu id)',
    )
  }

  if (profile.packets.setCursorItem) {
    emit(
      version,
      {
        direction: 'clientbound',
        name: 'set_cursor_item',
        params: { contents: stone },
      },
      'item',
      'set_cursor_item',
    )
  }
  if (profile.packets.setSlotState) {
    emit(
      version,
      {
        direction: 'serverbound',
        name: 'set_slot_state',
        params: { slot_id: 36, window_id: 0, state: true },
      },
      'basic',
      'set_slot_state acknowledgement',
    )
  }
  if (profile.hasPacket('set_player_inventory', 'clientbound')) {
    emit(
      version,
      {
        direction: 'clientbound',
        name: 'set_player_inventory',
        params: { slotId: 36, contents: stone },
      },
      'item',
      'set_player_inventory',
    )
  }
}

for (const version of VERSIONS) {
  emitClicks(version)
  emitWindowPackets(version)
  console.log(`fixtures written for ${version}`)
}
