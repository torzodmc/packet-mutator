import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { createWriteStream, type WriteStream } from 'node:fs'
import { createGzip, type Gzip } from 'node:zlib'

import type { ActionPlan } from '../actions/types.js'
import type { PacketEnvelope } from '../codec/types.js'
import { serializeSnapshot } from '../state/snapshot.js'
import type { WindowSnapshot } from '../state/types.js'
import { cloneValue } from '../util/clone.js'
import { JournalFormatError } from '../util/errors.js'
import { LIBRARY_VERSION } from '../util/version.js'
import type {
  AnyJournalRecord,
  JournalHeader,
  JournalPacket,
  JournalWriterOptions,
} from './types.js'

interface WriteSink {
  write(chunk: string): unknown
}

/** In-memory journal destination, useful for tests and fixtures. */
export class MemoryJournalStream implements WriteSink {
  private readonly chunks: string[] = []

  write(chunk: string): void {
    this.chunks.push(chunk)
  }

  toString(): string {
    return this.chunks.join('')
  }
}

/**
 * Append-only JSONL journal writer.
 *
 * The header is always first, `seq` increases across every record, and `close()` writes an `end`
 * record whose SHA-256 covers every preceding line (including their LF terminators).
 */
export class JournalWriter {
  readonly profile: JournalWriterOptions['profile']
  readonly includeRaw: boolean

  private readonly options: JournalWriterOptions
  private readonly sink: WriteSink
  private readonly fileStream: WriteStream | undefined
  private readonly gzipStream: Gzip | undefined
  private readonly hash = createHash('sha256')
  private headerRecord: JournalHeader | undefined
  private seq = 0
  private packetCount = 0
  private actionCount = 0
  private ended = false

  constructor(options: JournalWriterOptions) {
    this.options = options
    this.profile = options.profile
    this.includeRaw = options.includeRaw ?? true

    if (options.file !== undefined) {
      this.fileStream = createWriteStream(options.file)
      if (options.gzip ?? options.file.endsWith('.gz')) {
        this.gzipStream = createGzip()
        this.gzipStream.pipe(this.fileStream)
        this.sink = { write: (chunk) => this.gzipStream?.write(chunk) }
      } else {
        this.sink = this.fileStream
      }
    } else if (options.stream !== undefined) {
      this.sink = options.stream
    } else {
      throw new JournalFormatError('JournalWriter requires a file or a stream')
    }
  }

  get sequence(): number {
    return this.seq
  }

  header(extra: { menu?: string; metadata?: Record<string, unknown> } = {}): void {
    if (this.headerRecord) throw new JournalFormatError('journal header was already written')
    if (this.seq !== 0) throw new JournalFormatError('journal header must be the first record')
    const header: JournalHeader = {
      type: 'header',
      schemaVersion: 1,
      library: `packet-mutator@${LIBRARY_VERSION}`,
      minecraftVersion: this.profile.resolvedVersion,
      protocolVersion: this.profile.protocolVersion,
      createdAt: this.options.createdAt ?? new Date().toISOString(),
      ...(extra.menu ?? this.options.menu
        ? { menu: extra.menu ?? this.options.menu }
        : {}),
      ...(extra.metadata ?? this.options.metadata
        ? { metadata: extra.metadata ?? this.options.metadata }
        : {}),
    }
    this.headerRecord = header
    this.write(header, false)
  }

  snapshot(snapshot: WindowSnapshot, at = 0): number {
    const safe = serializeSnapshot(snapshot)
    return this.write({
      type: 'snapshot',
      seq: this.seq,
      at,
      windowId: snapshot.windowId,
      menuType: snapshot.type,
      slotCount: snapshot.slotCount,
      ...(snapshot.stateId === undefined ? {} : { stateId: snapshot.stateId }),
      ...(snapshot.actionId === undefined ? {} : { actionId: snapshot.actionId }),
      cursor: safe.cursor ?? null,
      gameMode: snapshot.gameMode,
      ...(snapshot.selectedHotbar === undefined ? {} : { selectedHotbar: snapshot.selectedHotbar }),
      slots: safe.slots as unknown[],
    }) as number
  }

  /** Writes an action record. `packetSeqs` defaults to the next `plan.intents.length` seqs. */
  action(plan: ActionPlan, at = 0, packetSeqs?: readonly number[]): number {
    const actionSeq = this.seq
    const seqs = packetSeqs ?? plan.intents.map((_, index) => actionSeq + 1 + index)
    this.actionCount += 1
    return this.write({
      type: 'action',
      seq: actionSeq,
      at,
      actionId: plan.id,
      action: {
        kind: plan.kind,
        prediction: plan.prediction,
        requiresConfirmation: plan.requiresConfirmation,
        expected: cloneValue(plan.expected),
        ...(plan.mutationRules.length === 0
          ? {}
          : { mutationRules: plan.mutationRules.map((rule) => rule.id) }),
        intents: plan.intents.map((intent) => ({
          name: intent.name,
          ...(intent.meta.slot === undefined ? {} : { slot: intent.meta.slot }),
          ...(intent.meta.mode === undefined ? {} : { mode: intent.meta.mode }),
          ...(intent.meta.button === undefined ? {} : { button: intent.meta.button }),
        })),
      },
      packetSeqs: [...seqs],
    }) as number
  }

  packet(
    envelope: PacketEnvelope,
    options: { at?: number; origin?: JournalPacket['origin']; actionId?: string } = {},
  ): number {
    this.packetCount += 1
    return this.write({
      type: 'packet',
      seq: this.seq,
      at: options.at ?? 0,
      direction: envelope.direction,
      name: envelope.name,
      params: cloneValue(envelope.params),
      ...(this.includeRaw && envelope.raw ? { raw: envelope.raw.toString('base64') } : {}),
      ...(options.origin === undefined ? {} : { origin: options.origin }),
      ...(options.actionId === undefined
        ? envelope.meta?.actionId === undefined
          ? {}
          : { actionId: String(envelope.meta.actionId) }
        : { actionId: options.actionId }),
    }) as number
  }

  mutation(input: {
    ruleId: string
    targetSeq: number
    before: unknown
    after: unknown
    at?: number
  }): number {
    return this.write({
      type: 'mutation',
      seq: this.seq,
      at: input.at ?? 0,
      ruleId: input.ruleId,
      targetSeq: input.targetSeq,
      before: cloneValue(input.before),
      after: cloneValue(input.after),
    }) as number
  }

  annotation(message: string, data?: unknown, at = 0): number {
    return this.write({
      type: 'annotation',
      seq: this.seq,
      at,
      message,
      ...(data === undefined ? {} : { data: cloneValue(data) }),
    }) as number
  }

  /** Writes the `end` record and closes the underlying stream. */
  async close(): Promise<void> {
    if (this.ended) return
    this.ended = true
    const sha256 = this.hash.digest('hex')
    const end: AnyJournalRecord = {
      type: 'end',
      seq: this.seq,
      packetCount: this.packetCount,
      actionCount: this.actionCount,
      sha256,
    }
    this.sink.write(`${JSON.stringify(end)}\n`)
    this.seq += 1

    if (this.gzipStream) this.gzipStream.end()
    else this.fileStream?.end()
    if (this.fileStream) await once(this.fileStream, 'finish')
  }

  private write(record: AnyJournalRecord, counted = true): number {
    if (this.ended) throw new JournalFormatError('journal is already closed')
    if (!this.headerRecord && record.type !== 'header') this.header()
    const line = `${JSON.stringify(record)}\n`
    this.hash.update(line)
    this.sink.write(line)
    const assigned = 'seq' in record && typeof record.seq === 'number' ? record.seq : this.seq
    // The header carries no seq; numbered records start at 0.
    if (record.type !== 'header') this.seq += 1
    if (!counted) return assigned
    return assigned
  }
}
