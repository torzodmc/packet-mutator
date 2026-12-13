import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

import {
  PacketMutatorError,
  PacketValidationError,
  VERSION,
} from '../../src/index.js'

const packageJson = JSON.parse(
  readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
) as { version: string }

describe('package scaffolding', () => {
  it('exposes the package version', () => {
    expect(VERSION).toBe(packageJson.version)
  })

  it('exposes typed errors with stable codes and JSON output', () => {
    const error = new PacketValidationError('bad packet', { slot: 99 })
    expect(error).toBeInstanceOf(PacketMutatorError)
    expect(error.code).toBe('PACKET_VALIDATION_FAILED')
    expect(error.toJSON()).toMatchObject({
      name: 'PacketValidationError',
      code: 'PACKET_VALIDATION_FAILED',
      message: 'bad packet',
      details: { slot: 99 },
    })
  })
})
