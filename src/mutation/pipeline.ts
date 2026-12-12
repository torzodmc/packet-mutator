import { createCodec } from '../codec/codec.js'
import { validatePacket } from '../codec/validation.js'
import type { EncodedPacket } from '../codec/types.js'
import { cloneValue } from '../util/clone.js'
import { MutationLimitError, PacketValidationError } from '../util/errors.js'
import { applyEffect, normalizeRuleInput, type WorkingPacket } from './effects.js'
import { matchesPacket } from './match.js'
import { reorder } from './reorder.js'
import {
  DEFAULT_MUTATION_LIMITS,
  type MutateOptions,
  type MutablePacket,
  type MutationContext,
  type MutationFinding,
  type MutationResult,
  type MutationRule,
  type MutationRuleInput,
  type RuleTrace,
  type ScheduledPacket,
} from './types.js'

interface WorkItem extends WorkingPacket {
  origin: MutablePacket
  inputSeq: number
}

interface OutputItem extends WorkItem {
  seq: number
}

/** Deterministic PRNG so replays never depend on wall-clock randomness. */
export function createSeededRandom(seed = 0): () => number {
  let state = seed >>> 0
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0
    return state / 0x100000000
  }
}

function errorFinding(ruleId: string | undefined, error: unknown): MutationFinding {
  return {
    code: 'MUTATION_OUTPUT_INVALID',
    message: error instanceof Error ? error.message : String(error),
    ...(ruleId === undefined ? {} : { ruleId }),
  }
}

/**
 * Runs the pure mutation pipeline:
 * normalize → match → effects → reorder → schedule → revalidate (→ optional encode).
 *
 * Inputs are never modified. Due times are virtual milliseconds; adapters own the real timers.
 */
export function mutate(
  packets: readonly MutablePacket[],
  rules: readonly MutationRuleInput[],
  options: MutateOptions,
): MutationResult & { readonly encoded?: readonly EncodedPacket[] } {
  const limits = { ...DEFAULT_MUTATION_LIMITS, ...options.limits }
  if (rules.length > limits.maxRules) {
    throw new MutationLimitError('rules', rules.length, limits.maxRules)
  }
  const normalized: MutationRule[] = rules
    .map((rule, index) => normalizeRuleInput(rule, index))
    .filter((rule) => rule.enabled !== false)

  const now = options.now ?? 0
  const random = options.random ?? createSeededRandom(0)
  const trace: RuleTrace[] = []
  const findings: MutationFinding[] = []
  const reorders: Array<{ from: number; to: number; ruleId: string }> = []
  const onError = options.onError ?? 'throw'
  const validate = options.validate !== false

  let outputs: WorkItem[] = []

  packets.forEach((input, inputSeq) => {
    const ctx: MutationContext = {
      profile: options.profile,
      ...(options.session === undefined ? {} : { session: options.session }),
      direction: input.direction,
      virtualTime: now,
      seq: inputSeq,
      random,
      limits,
      trace,
    }

    let entries: WorkItem[] = [
      { packet: cloneValue(input), dueAt: now, origin: input, inputSeq },
    ]

    for (const rule of normalized) {
      if (entries.length === 0) break
      const first = entries[0]
      if (!first) break
      const matched = matchesPacket(rule.match, first.packet, ctx)
      const applied: string[] = []
      let dropped = false

      if (matched) {
        for (const effect of rule.effects) {
          applied.push(effect.op)
          const outcome = applyEffect(effect, entries, ctx, rule.id, reorders)
          entries = outcome.entries as WorkItem[]
          if (outcome.dropped) dropped = true
          if (entries.length === 0) break
        }
      }

      trace.push({
        seq: inputSeq,
        packet: input.name,
        ruleId: rule.id,
        matched,
        effects: applied,
        dropped,
        outputCount: entries.length,
      })
      if (matched && rule.stop === true) break
    }

    if (outputs.length + entries.length > limits.maxQueue) {
      throw new MutationLimitError('queue', outputs.length + entries.length, limits.maxQueue)
    }
    outputs = outputs.concat(entries)
  })

  // A rule's reorder applies to the batch once, not once per matched packet.
  const batchReorders = reorders.filter(
    (operation, index) => reorders.findIndex((entry) => entry.ruleId === operation.ruleId) === index,
  )
  for (const operation of batchReorders) {
    outputs = reorder(outputs, operation.from, operation.to)
  }

  const ordered = outputs.map((entry, index) => ({ entry, index }))
  ordered.sort((a, b) => a.entry.dueAt - b.entry.dueAt || a.index - b.index)
  const scheduled: OutputItem[] = ordered.map(({ entry }, seq) => ({ ...entry, seq }))

  const accepted: OutputItem[] = []
  const encoded: EncodedPacket[] = []
  const codec = options.encode === true ? createCodec(options.profile) : undefined

  for (const item of scheduled) {
    let failure: unknown
    if (validate && options.allowInvalid !== true) {
      try {
        validatePacket(options.profile, item.packet, {
          ...(options.session === undefined ? {} : { slotCount: options.session.slotCount }),
        })
        if (codec) {
          const packet = codec.encode({
            direction: item.packet.direction,
            name: item.packet.name,
            params: item.packet.params,
            ...(options.session === undefined ? {} : { slotCount: options.session.slotCount }),
          })
          if (packet.buffer.length > limits.maxPacketSize) {
            throw new MutationLimitError('packetSize', packet.buffer.length, limits.maxPacketSize)
          }
          encoded.push(packet)
        }
      } catch (error) {
        failure = error
      }
    }

    if (failure !== undefined) {
      findings.push(errorFinding(item.ruleId, failure))
      if (onError === 'throw') {
        if (failure instanceof PacketValidationError || failure instanceof MutationLimitError) {
          throw failure
        }
        throw new PacketValidationError('mutated packet failed validation', {
          ruleId: item.ruleId,
          cause: failure instanceof Error ? failure.message : String(failure),
        })
      }
      if (onError === 'forward-original') {
        accepted.push({ ...item, packet: cloneValue(item.origin) })
      }
      // 'drop' simply omits the output.
      continue
    }
    accepted.push(item)
  }

  return {
    packets: accepted.map((item, seq) => ({
      packet: item.packet,
      dueAt: item.dueAt,
      seq,
      ...(item.ruleId === undefined ? {} : { ruleId: item.ruleId }),
    })),
    trace,
    findings,
    ...(codec === undefined ? {} : { encoded }),
  }
}

/** Convenience wrapper returning only the scheduled packets. */
export function mutatePackets(
  packets: readonly MutablePacket[],
  rules: readonly MutationRuleInput[],
  options: MutateOptions,
): readonly ScheduledPacket[] {
  return mutate(packets, rules, options).packets
}
