import { describe, expect, it } from 'vitest'

import {
  createCodec,
  createMemorySink,
  createMemorySource,
  createMinecraftProtocolAdapter,
  createMineflayerAdapter,
  createProfile,
} from '../../../src/index.js'
import { createFakeClient, createMineflayerBotWithFakeClient } from '../../harness/fake-client.js'
import { confirmWindowItems, sessionFor, stone } from '../actions/helpers.js'

describe('memory adapters', () => {
  it('records encoded packets and exposes raw buffers', () => {
    const sink = createMemorySink()
    const session = sessionFor('1.20.4', { entries: { 36: stone(2) } })
    const codec = createCodec(session.profile)
    const encoded = session.click({ slot: 36 }).encode(codec)

    sink.sendMany(encoded)
    expect(sink.length).toBe(1)
    expect(sink.raw[0]).toBeInstanceOf(Buffer)
    expect(sink.raw[0]).toEqual(encoded[0]?.buffer)
    sink.clear()
    expect(sink.length).toBe(0)
  })

  it('emits packets to subscribers and unsubscribes cleanly', () => {
    const source = createMemorySource()
    const seen: string[] = []
    const unsubscribe = source.onPacket((packet) => seen.push(packet.name))
    source.emit({ direction: 'clientbound', name: 'set_slot', params: {} })
    unsubscribe()
    source.emit({ direction: 'clientbound', name: 'window_items', params: {} })
    expect(seen).toEqual(['set_slot'])
  })
})

describe('minecraft protocol adapter', () => {
  it('writes outbound clicks and applies inbound updates', () => {
    const client = createFakeClient({ version: '1.20.4' })
    const session = sessionFor('1.20.4', { entries: { 36: stone(5) } })
    const adapter = createMinecraftProtocolAdapter(client, {
      profile: createProfile('1.20.4'),
      session,
    })

    adapter.send(session.click({ slot: 36 }))
    expect(client.packetsNamed('window_click')).toHaveLength(1)
    expect(client.packetsNamed('window_click')[0]?.params.slot).toBe(36)
    expect(session.state.cursor).toEqual(stone(5))

    client.receive('window_items', confirmWindowItems(session).params)
    expect(session.pending).toEqual([])
    expect(adapter.queue.idle).toBe(true)

    adapter.dispose()
    expect(adapter.queue.pending).toEqual([])
  })

  it('answers legacy transactions through the client', () => {
    const client = createFakeClient({ version: '1.8.8' })
    const session = sessionFor('1.8.8', { entries: { 36: stone(5) } })
    const adapter = createMinecraftProtocolAdapter(client, {
      profile: createProfile('1.8.8'),
      session,
    })

    adapter.sendNow(session.click({ slot: 36 }))
    expect(client.packetsNamed('window_click')[0]?.params.action).toBe(1)

    client.receive('transaction', { windowId: 0, action: 1, accepted: true })
    expect(session.pending).toEqual([])

    // Unknown transactions are acknowledged without disturbing state.
    client.receive('transaction', { windowId: 0, action: 99, accepted: true })
    expect(client.packetsNamed('transaction').some((packet) => packet.params.action === 99)).toBe(
      true,
    )
    adapter.dispose()
  })

  it('uses writeRaw for encoded packets when available', () => {
    const client = createFakeClient({ version: '1.20.4' })
    const session = sessionFor('1.20.4', { entries: { 36: stone(2) } })
    const adapter = createMinecraftProtocolAdapter(client, {
      profile: createProfile('1.20.4'),
      session,
    })
    const codec = createCodec(session.profile)
    const [encoded] = session.click({ slot: 36 }).encode(codec)
    adapter.sendEncoded(encoded!)
    expect(client.rawWrites).toHaveLength(1)
    adapter.dispose()
  })

  it('stops applying inbound packets after dispose', () => {
    const client = createFakeClient({ version: '1.20.4' })
    const session = sessionFor('1.20.4', { entries: { 36: stone(5) } })
    const adapter = createMinecraftProtocolAdapter(client, {
      profile: createProfile('1.20.4'),
      session,
    })
    adapter.dispose()
    const before = session.revision
    client.receive('window_items', confirmWindowItems(session).params)
    expect(session.revision).toBe(before)
  })
})

describe('mineflayer adapter', () => {
  it('drives a real bot client without monkey-patching', async () => {
    const { client, ready } = createMineflayerBotWithFakeClient('1.20.4')
    await ready
    const session = sessionFor('1.20.4', { entries: { 36: stone(5) } })
    const adapter = createMineflayerAdapter(
      { _client: client as never, version: '1.20.4' },
      { session },
    )

    adapter.sendNow(session.click({ slot: 36 }))
    const click = client.packetsNamed('window_click')[0]
    expect(click?.params).toMatchObject({ slot: 36, mode: 0, stateId: 0 })

    client.receive('window_items', confirmWindowItems(session).params)
    expect(session.pending).toEqual([])
    adapter.dispose()
  })
})
