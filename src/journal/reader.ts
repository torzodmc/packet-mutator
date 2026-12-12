import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { open } from 'node:fs/promises'
import { createGunzip, gunzipSync } from 'node:zlib'

import { asRecord, isInteger } from '../util/object.js'
import { JournalFormatError } from '../util/errors.js'
import type {
  AnyJournalRecord,
  JournalReaderOptions,
  JournalReadResult,
  JournalSource,
} from './types.js'

const DEFAULT_LIMITS = {
  maxLineBytes: 4 * 1024 * 1024,
  maxRecords: 1_000_000,
  maxTotalBytes: 256 * 1024 * 1024,
} as const

interface ParsedLine {
  readonly record: AnyJournalRecord
  readonly line: string
  readonly lineNumber: number
}

function fail(message: string, lineNumber?: number): never {
  throw new JournalFormatError(message, lineNumber === undefined ? {} : { line: lineNumber })
}

function requiredString(record: Record<string, unknown>, field: string, line: number): void {
  if (typeof record[field] !== 'string') fail(`${field} must be a string`, line)
}

function requiredNumber(record: Record<string, unknown>, field: string, line: number): void {
  if (!isInteger(record[field])) fail(`${field} must be an integer`, line)
}

function validateRecord(value: unknown, lineNumber: number): AnyJournalRecord {
  const record = asRecord(value)
  if (!record) fail('journal line must be a JSON object', lineNumber)
  const type = record.type
  if (typeof type !== 'string') fail('journal record requires a string type', lineNumber)

  switch (type) {
    case 'header': {
      if (record.schemaVersion !== 1) {
        fail(`unsupported journal schemaVersion ${String(record.schemaVersion)}`, lineNumber)
      }
      requiredString(record, 'library', lineNumber)
      requiredString(record, 'minecraftVersion', lineNumber)
      requiredNumber(record, 'protocolVersion', lineNumber)
      requiredString(record, 'createdAt', lineNumber)
      return record as unknown as AnyJournalRecord
    }
    case 'snapshot': {
      requiredNumber(record, 'seq', lineNumber)
      requiredNumber(record, 'at', lineNumber)
      requiredNumber(record, 'windowId', lineNumber)
      requiredString(record, 'menuType', lineNumber)
      requiredNumber(record, 'slotCount', lineNumber)
      requiredString(record, 'gameMode', lineNumber)
      if (!Array.isArray(record.slots)) fail('snapshot slots must be an array', lineNumber)
      return record as unknown as AnyJournalRecord
    }
    case 'action': {
      requiredNumber(record, 'seq', lineNumber)
      requiredNumber(record, 'at', lineNumber)
      requiredString(record, 'actionId', lineNumber)
      if (!asRecord(record.action)) fail('action.action must be an object', lineNumber)
      if (!Array.isArray(record.packetSeqs)) fail('action.packetSeqs must be an array', lineNumber)
      return record as unknown as AnyJournalRecord
    }
    case 'packet': {
      requiredNumber(record, 'seq', lineNumber)
      requiredNumber(record, 'at', lineNumber)
      if (record.direction !== 'serverbound' && record.direction !== 'clientbound') {
        fail('packet direction must be serverbound or clientbound', lineNumber)
      }
      requiredString(record, 'name', lineNumber)
      if (!asRecord(record.params)) fail('packet params must be an object', lineNumber)
      if (record.raw !== undefined && typeof record.raw !== 'string') {
        fail('packet raw must be base64 text', lineNumber)
      }
      return record as unknown as AnyJournalRecord
    }
    case 'mutation': {
      requiredNumber(record, 'seq', lineNumber)
      requiredNumber(record, 'at', lineNumber)
      requiredString(record, 'ruleId', lineNumber)
      requiredNumber(record, 'targetSeq', lineNumber)
      return record as unknown as AnyJournalRecord
    }
    case 'annotation': {
      requiredNumber(record, 'seq', lineNumber)
      requiredNumber(record, 'at', lineNumber)
      requiredString(record, 'message', lineNumber)
      return record as unknown as AnyJournalRecord
    }
    case 'end': {
      requiredNumber(record, 'seq', lineNumber)
      requiredNumber(record, 'packetCount', lineNumber)
      requiredNumber(record, 'actionCount', lineNumber)
      requiredString(record, 'sha256', lineNumber)
      return record as unknown as AnyJournalRecord
    }
    default:
      // Forward compatibility: unknown types are surfaced for the audit to flag.
      return record as unknown as AnyJournalRecord
  }
}

async function isGzipFile(path: string): Promise<boolean> {
  if (path.endsWith('.gz')) return true
  const handle = await open(path, 'r')
  try {
    const buffer = Buffer.alloc(2)
    const { bytesRead } = await handle.read(buffer, 0, 2, 0)
    return bytesRead === 2 && buffer[0] === 0x1f && buffer[1] === 0x8b
  } finally {
    await handle.close()
  }
}

async function* sourceChunks(source: JournalSource): AsyncGenerator<Buffer> {
  if (typeof source === 'string') {
    // Strings containing JSONL are parsed directly; anything else is treated as a file path.
    if (source.includes('\n') || source.trimStart().startsWith('{')) {
      yield Buffer.from(source, 'utf8')
      return
    }
    const gzip = await isGzipFile(source)
    const stream = createReadStream(source)
    if (!gzip) {
      for await (const chunk of stream) yield chunk as Buffer
      return
    }
    const gunzip = createGunzip()
    stream.pipe(gunzip)
    for await (const chunk of gunzip) yield chunk as Buffer
    return
  }

  if (source instanceof Uint8Array) {
    const gzip = source.length >= 2 && source[0] === 0x1f && source[1] === 0x8b
    yield gzip ? gunzipSync(source) : Buffer.from(source)
    return
  }

  const iterator = source[Symbol.asyncIterator]()
  const first = await iterator.next()
  if (first.done) return
  const toBuffer = (chunk: string | Uint8Array): Buffer =>
    typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : Buffer.from(chunk)
  const firstBuffer = toBuffer(first.value)
  const gzip = firstBuffer.length >= 2 && firstBuffer[0] === 0x1f && firstBuffer[1] === 0x8b

  if (!gzip) {
    yield firstBuffer
    for await (const chunk of { [Symbol.asyncIterator]: () => iterator }) {
      yield toBuffer(chunk)
    }
    return
  }

  const gunzip = createGunzip()
  const feeding = (async () => {
    gunzip.write(firstBuffer)
    for await (const chunk of { [Symbol.asyncIterator]: () => iterator }) {
      gunzip.write(toBuffer(chunk))
    }
    gunzip.end()
  })()
  for await (const chunk of gunzip) yield chunk as Buffer
  await feeding
}

async function* parseLines(
  source: JournalSource,
  options: JournalReaderOptions,
): AsyncGenerator<ParsedLine> {
  const limits = { ...DEFAULT_LIMITS, ...options }
  const decoder = new TextDecoder('utf-8')
  let pending = ''
  let lineNumber = 0
  let records = 0
  let totalBytes = 0

  const take = function* (line: string, number: number): Generator<ParsedLine> {
    if (line.length === 0) return
    if (Buffer.byteLength(line, 'utf8') > limits.maxLineBytes) {
      fail(`journal line exceeds ${limits.maxLineBytes} bytes`, number)
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(line)
    } catch (error) {
      fail(
        `invalid JSON: ${error instanceof Error ? error.message : String(error)}`,
        number,
      )
    }
    yield { record: validateRecord(parsed, number), line, lineNumber: number }
  }

  for await (const chunk of sourceChunks(source)) {
    totalBytes += chunk.length
    if (totalBytes > limits.maxTotalBytes) {
      fail(`journal exceeds ${limits.maxTotalBytes} bytes`)
    }
    pending += decoder.decode(chunk, { stream: true })
    let newline = pending.indexOf('\n')
    while (newline !== -1) {
      const line = pending.slice(0, newline).replace(/\r$/, '')
      pending = pending.slice(newline + 1)
      lineNumber += 1
      yield* take(line, lineNumber)
      records += 1
      if (records > limits.maxRecords) fail(`journal exceeds ${limits.maxRecords} records`)
      newline = pending.indexOf('\n')
    }
  }

  pending += decoder.decode()
  if (pending.length > 0) {
    lineNumber += 1
    yield* take(pending.replace(/\r$/, ''), lineNumber)
  }
}

/** Streams journal records without buffering the whole file. */
export async function* streamJournal(
  source: JournalSource,
  options: JournalReaderOptions = {},
): AsyncGenerator<AnyJournalRecord> {
  for await (const parsed of parseLines(source, options)) {
    yield parsed.record
  }
}

/** Reads a whole journal, verifying the end checksum when present. */
export async function readJournal(
  source: JournalSource,
  options: JournalReaderOptions = {},
): Promise<JournalReadResult> {
  const verify = options.verifyChecksum !== false
  const hash = createHash('sha256')
  const records: AnyJournalRecord[] = []
  let truncated = true
  let checksum = { present: false, valid: true }

  for await (const parsed of parseLines(source, options)) {
    if (parsed.record.type === 'end') {
      truncated = false
      if (verify) {
        checksum = {
          present: true,
          valid: hash.digest('hex') === (parsed.record as { sha256: string }).sha256,
        }
      }
    } else {
      hash.update(`${parsed.line}\n`)
    }
    records.push(parsed.record)
  }

  return { records, truncated, checksum }
}
