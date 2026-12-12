import type { EncodedPacket, PacketEnvelope } from '../codec/types.js'
import type { Finding } from '../audit/types.js'
import type { MutationRuleInput } from '../mutation/types.js'
import type { Direction, VersionProfile } from '../version/types.js'

export type JournalRecordType =
  | 'header'
  | 'snapshot'
  | 'action'
  | 'packet'
  | 'mutation'
  | 'annotation'
  | 'end'

export interface JournalHeader {
  readonly type: 'header'
  readonly schemaVersion: 1
  readonly library: string
  readonly minecraftVersion: string
  readonly protocolVersion: number
  readonly createdAt: string
  readonly menu?: string
  readonly metadata?: Record<string, unknown>
}

export interface JournalSnapshot {
  readonly type: 'snapshot'
  readonly seq: number
  readonly at: number
  readonly windowId: number
  readonly menuType: string
  readonly slotCount: number
  readonly stateId?: number
  readonly actionId?: number
  readonly cursor: unknown
  readonly gameMode: string
  readonly selectedHotbar?: number
  readonly slots: unknown[]
}

export interface JournalAction {
  readonly type: 'action'
  readonly seq: number
  readonly at: number
  readonly actionId: string
  readonly action: Record<string, unknown>
  readonly packetSeqs: number[]
}

export interface JournalPacket {
  readonly type: 'packet'
  readonly seq: number
  readonly at: number
  readonly direction: Direction
  readonly name: string
  readonly params: Record<string, unknown>
  /** Base64 unframed packet body (id + payload). */
  readonly raw?: string
  readonly origin?: 'observed' | 'synthetic' | 'mutation'
  readonly actionId?: string
}

export interface JournalMutation {
  readonly type: 'mutation'
  readonly seq: number
  readonly at: number
  readonly ruleId: string
  readonly targetSeq: number
  readonly before: unknown
  readonly after: unknown
}

export interface JournalAnnotation {
  readonly type: 'annotation'
  readonly seq: number
  readonly at: number
  readonly message: string
  readonly data?: unknown
}

export interface JournalEnd {
  readonly type: 'end'
  readonly seq: number
  readonly packetCount: number
  readonly actionCount: number
  readonly sha256: string
}

export type JournalRecord =
  | JournalHeader
  | JournalSnapshot
  | JournalAction
  | JournalPacket
  | JournalMutation
  | JournalAnnotation
  | JournalEnd

/** Forward-compatible record with an unrecognized type. */
export interface JournalUnknownRecord {
  readonly type: string
  readonly seq?: number
  readonly at?: number
  readonly [key: string]: unknown
}

export type AnyJournalRecord = JournalRecord | JournalUnknownRecord

export interface JournalWriterOptions {
  /** Output file path. `.gz` enables gzip. */
  readonly file?: string
  /** Custom sink; ignored when `file` is set. */
  readonly stream?: { write(chunk: string): unknown }
  readonly profile: VersionProfile
  readonly includeRaw?: boolean
  readonly metadata?: Record<string, unknown>
  readonly menu?: string
  /** Wall-clock timestamp for the header only. */
  readonly createdAt?: string
  readonly gzip?: boolean
}

export interface JournalReaderOptions {
  readonly maxLineBytes?: number
  readonly maxRecords?: number
  readonly maxTotalBytes?: number
  readonly verifyChecksum?: boolean
}

export interface JournalReadResult {
  readonly records: readonly AnyJournalRecord[]
  /** Present when the file had no `end` record. */
  readonly truncated: boolean
  readonly checksum: { readonly present: boolean; readonly valid: boolean }
}

export type JournalSource = string | Uint8Array | AsyncIterable<string | Uint8Array>

export interface PacketSink {
  send(packet: EncodedPacket): void | Promise<void>
}

export type ReplayMode = 'recorded' | 'wire' | 'semantic'

export interface ReplayOptions {
  readonly profile: VersionProfile
  readonly sink: PacketSink
  readonly mode?: ReplayMode
  readonly speed?: 'instant' | number
  readonly mutations?: readonly MutationRuleInput[]
  readonly strict?: boolean
  readonly startAt?: number
  readonly endAt?: number
  readonly directions?: readonly Direction[]
  readonly seed?: number
  readonly reader?: JournalReaderOptions
}

export interface Divergence {
  readonly seq: number
  readonly packet?: { readonly direction: Direction; readonly name: string }
  readonly message: string
  readonly expected?: unknown
  readonly actual?: unknown
}

export interface ReplayReport {
  readonly ok: boolean
  readonly records: number
  readonly packets: number
  readonly emitted: number
  readonly skipped: number
  readonly mutations: number
  readonly divergences: readonly Divergence[]
  readonly findings: readonly Finding[]
}

export type { PacketEnvelope }
