import { describe, expect, it } from 'vitest'

import {
  JournalWriter,
  MemoryJournalStream,
  MemoryPacketSink,
  builtinMutations,
  createCodec,
  createProfile,
  replayJournal,
} from '../../../src/index.js'
import type { PacketEnvelope, WindowSnapshot } from '../../../src/index.js'
import { confirmWindowItems, sessionFor, stone } from '../actions/helpers.js'

const profile = createProfile('1.20.4')

async function capture(options: { divergent?: boolean } = {}) {
  const session = sessionFor('1.20.4', { entries: { 36: stone(5) } })
  const stream = new MemoryJournalStream()
  const writer = new JournalWriter({
    stream,
    profile,
    createdAt: '2026-01-01T00:00:00.000Z',
  })
  writer.header({ menu: 'minecraft:inventory' })
  writer.snapshot(session.serverState, 0)

  const codec = createCodec(profile)
  const plan = session.click({ slot: 36 })
  writer.action(plan, 10)
  for (const intent of plan.intents) {
    const encoded = codec.encode({
      direction: 'serverbound',
      name: intent.name,
      params: intent.params,
    })
    writer.packet(
      { direction: 'serverbound', name: intent.name, params: intent.params, raw: encoded.buffer },
      { at: 11, origin: 'synthetic', actionId: plan.id },
    )
  }
  plan.commit()

  let confirmation: PacketEnvelope
  if (options.divergent) {
    // The server keeps the stone in slot 36 instead of confirming the pickup.
    const state: WindowSnapshot = session.serverState
    confirmation = {
      direction: 'clientbound',
      name: 'set_slot',
      params: {
        windowId: 0,
        stateId: 1,
        slot: 36,
        item: session.items.toNotch(state.slots[36] ?? null, { scope: 'full' }),
      },
    }
    session.apply(confirmation)
  } else {
    confirmation = confirmWindowItems(session)
    session.apply(confirmation)
  }
  writer.packet(confirmation, { at: 20 })
  await writer.close()
  return stream.toString()
}

describe('journal replay', () => {
  it('replays wire packets with identical bytes across runs', async () => {
    const journal = await capture()
    const first = new MemoryPacketSink()
    const second = new MemoryPacketSink()

    const reportA = await replayJournal(journal, { profile, sink: first })
    const reportB = await replayJournal(journal, { profile, sink: second })

    expect(reportA.ok).toBe(true)
    expect(reportA.emitted).toBe(2)
    expect(reportA.packets).toBe(2)
    expect(reportA.divergences).toEqual([])
    expect(reportB.ok).toBe(true)
    expect(first.packets.map((packet) => packet.buffer.toString('base64'))).toEqual(
      second.packets.map((packet) => packet.buffer.toString('base64')),
    )
    expect(first.packets[0]?.name).toBe('window_click')
    expect(first.packets[1]?.name).toBe('window_items')
  })

  it('replays recorded raw buffers without re-encoding', async () => {
    const journal = await capture()
    const sink = new MemoryPacketSink()
    const report = await replayJournal(journal, { profile, sink, mode: 'recorded' })

    expect(report.ok).toBe(true)
    const click = sink.packets[0]
    expect(click?.name).toBe('window_click')
    // The raw buffer is the exact captured one.
    const rawLine = journal
      .split('\n')
      .map((line) => (line ? (JSON.parse(line) as { type: string; raw?: string }) : null))
      .find((record) => record?.type === 'packet' && record.raw !== undefined)
    expect(click?.buffer.toString('base64')).toBe(rawLine?.raw)
  })

  it('applies mutations during replay deterministically', async () => {
    const journal = await capture()
    const mutations = [
      {
        id: 'duplicate-clicks',
        match: { direction: 'serverbound' as const, name: 'window_click' },
        effects: [{ op: 'duplicate' as const, count: 2, spacingMs: 5 }],
      },
      builtinMutations.setStateId(0),
    ]
    const first = new MemoryPacketSink()
    const second = new MemoryPacketSink()
    const reportA = await replayJournal(journal, { profile, sink: first, mutations })
    const reportB = await replayJournal(journal, { profile, sink: second, mutations })

    expect(reportA.ok).toBe(true)
    // Two packets for the click (duplicated) and one for the window_items confirmation.
    expect(reportA.emitted).toBe(3)
    expect(reportA.mutations).toBeGreaterThan(0)
    expect(first.packets[0]?.params.stateId).toBe(0)
    expect(first.packets.map((packet) => packet.buffer.toString('base64'))).toEqual(
      second.packets.map((packet) => packet.buffer.toString('base64')),
    )
    expect(reportB.emitted).toBe(reportA.emitted)
  })

  it('verifies predictions in semantic mode', async () => {
    const journal = await capture()
    const sink = new MemoryPacketSink()
    const report = await replayJournal(journal, { profile, sink, mode: 'semantic' })
    expect(report.ok).toBe(true)
    expect(report.divergences).toEqual([])
    expect(report.findings.filter((finding) => finding.code === 'CHANGED_SLOTS_MISMATCH')).toEqual(
      [],
    )
  })

  it('reports semantic divergences and stops in strict mode', async () => {
    const journal = await capture({ divergent: true })
    const sink = new MemoryPacketSink()
    const report = await replayJournal(journal, { profile, sink, mode: 'semantic' })
    expect(report.ok).toBe(false)
    expect(report.divergences).toHaveLength(1)

    const strictSink = new MemoryPacketSink()
    const strict = await replayJournal(journal, {
      profile,
      sink: strictSink,
      mode: 'semantic',
      strict: true,
    })
    expect(strict.ok).toBe(false)
    expect(strict.divergences).toHaveLength(1)
  })

  it('honours direction and sequence filters', async () => {
    const journal = await capture()
    const sink = new MemoryPacketSink()
    const report = await replayJournal(journal, {
      profile,
      sink,
      directions: ['serverbound'],
    })
    expect(report.packets).toBe(1)
    expect(report.emitted).toBe(1)
    expect(report.skipped).toBe(1)

    const ranged = new MemoryPacketSink()
    const rangeReport = await replayJournal(journal, { profile, sink: ranged, startAt: 3 })
    expect(rangeReport.packets).toBe(1)
    expect(rangeReport.packets + rangeReport.skipped).toBe(2)
  })
})
