import { createSession } from '../state/session.js'
import type { Session } from '../state/session.js'
import type { WindowSnapshot } from '../state/types.js'
import { JournalFormatError } from '../util/errors.js'
import { isInteger } from '../util/object.js'
import type { VersionProfile } from '../version/types.js'
import { readJournal } from '../journal/reader.js'
import { comparePrediction, envelopeFromRecord, snapshotFromRecord } from '../journal/replay.js'
import type {
  AnyJournalRecord,
  JournalPacket,
  JournalReaderOptions,
  JournalRecord,
  JournalSource,
} from '../journal/types.js'
import { auditPacket } from './packet.js'
import { createAuditReport, makeFinding } from './types.js'
import type { AuditOptions, AuditReport, Finding } from './types.js'

export interface JournalAuditInput extends AuditOptions {
  readonly profile: VersionProfile
  readonly reader?: JournalReaderOptions
}

const KNOWN_TYPES = new Set(['header', 'snapshot', 'action', 'packet', 'mutation', 'annotation', 'end'])
const DRAG_START = new Set([0, 4, 8])
const DRAG_ADD = new Set([1, 5, 9])
const DRAG_END = new Set([2, 6, 10])

interface DragState {
  active: boolean
  base: number
}

function dragFindings(packet: JournalPacket, state: DragState): Finding[] {
  const findings: Finding[] = []
  if (packet.params.mode !== 5) return findings
  const button = packet.params.mouseButton
  if (!isInteger(button)) return findings
  const info = { seq: packet.seq, packet: { direction: packet.direction, name: packet.name } }

  if (DRAG_START.has(button)) {
    if (state.active) {
      findings.push(makeFinding('REORDER_BREAKS_DRAG', 'error', 'drag start during an active drag', info))
    }
    state.active = true
    state.base = button
    return findings
  }
  if (DRAG_ADD.has(button)) {
    if (!state.active) {
      findings.push(makeFinding('REORDER_BREAKS_DRAG', 'error', 'drag add before drag start', info))
      return findings
    }
    if (button !== state.base + 1) {
      findings.push(makeFinding('REORDER_BREAKS_DRAG', 'error', 'drag add uses a different mouse button', info))
    }
    return findings
  }
  if (DRAG_END.has(button)) {
    if (!state.active) {
      findings.push(makeFinding('REORDER_BREAKS_DRAG', 'error', 'drag end before drag start', info))
      return findings
    }
    if (button !== state.base + 2) {
      findings.push(makeFinding('REORDER_BREAKS_DRAG', 'error', 'drag end uses a different mouse button', info))
    }
    state.active = false
  }
  return findings
}

function isConfirmationPacket(packet: JournalPacket): boolean {
  return (
    packet.direction === 'clientbound' &&
    ['transaction', 'set_slot', 'window_items', 'set_cursor_item', 'set_player_inventory'].includes(
      packet.name,
    )
  )
}

/** Cross-record journal audit: sequencing, confirmations, drag order, and prediction fidelity. */
export async function auditJournal(
  source: JournalSource,
  input: JournalAuditInput,
): Promise<AuditReport> {
  const { profile } = input
  const findings: Finding[] = []

  let records: readonly AnyJournalRecord[]
  let truncated: boolean
  let checksumValid: boolean
  try {
    const journal = await readJournal(source, input.reader)
    records = journal.records
    truncated = journal.truncated
    checksumValid = journal.checksum.valid
  } catch (error) {
    if (error instanceof JournalFormatError) {
      return createAuditReport(
        [makeFinding('JOURNAL_FORMAT_INVALID', 'fatal', error.message, { actual: error.details })],
        input,
      )
    }
    throw error
  }

  if (truncated) findings.push(makeFinding('JOURNAL_TRUNCATED', 'warn', 'journal has no end record'))
  if (!checksumValid) {
    findings.push(makeFinding('CHECKSUM_MISMATCH', 'fatal', 'journal checksum does not match'))
  }

  let snapshot: WindowSnapshot | undefined
  let session: Session | undefined
  let previousSeq = -1
  let latestStateId: number | undefined
  const drag: DragState = { active: false, base: 0 }
  const packetSeqs = new Set<number>()
  const actions: Array<{ seq: number; actionId: string; packetSeqs: readonly number[] }> = []
  const pendingLegacy = new Map<number, number>()
  const sawConfirmationAfter = new Map<number, boolean>()

  for (const rawRecord of records) {
    if (!KNOWN_TYPES.has(rawRecord.type)) {
      findings.push(
        makeFinding('UNKNOWN_RECORD_TYPE', 'warn', `unknown journal record type "${rawRecord.type}"`, {
          ...('seq' in rawRecord && typeof rawRecord.seq === 'number'
            ? { seq: rawRecord.seq }
            : {}),
        }),
      )
      continue
    }
    const record = rawRecord as JournalRecord

    if (record.type !== 'header') {
      if (record.seq <= previousSeq) {
        findings.push(
          makeFinding('DUPLICATE_SEQ', 'error', `seq ${record.seq} is not monotonically increasing`, {
            seq: record.seq,
          }),
        )
      }
      previousSeq = record.seq
    }

    if (record.type === 'snapshot') {
      try {
        snapshot = snapshotFromRecord(record)
        session = createSession({ profile, window: snapshot })
        latestStateId = snapshot.stateId ?? latestStateId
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
      }
      continue
    }

    if (record.type === 'action') {
      actions.push({ seq: record.seq, actionId: record.actionId, packetSeqs: record.packetSeqs })
      continue
    }

    if (record.type !== 'packet') continue
    const packet = record
    packetSeqs.add(packet.seq)

    if (!snapshot) {
      findings.push(
        makeFinding('MISSING_SNAPSHOT', 'error', 'packet appears before any snapshot', {
          seq: packet.seq,
        }),
      )
    }

    findings.push(
      ...auditPacket({
        profile,
        packet: envelopeFromRecord(packet),
        ...(snapshot === undefined ? {} : { slotCount: snapshot.slotCount }),
        seq: packet.seq,
      }).findings,
    )

    if (packet.direction === 'clientbound') {
      if (isConfirmationPacket(packet)) sawConfirmationAfter.set(packet.seq, true)
      if (packet.name === 'transaction') {
        const action = packet.params.action
        if (isInteger(action)) {
          const clickSeq = pendingLegacy.get(action)
          if (clickSeq !== undefined) {
            pendingLegacy.delete(action)
            if (packet.params.accepted === false) {
              findings.push(
                makeFinding('SERVER_REJECTED_ACTION', 'warn', 'the server rejected a click transaction', {
                  seq: packet.seq,
                  packet: { direction: packet.direction, name: packet.name },
                }),
              )
            }
          }
        }
      }
      if (isInteger(packet.params.stateId)) {
        latestStateId = Math.max(latestStateId ?? 0, packet.params.stateId)
      }
      if (session) {
        try {
          const result = session.apply(envelopeFromRecord(packet))
          if (result.desync) {
            findings.push(
              makeFinding('PREDICTION_DIVERGENCE', 'warn', 'server update diverged from the prediction', {
                seq: packet.seq,
                expected: result.desync.expected,
                actual: result.desync.actual,
              }),
            )
          }
        } catch (error) {
          findings.push(
            makeFinding(
              'PACKET_INVALID',
              'warn',
              error instanceof Error ? error.message : String(error),
              { seq: packet.seq },
            ),
          )
        }
      }
      continue
    }

    if (packet.name === 'window_click') {
      if (isInteger(packet.params.action)) {
        pendingLegacy.set(packet.params.action, packet.seq)
      }
      if (
        isInteger(packet.params.stateId) &&
        latestStateId !== undefined &&
        packet.params.stateId < latestStateId
      ) {
        findings.push(
          makeFinding('STALE_STATE_ID', 'warn', 'click used an older state id than the latest update', {
            seq: packet.seq,
            expected: latestStateId,
            actual: packet.params.stateId,
          }),
        )
      }
      findings.push(...dragFindings(packet, drag))

      if (session && packet.params.mode !== 5) {
        try {
          const plan = session.sendRaw({
            name: packet.name,
            params: packet.params,
            predict: true,
          })
          findings.push(...comparePrediction(session, plan, packet))
          plan.commit()
        } catch (error) {
          findings.push(
            makeFinding(
              'PREDICTION_ERROR',
              'warn',
              error instanceof Error ? error.message : String(error),
              { seq: packet.seq },
            ),
          )
        }
      }
    }
  }

  if (drag.active) {
    findings.push(makeFinding('DRAG_SEQUENCE_INVALID', 'error', 'journal ends during a drag'))
  }

  for (const [action, seq] of pendingLegacy) {
    findings.push(
      makeFinding('MISSING_TRANSACTION', 'error', `legacy click action ${action} was never confirmed`, {
        seq,
      }),
    )
  }

  const lastConfirmationSeq = Math.max(0, ...sawConfirmationAfter.keys())
  for (const action of actions) {
    for (const seq of action.packetSeqs) {
      if (!packetSeqs.has(seq)) {
        findings.push(
          makeFinding(
            'ACTION_PACKET_MISMATCH',
            'error',
            `action ${action.actionId} references missing packet seq ${seq}`,
            { seq: action.seq },
          ),
        )
      }
    }
    if (action.seq > lastConfirmationSeq) {
      findings.push(
        makeFinding('UNCONFIRMED_ACTION', 'warn', `action ${action.actionId} has no resolution`, {
          seq: action.seq,
        }),
      )
    }
  }

  return createAuditReport(findings, input)
}
