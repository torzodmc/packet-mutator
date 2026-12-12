import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'

import { afterAll, describe, expect, it } from 'vitest'

import {
  JournalFormatError,
  JournalWriter,
  MemoryJournalStream,
  createCodec,
  createProfile,
  readJournal,
  streamJournal,
} from '../../../src/index.js'
import { confirmWindowItems, sessionFor, stone } from '../actions/helpers.js'

const profile = createProfile('1.20.4')
const temp = mkdtempSync(join(tmpdir(), 'packet-mutator-journal-'))

afterAll(() => {
  rmSync(temp, { recursive: true, force: true })
})

async function capture(options: { gzip?: boolean; file?: string } = {}) {
  const session = sessionFor('1.20.4', { entries: { 36: stone(5) } })
  const stream = new MemoryJournalStream()
  const writer = new JournalWriter({
    ...(options.file === undefined ? { stream } : { file: options.file }),
    profile,
    createdAt: '2026-01-01T00:00:00.000Z',
    ...(options.gzip === undefined ? {} : { gzip: options.gzip }),
  })
  writer.header({ menu: 'minecraft:inventory', metadata: { test: 'capture' } })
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
  const confirmation = confirmWindowItems(session)
  session.apply(confirmation)
  writer.packet(confirmation, { at: 20 })
  await writer.close()
  return { stream, plan, session }
}

describe('journal writer and reader', () => {
  it('round-trips header, snapshot, action, packets, and end', async () => {
    const { stream, plan } = await capture()
    const text = stream.toString()
    expect(text.endsWith('\n')).toBe(true)
    expect(text).not.toContain('\r')

    const journal = await readJournal(text)
    expect(journal.truncated).toBe(false)
    expect(journal.checksum).toEqual({ present: true, valid: true })
    expect(journal.records.map((record) => record.type)).toEqual([
      'header',
      'snapshot',
      'action',
      'packet',
      'packet',
      'end',
    ])
    expect(journal.records.map((record) => ('seq' in record ? record.seq : -1))).toEqual([
      -1, 0, 1, 2, 3, 4,
    ])

    const [header, snapshot, action, click] = journal.records
    expect(header).toMatchObject({
      schemaVersion: 1,
      minecraftVersion: '1.20.4',
      protocolVersion: 765,
      menu: 'minecraft:inventory',
    })
    expect(snapshot).toMatchObject({ menuType: 'minecraft:inventory', slotCount: 46 })
    expect(action).toMatchObject({ actionId: plan.id, packetSeqs: [2] })
    expect(click).toMatchObject({ name: 'window_click', origin: 'synthetic', actionId: plan.id })
    expect(typeof (click as { raw?: string }).raw).toBe('string')

    const end = journal.records.at(-1)
    expect(end).toMatchObject({ packetCount: 2, actionCount: 1 })
  })

  it('streams records without buffering', async () => {
    const { stream } = await capture()
    const seen: string[] = []
    for await (const record of streamJournal(stream.toString())) {
      seen.push(record.type)
    }
    expect(seen).toEqual(['header', 'snapshot', 'action', 'packet', 'packet', 'end'])
  })

  it('writes and reads gzip files', async () => {
    const file = join(temp, 'capture.jsonl.gz')
    await capture({ file })
    const compressed = readFileSync(file)
    expect(compressed[0]).toBe(0x1f)
    expect(compressed[1]).toBe(0x8b)
    const text = gunzipSync(compressed).toString('utf8')
    expect(text).toContain('"type":"header"')

    const journal = await readJournal(file)
    expect(journal.truncated).toBe(false)
    expect(journal.checksum.valid).toBe(true)
    expect(journal.records).toHaveLength(6)
  })

  it('writes plain files and detects truncation', async () => {
    const file = join(temp, 'capture.jsonl')
    await capture({ file })
    const journal = await readJournal(readFileSync(file))
    expect(journal.checksum.valid).toBe(true)

    const lines = readFileSync(file, 'utf8').trimEnd().split('\n')
    const withoutEnd = lines.slice(0, -1).join('\n') + '\n'
    const truncated = await readJournal(withoutEnd)
    expect(truncated.truncated).toBe(true)
    expect(truncated.checksum.present).toBe(false)
  })

  it('detects checksum tampering', async () => {
    const { stream } = await capture()
    const tampered = stream.toString().replace('"slotCount":46', '"slotCount":45')
    const journal = await readJournal(tampered)
    expect(journal.checksum.valid).toBe(false)
  })

  it('rejects malformed lines with their line number', async () => {
    await expect(readJournal('{"type":"header"\n')).rejects.toThrow(JournalFormatError)
    try {
      const valid = JSON.stringify({ type: 'annotation', seq: 0, at: 0, message: 'ok' })
      await readJournal(`${valid}\nnot json\n`)
      expect.unreachable()
    } catch (error) {
      expect(error).toBeInstanceOf(JournalFormatError)
      expect((error as JournalFormatError).details).toMatchObject({ line: 2 })
    }
  })

  it('rejects unsupported schema versions', async () => {
    const bad = JSON.stringify({ type: 'header', schemaVersion: 2 }) + '\n'
    await expect(readJournal(bad)).rejects.toThrow(JournalFormatError)
  })

  it('keeps unknown record types for forward compatibility', async () => {
    const { stream } = await capture()
    const lines = stream.toString().trimEnd().split('\n')
    lines.splice(1, 0, JSON.stringify({ type: 'future-record', seq: 99, at: 0, extra: true }))
    const journal = await readJournal(lines.join('\n') + '\n')
    expect(journal.records.some((record) => record.type === 'future-record')).toBe(true)
  })

  it('enforces reader limits', async () => {
    const { stream } = await capture()
    await expect(readJournal(stream.toString(), { maxRecords: 2 })).rejects.toThrow(
      JournalFormatError,
    )
    await expect(readJournal(stream.toString(), { maxLineBytes: 16 })).rejects.toThrow(
      JournalFormatError,
    )
  })
})
