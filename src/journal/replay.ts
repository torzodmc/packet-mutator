import { createCodec } from '../codec/codec.js'
import { splitPacketId } from '../codec/framing.js'
import type { EncodedPacket, PacketEnvelope } from '../codec/types.js'
import { itemEqual } from '../item/equality.js'
import type { ItemStack } from '../item/types.js'
import { createSeededRandom } from '../mutation/pipeline.js'
import { mutate } from '../mutation/pipeline.js'
import { createSession } from '../state/session.js'
import { deserializeSnapshot } from '../state/snapshot.js'
import type { WindowSnapshot } from '../state/types.js'
import { makeFinding } from '../audit/types.js'
import type { Finding } from '../audit/types.js'
import type { Session } from '../state/session.js'
import { readJournal } from './reader.js'
import type {
  Divergence,
  JournalPacket,
  JournalRecord,
  JournalSnapshot,
  JournalSource,
  ReplayOptions,
  ReplayReport,
} from './types.js'

export function snapshotFromRecord(record: JournalSnapshot): WindowSnapshot {
  return deserializeSnapshot({
    windowId: record.windowId,
    type: record.menuType,
    slotCount: record.slotCount,
    slots: record.slots,
    cursor: record.cursor,
    ...(record.stateId === undefined ? {} : { stateId: record.stateId }),
    ...(record.actionId === undefined ? {} : { actionId: record.actionId }),
    gameMode: record.gameMode,
    ...(record.selectedHotbar === undefined ? {} : { selectedHotbar: record.selectedHotbar }),
  })
}

export function envelopeFromRecord(record: JournalPacket): PacketEnvelope {
  return {
    direction: record.direction,
    name: record.name,
    params: record.params,
    ...(record.raw === undefined ? {} : { raw: Buffer.from(record.raw, 'base64') }),
    seq: record.seq,
  }
}

function rawEncoded(envelope: PacketEnvelope, codec: ReturnType<typeof createCodec>): EncodedPacket {
  if (!envelope.raw) {
    return codec.encode({
      direction: envelope.direction,
      name: envelope.name,
      params: envelope.params,
    })
  }
  const { id, payload } = splitPacketId(envelope.raw)
  return {
    direction: envelope.direction,
    name: envelope.name,
    id,
    payload,
    buffer: envelope.raw,
    params: envelope.params,
  }
}

function canonicalSlots(
  session: Session,
  entries: unknown,
): Array<{ slot: number; item: ItemStack | null }> {
  if (!Array.isArray(entries)) return []
  const result: Array<{ slot: number; item: ItemStack | null }> = []
  for (const entry of entries) {
    const record = entry as { location?: unknown; item?: unknown }
    if (typeof record.location !== 'number') continue
    result.push({ slot: record.location, item: session.items.fromNotch(record.item) })
  }
  return result
}

export function comparePrediction(
  session: Session,
  plan: ReturnType<Session['sendRaw']>,
  record: JournalPacket,
): Finding[] {
  const findings: Finding[] = []
  const click = plan.click
  if (!click || click.prediction !== 'exact') return findings
  const packetInfo = { direction: record.direction, name: record.name }

  const expected = new Map(click.changedSlots.map((entry) => [entry.slot, entry.item]))
  const actual = new Map(canonicalSlots(session, record.params.changedSlots).map((entry) => [entry.slot, entry.item]))
  // Omitted locations matter: an emptied slot that is missing from the packet is a mismatch.
  const mismatch =
    [...expected.keys()].some((slot) => !actual.has(slot)) ||
    [...actual.keys()].some((slot) => !expected.has(slot)) ||
    [...expected.keys()].some(
      (slot) => actual.has(slot) && !itemEqual(expected.get(slot) ?? null, actual.get(slot) ?? null),
    )
  if (mismatch) {
    findings.push(
      makeFinding('CHANGED_SLOTS_MISMATCH', 'warn', 'packet changedSlots differ from the recomputed diff', {
        seq: record.seq,
        packet: packetInfo,
        expected: click.changedSlots,
        actual: record.params.changedSlots,
      }),
    )
  }

  const cursor = session.items.fromNotch(record.params.cursorItem)
  if (!itemEqual(click.cursorItem, cursor)) {
    findings.push(
      makeFinding('CURSOR_MISMATCH', 'warn', 'packet cursorItem differs from the recomputed cursor', {
        seq: record.seq,
        packet: packetInfo,
        expected: click.cursorItem,
        actual: cursor,
      }),
    )
  }
  return findings
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * Replays a journal into a packet sink.
 *
 * `recorded` emits the captured raw bytes, `wire` decodes → mutates → validates → re-encodes, and
 * `semantic` additionally drives a session to verify predictions against server updates. No wall
 * clock is used unless `speed` is a number, in which case virtual time is paced in real time.
 */
export async function replayJournal(
  source: JournalSource,
  options: ReplayOptions,
): Promise<ReplayReport> {
  const { profile, sink } = options
  const mode = options.mode ?? 'wire'
  const strict = options.strict === true
  const codec = createCodec(profile)
  const random = createSeededRandom(options.seed ?? 0)
  const mutations = options.mutations ?? []

  const findings: Finding[] = []
  const divergences: Divergence[] = []
  let records = 0
  let packets = 0
  let emitted = 0
  let skipped = 0
  let mutationCount = 0
  let snapshot: WindowSnapshot | undefined
  let session: Session | undefined
  let lastVirtualMs: number | undefined
  let stop = false

  const journal = await readJournal(source, options.reader)
  if (journal.truncated) {
    findings.push(makeFinding('JOURNAL_TRUNCATED', 'warn', 'journal has no end record'))
  }
  if (!journal.checksum.valid) {
    findings.push(makeFinding('CHECKSUM_MISMATCH', 'fatal', 'journal checksum does not match'))
  }

  const pace = async (virtualMs: number): Promise<void> => {
    const speed = options.speed ?? 'instant'
    if (typeof speed !== 'number' || speed <= 0) return
    const previous = lastVirtualMs ?? virtualMs
    const delay = Math.max(0, (virtualMs - previous) / speed)
    lastVirtualMs = virtualMs
    if (delay > 0) await sleep(delay)
  }

  const send = async (encoded: EncodedPacket, virtualMs: number): Promise<void> => {
    await pace(virtualMs)
    await sink.send(encoded)
    emitted += 1
  }

  for (const rawRecord of journal.records) {
    if (stop) break
    records += 1
    const record = rawRecord as JournalRecord

    if (record.type === 'header') {
      if (record.minecraftVersion !== profile.resolvedVersion) {
        findings.push(
          makeFinding(
            'VERSION_MISMATCH',
            'warn',
            `journal was recorded on ${record.minecraftVersion}, replaying with ${profile.resolvedVersion}`,
          ),
        )
      }
      continue
    }

    if (record.type === 'snapshot') {
      try {
        snapshot = snapshotFromRecord(record)
        if (mode === 'semantic') session = createSession({ profile, window: snapshot })
      } catch (error) {
        findings.push(
          makeFinding(
            'SNAPSHOT_INVALID',
            'error',
            error instanceof Error ? error.message : String(error),
            { seq: record.seq },
          ),
        )
        snapshot = undefined
        session = undefined
        if (strict) stop = true
      }
      continue
    }

    if (record.type !== 'packet') continue
    const packetRecord = record

    if (options.startAt !== undefined && packetRecord.seq < options.startAt) {
      skipped += 1
      continue
    }
    if (options.endAt !== undefined && packetRecord.seq > options.endAt) {
      skipped += 1
      continue
    }
    if (options.directions && !options.directions.includes(packetRecord.direction)) {
      skipped += 1
      continue
    }
    packets += 1

    const envelope = envelopeFromRecord(packetRecord)
    const virtualMs = packetRecord.at / 1000

    if (mode === 'semantic') {
      if (!session) {
        findings.push(
          makeFinding('MISSING_SNAPSHOT', 'error', 'packet appears before any snapshot', {
            seq: packetRecord.seq,
          }),
        )
        if (strict) break
      } else {
        try {
          if (packetRecord.direction === 'clientbound') {
            const result = session.apply(envelope)
            if (result.desync) {
              divergences.push({
                seq: packetRecord.seq,
                packet: { direction: packetRecord.direction, name: packetRecord.name },
                message: 'predicted state diverged from the server update',
                expected: result.desync.expected,
                actual: result.desync.actual,
              })
              if (strict) {
                stop = true
                continue
              }
            }
          } else if (packetRecord.name === 'window_click' && packetRecord.params.mode !== 5) {
            const plan = session.sendRaw({
              name: packetRecord.name,
              params: packetRecord.params,
              predict: true,
            })
            findings.push(...comparePrediction(session, plan, packetRecord))
            plan.commit()
          }
        } catch (error) {
          findings.push(
            makeFinding(
              'SEMANTIC_REPLAY_ERROR',
              'error',
              error instanceof Error ? error.message : String(error),
              { seq: packetRecord.seq },
            ),
          )
          if (strict) {
            stop = true
            continue
          }
        }
      }
    }

    try {
      if (mode === 'recorded') {
        await send(rawEncoded(envelope, codec), virtualMs)
        continue
      }

      const result = mutate([envelope], mutations, {
        profile,
        ...(snapshot === undefined ? {} : { session: snapshot }),
        now: virtualMs,
        random,
      })
      mutationCount += result.trace.filter((entry) => entry.matched).length
      for (const scheduled of result.packets) {
        const encoded = codec.encode({
          direction: scheduled.packet.direction,
          name: scheduled.packet.name,
          params: scheduled.packet.params,
          ...(snapshot === undefined ? {} : { slotCount: snapshot.slotCount }),
        })
        await send(encoded, scheduled.dueAt)
      }
    } catch (error) {
      findings.push(
        makeFinding(
          'REPLAY_PACKET_INVALID',
          'error',
          error instanceof Error ? error.message : String(error),
          { seq: packetRecord.seq, packet: { direction: packetRecord.direction, name: packetRecord.name } },
        ),
      )
      if (strict) stop = true
    }
  }

  const failed =
    divergences.length > 0 ||
    findings.some(
      (finding) =>
        finding.severity === 'error' ||
        finding.severity === 'fatal' ||
        (strict && finding.severity === 'warn'),
    )

  return {
    ok: !failed,
    records,
    packets,
    emitted,
    skipped,
    mutations: mutationCount,
    divergences,
    findings,
  }
}
