import { describe, expect, it } from 'vitest'

import {
  JournalWriter,
  MemoryJournalStream,
  auditJournal,
  auditPacket,
  auditWindow,
  createCodec,
  createProfile,
} from '../../../src/index.js'
import type { ItemStack, WindowSnapshot } from '../../../src/index.js'
import { confirmWindowItems, sessionFor, stone } from '../actions/helpers.js'

const profile = createProfile('1.20.4')

function state(): WindowSnapshot {
  return sessionFor('1.20.4', { entries: { 36: stone(5) } }).state
}

function clickParams(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    windowId: 0,
    slot: 36,
    mouseButton: 0,
    mode: 0,
    stateId: 0,
    changedSlots: [{ location: 36, item: { present: false } }],
    cursorItem: { present: true, itemId: 1, itemCount: 5 },
    ...overrides,
  }
}

describe('auditWindow', () => {
  it('accepts a valid snapshot', () => {
    const report = auditWindow({ profile, window: state() })
    expect(report.ok).toBe(true)
    expect(report.findings).toEqual([])
  })

  it('flags slot count mismatches and out-of-range selections', () => {
    const report = auditWindow({
      profile,
      window: { ...state(), slotCount: 45, selectedHotbar: 12 },
    })
    expect(report.ok).toBe(false)
    expect(report.findings.map((finding) => finding.code)).toContain('WINDOW_SLOT_COUNT_MISMATCH')
    expect(report.findings.map((finding) => finding.code)).toContain('SLOT_INDEX_OUT_OF_RANGE')
  })

  it('flags item problems', () => {
    const window = state()
    const slots = [...window.slots]
    slots[9] = { itemId: 999999, count: 1 } as ItemStack
    slots[10] = { itemId: 1, count: 65, name: 'stone' }
    slots[11] = {
      itemId: 1,
      count: 1,
      components: { added: [{ type: 'minecraft:damage' }], removed: [] },
    }
    const report = auditWindow({ profile, window: { ...window, slots } })
    const codes = report.findings.map((finding) => finding.code)
    expect(codes).toContain('UNKNOWN_ITEM_ID')
    expect(codes).toContain('ITEM_COUNT_OUT_OF_RANGE')
    expect(codes).toContain('INVALID_COMPONENT')
  })

  it('warns about state id regressions and cursor mismatches', () => {
    const report = auditWindow({
      profile,
      window: { ...state(), stateId: 3 },
      previous: { ...state(), stateId: 5 },
      expectedCursor: stone(1),
    })
    expect(report.findings.map((finding) => finding.code)).toEqual([
      'STATE_ID_REGRESSION',
      'CURSOR_MISMATCH',
    ])
    expect(report.ok).toBe(true)
  })

  it('warns about unknown menus', () => {
    const report = auditWindow({
      profile,
      window: { ...state(), type: 'modded:crate', slotCount: 46 },
    })
    expect(report.findings.map((finding) => finding.code)).toContain('UNKNOWN_MENU_LAYOUT')
  })
})

describe('auditPacket', () => {
  it('accepts a valid click', () => {
    const report = auditPacket({
      profile,
      packet: { direction: 'serverbound', name: 'window_click', params: clickParams() },
      slotCount: 46,
    })
    expect(report.ok).toBe(true)
  })

  it('rejects unknown packets', () => {
    const report = auditPacket({
      profile,
      packet: { direction: 'serverbound', name: 'not_a_packet', params: {} },
    })
    expect(report.findings[0]?.code).toBe('PACKET_NOT_FOUND')
  })

  it('checks era-specific identifiers', () => {
    const missingState = auditPacket({
      profile,
      packet: {
        direction: 'serverbound',
        name: 'window_click',
        params: clickParams({ stateId: undefined }),
      },
      slotCount: 46,
    })
    expect(missingState.findings.map((finding) => finding.code)).toContain('STATE_ID_MISSING')

    const legacy = createProfile('1.8.8')
    const missingAction = auditPacket({
      profile: legacy,
      packet: {
        direction: 'serverbound',
        name: 'window_click',
        params: {
          windowId: 0,
          slot: 36,
          mouseButton: 0,
          mode: 0,
          item: { blockId: -1 },
        },
      },
      slotCount: 46,
    })
    expect(missingAction.findings.map((finding) => finding.code)).toContain('ACTION_ID_MISSING')
  })

  it('checks mode/button combinations and drag slots', () => {
    const badButton = auditPacket({
      profile,
      packet: { direction: 'serverbound', name: 'window_click', params: clickParams({ mouseButton: 5 }) },
      slotCount: 46,
    })
    expect(badButton.findings.map((finding) => finding.code)).toContain('MODE_BUTTON_INVALID')

    const badDrag = auditPacket({
      profile,
      packet: {
        direction: 'serverbound',
        name: 'window_click',
        params: clickParams({ mode: 5, mouseButton: 0, slot: 36, changedSlots: [] }),
      },
      slotCount: 46,
    })
    expect(badDrag.findings.map((finding) => finding.code)).toContain('DRAG_SEQUENCE_INVALID')
  })

  it('checks changedSlots locations', () => {
    const duplicate = auditPacket({
      profile,
      packet: {
        direction: 'serverbound',
        name: 'window_click',
        params: clickParams({
          changedSlots: [
            { location: 36, item: { present: false } },
            { location: 36, item: { present: false } },
          ],
        }),
      },
      slotCount: 46,
    })
    expect(duplicate.findings.map((finding) => finding.code)).toContain('DUPLICATE_LOCATION')

    const outOfRange = auditPacket({
      profile,
      packet: {
        direction: 'serverbound',
        name: 'window_click',
        params: clickParams({ changedSlots: [{ location: 60, item: { present: false } }] }),
      },
      slotCount: 46,
    })
    expect(outOfRange.findings.map((finding) => finding.code)).toContain(
      'CHANGED_SLOT_NOT_IN_RANGE',
    )
  })

  it('checks the legacy item field policy', () => {
    const report = auditPacket({
      profile: createProfile('1.8.8'),
      packet: {
        direction: 'serverbound',
        name: 'window_click',
        params: {
          windowId: 0,
          slot: 36,
          mouseButton: 0,
          mode: 4,
          action: 1,
          item: { blockId: 1, itemCount: 1, itemDamage: 0 },
        },
      },
      slotCount: 46,
    })
    expect(report.findings.map((finding) => finding.code)).toContain('LEGACY_ITEM_FIELD')
  })

  it('flags missing hashes on 1.21.5', () => {
    const report = auditPacket({
      profile: createProfile('1.21.5'),
      packet: {
        direction: 'serverbound',
        name: 'window_click',
        params: clickParams({
          changedSlots: [
            {
              location: 36,
              item: {
                itemId: 1,
                itemCount: 1,
                components: [{ type: 'minecraft:damage' }],
                removeComponents: [],
              },
            },
          ],
          cursorItem: null,
        }),
      },
      slotCount: 46,
    })
    expect(report.findings.map((finding) => finding.code)).toContain('HASH_MISSING')
  })
})

const HEADER = {
  type: 'header',
  schemaVersion: 1,
  library: 'packet-mutator@0.1.0',
  minecraftVersion: '1.20.4',
  protocolVersion: 765,
  createdAt: '2026-01-01T00:00:00.000Z',
}

function snapshotRecord(seq = 0, stateId = 0): Record<string, unknown> {
  return {
    type: 'snapshot',
    seq,
    at: 0,
    windowId: 0,
    menuType: 'minecraft:inventory',
    slotCount: 46,
    stateId,
    cursor: null,
    gameMode: 'survival',
    slots: Array.from({ length: 46 }, (_, index) =>
      index === 36 ? { itemId: 1, count: 5, name: 'stone' } : null,
    ),
  }
}

function packetRecord(seq: number, direction: 'serverbound' | 'clientbound', name: string, params: Record<string, unknown>): Record<string, unknown> {
  return { type: 'packet', seq, at: seq * 10, direction, name, params }
}

function journalText(...records: unknown[]): string {
  return records.map((record) => JSON.stringify(record)).join('\n') + '\n'
}

describe('auditJournal', () => {
  it('accepts a captured session', async () => {
    const session = sessionFor('1.20.4', { entries: { 36: stone(5) } })
    const stream = new MemoryJournalStream()
    const writer = new JournalWriter({ stream, profile, createdAt: '2026-01-01T00:00:00.000Z' })
    writer.header({ menu: 'minecraft:inventory' })
    writer.snapshot(session.serverState, 0)
    const codec = createCodec(profile)
    const plan = session.click({ slot: 36 })
    writer.action(plan, 10)
    for (const intent of plan.intents) {
      const encoded = codec.encode({ direction: 'serverbound', name: intent.name, params: intent.params })
      writer.packet(
        { direction: 'serverbound', name: intent.name, params: intent.params, raw: encoded.buffer },
        { at: 11, actionId: plan.id },
      )
    }
    plan.commit()
    const confirmation = confirmWindowItems(session)
    session.apply(confirmation)
    writer.packet(confirmation, { at: 20 })
    await writer.close()

    const report = await auditJournal(stream.toString(), { profile })
    expect(report.findings).toEqual([])
    expect(report.ok).toBe(true)
  })

  it('warns about truncation and fails on checksum mismatches', async () => {
    const session = sessionFor('1.20.4', { entries: { 36: stone(5) } })
    const stream = new MemoryJournalStream()
    const writer = new JournalWriter({ stream, profile })
    writer.header()
    writer.snapshot(session.serverState, 0)
    await writer.close()

    const truncated = await auditJournal(stream.toString().split('\n').slice(0, -2).join('\n') + '\n', { profile })
    expect(truncated.findings.map((finding) => finding.code)).toContain('JOURNAL_TRUNCATED')

    const tampered = stream.toString().replace('"slotCount":46', '"slotCount":45')
    const mismatch = await auditJournal(tampered, { profile })
    expect(mismatch.ok).toBe(false)
    expect(mismatch.findings.map((finding) => finding.code)).toContain('CHECKSUM_MISMATCH')
  })

  it('flags duplicate seqs, unknown records, and missing snapshots', async () => {
    const text = journalText(
      HEADER,
      packetRecord(0, 'serverbound', 'window_click', clickParams()),
      { type: 'future', seq: 1, at: 0 },
      packetRecord(0, 'serverbound', 'window_click', clickParams()),
    )
    const report = await auditJournal(text, { profile })
    const codes = report.findings.map((finding) => finding.code)
    expect(codes).toContain('MISSING_SNAPSHOT')
    expect(codes).toContain('DUPLICATE_SEQ')
    expect(codes).toContain('UNKNOWN_RECORD_TYPE')
  })

  it('detects stale state ids and changedSlots/cursor mismatches', async () => {
    const text = journalText(
      HEADER,
      snapshotRecord(0, 5),
      packetRecord(1, 'serverbound', 'window_click', clickParams({ stateId: 3, changedSlots: [], cursorItem: { present: false } })),
    )
    const report = await auditJournal(text, { profile })
    const codes = report.findings.map((finding) => finding.code)
    expect(codes).toContain('STALE_STATE_ID')
    expect(codes).toContain('CHANGED_SLOTS_MISMATCH')
    expect(codes).toContain('CURSOR_MISMATCH')
  })

  it('detects prediction divergence from server updates', async () => {
    const text = journalText(
      HEADER,
      snapshotRecord(),
      packetRecord(1, 'serverbound', 'window_click', clickParams()),
      packetRecord(2, 'clientbound', 'set_slot', {
        windowId: 0,
        stateId: 1,
        slot: 36,
        item: { present: true, itemId: 1, itemCount: 5 },
      }),
    )
    const report = await auditJournal(text, { profile })
    expect(report.findings.map((finding) => finding.code)).toContain('PREDICTION_DIVERGENCE')
  })

  it('detects broken drag sequences', async () => {
    const text = journalText(
      HEADER,
      snapshotRecord(),
      packetRecord(1, 'serverbound', 'window_click', clickParams({ mode: 5, mouseButton: 1, slot: 9, changedSlots: [] })),
    )
    const report = await auditJournal(text, { profile })
    expect(report.findings.map((finding) => finding.code)).toContain('REORDER_BREAKS_DRAG')
  })

  it('detects missing and rejected legacy transactions', async () => {
    const legacy = createProfile('1.8.8')
    const legacyClick = {
      windowId: 0,
      slot: 36,
      mouseButton: 0,
      mode: 0,
      action: 1,
      item: { blockId: 1, itemCount: 5, itemDamage: 0 },
    }
    const missing = await auditJournal(
      journalText(HEADER, snapshotRecord(), packetRecord(1, 'serverbound', 'window_click', legacyClick)),
      { profile: legacy },
    )
    expect(missing.findings.map((finding) => finding.code)).toContain('MISSING_TRANSACTION')

    const rejected = await auditJournal(
      journalText(
        HEADER,
        snapshotRecord(),
        packetRecord(1, 'serverbound', 'window_click', legacyClick),
        packetRecord(2, 'clientbound', 'transaction', { windowId: 0, action: 1, accepted: false }),
      ),
      { profile: legacy },
    )
    expect(rejected.findings.map((finding) => finding.code)).toContain('SERVER_REJECTED_ACTION')
    expect(rejected.findings.map((finding) => finding.code)).not.toContain('MISSING_TRANSACTION')
  })

  it('checks action packet references and resolutions', async () => {
    const text = journalText(
      HEADER,
      snapshotRecord(),
      { type: 'action', seq: 1, at: 10, actionId: 'a1', action: { kind: 'click' }, packetSeqs: [2, 99] },
      packetRecord(2, 'serverbound', 'window_click', clickParams()),
    )
    const report = await auditJournal(text, { profile })
    const codes = report.findings.map((finding) => finding.code)
    expect(codes).toContain('ACTION_PACKET_MISMATCH')
    expect(codes).toContain('UNCONFIRMED_ACTION')
  })

  it('reports malformed journals as fatal', async () => {
    const report = await auditJournal('not json\n', { profile })
    expect(report.ok).toBe(false)
    expect(report.findings[0]?.code).toBe('JOURNAL_FORMAT_INVALID')
    expect(report.findings[0]?.severity).toBe('fatal')
  })
})
