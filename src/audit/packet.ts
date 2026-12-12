import { validatePacket } from '../codec/validation.js'
import { PacketValidationError } from '../util/errors.js'
import { asRecord } from '../util/object.js'
import { normalizePacketName } from '../version/profile.js'
import type { VersionProfile } from '../version/types.js'
import type { PacketEnvelope } from '../codec/types.js'
import { createAuditReport, makeFinding } from './types.js'
import type { AuditOptions, AuditReport, Finding } from './types.js'

export interface PacketAuditInput extends AuditOptions {
  readonly profile: VersionProfile
  readonly packet: PacketEnvelope
  /** Window size used for slot range checks. */
  readonly slotCount?: number
  readonly seq?: number
}

function codeForValidationMessage(message: string): string {
  if (/duplicate location/i.test(message)) return 'DUPLICATE_LOCATION'
  if (/changedSlots.*outside the window/i.test(message)) return 'CHANGED_SLOT_NOT_IN_RANGE'
  if (/drag/i.test(message)) return 'DRAG_SEQUENCE_INVALID'
  if (/empty item field/i.test(message)) return 'LEGACY_ITEM_FIELD'
  if (/mode|button/i.test(message)) return 'MODE_BUTTON_INVALID'
  if (/slot is outside the window/i.test(message)) return 'SLOT_INDEX_OUT_OF_RANGE'
  if (/item|slot\.|components|present|itemCount|blockId/i.test(message)) return 'ITEM_SHAPE_INVALID'
  return 'PACKET_INVALID'
}

function eraFindings(input: PacketAuditInput): Finding[] {
  const { profile, packet } = input
  const features = profile.features
  const params = packet.params
  const findings: Finding[] = []
  const seq = input.seq
  const where = { direction: packet.direction, name: packet.name }

  if (normalizePacketName(packet.name) !== 'window_click') return findings

  if (features.stateId && params.stateId === undefined) {
    findings.push(
      makeFinding('STATE_ID_MISSING', 'error', 'window_click is missing stateId for this version', {
        ...(seq === undefined ? {} : { seq }),
        packet: where,
      }),
    )
  }
  if (features.actionId && params.action === undefined) {
    findings.push(
      makeFinding('ACTION_ID_MISSING', 'error', 'window_click is missing the legacy action number', {
        ...(seq === undefined ? {} : { seq }),
        packet: where,
      }),
    )
  }

  if (features.hashedClick) {
    const items: unknown[] = [params.cursorItem]
    if (Array.isArray(params.changedSlots)) {
      for (const entry of params.changedSlots) {
        const record = asRecord(entry)
        if (record) items.push(record.item)
      }
    }
    for (const item of items) {
      const record = asRecord(item)
      if (!record) continue
      const components = Array.isArray(record.components) ? record.components : []
      for (const component of components) {
        const entry = asRecord(component)
        if (!entry) continue
        if (entry.hash === undefined) {
          findings.push(
            makeFinding('HASH_MISSING', 'error', 'hashed slot component is missing its hash', {
              ...(seq === undefined ? {} : { seq }),
              packet: where,
            }),
          )
        } else if (entry.hash === 0) {
          findings.push(
            makeFinding('HASH_PLACEHOLDER', 'warn', 'hashed slot component uses a placeholder hash', {
              ...(seq === undefined ? {} : { seq }),
              packet: where,
            }),
          )
        }
      }
    }
  }

  return findings
}

/** Validates one decoded packet against the version schema and era-specific click rules. */
export function auditPacket(input: PacketAuditInput): AuditReport {
  const { profile, packet } = input
  const findings: Finding[] = []
  const name = normalizePacketName(packet.name)

  if (!profile.hasPacket(name, packet.direction)) {
    findings.push(
      makeFinding(
        'PACKET_NOT_FOUND',
        'error',
        `Packet "${name}" is not available for ${packet.direction} on ${profile.version}`,
        {
          ...(input.seq === undefined ? {} : { seq: input.seq }),
          packet: { direction: packet.direction, name },
        },
      ),
    )
    return createAuditReport(findings, input)
  }

  findings.push(...eraFindings(input))

  try {
    validatePacket(profile, packet, {
      ...(input.slotCount === undefined ? {} : { slotCount: input.slotCount }),
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    findings.push(
      makeFinding(
        error instanceof PacketValidationError ? codeForValidationMessage(message) : 'PACKET_INVALID',
        'error',
        message,
        {
          ...(input.seq === undefined ? {} : { seq: input.seq }),
          packet: { direction: packet.direction, name },
        },
      ),
    )
  }

  return createAuditReport(findings, input)
}
