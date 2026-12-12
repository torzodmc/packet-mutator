import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'
import minecraftProtocol from 'minecraft-protocol'

import { createCodec, createProfile } from '../../../src/index.js'
import type { Direction } from '../../../src/index.js'

const { createSerializer } = minecraftProtocol
const ROOT = join('test', 'fixtures', 'codec')

interface Fixture {
  readonly description: string
  readonly direction: Direction
  readonly name: string
  readonly params: Record<string, unknown>
  readonly hex: string
  readonly source: 'minecraft-protocol' | 'packet-mutator'
}

// nmp's deserializer adds component-count metadata that is not part of our canonical params.
const DECODE_METADATA = new Set(['addedComponentCount', 'removedComponentCount'])

function normalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(normalize)
  if (value && typeof value === 'object') {
    const output: Record<string, unknown> = {}
    for (const [key, entry] of Object.entries(value)) {
      if (entry === null || entry === undefined || DECODE_METADATA.has(key)) continue
      output[key] = normalize(entry)
    }
    return output
  }
  return value
}

function comparable(name: string, params: Record<string, unknown>): unknown {
  const copy = { ...params }
  // Chat titles decode as NBT compounds on some versions and JSON strings on others.
  if (name === 'open_window') delete copy.windowTitle
  return normalize(copy)
}

function slotCountOf(fixture: Fixture): number {
  return fixture.name === 'window_items' ? (fixture.params.items as unknown[]).length : 46
}

const fixtures: Array<{ version: string; file: string; fixture: Fixture }> = []
for (const version of readdirSync(ROOT)) {
  for (const file of readdirSync(join(ROOT, version))) {
    if (!file.endsWith('.json')) continue
    fixtures.push({
      version,
      file,
      fixture: JSON.parse(readFileSync(join(ROOT, version, file), 'utf8')) as Fixture,
    })
  }
}

describe('codec golden fixtures', () => {
  it('covers every Tier A version', () => {
    const versions = new Set(fixtures.map((entry) => entry.version))
    for (const expected of [
      '1.8.8',
      '1.12.2',
      '1.16.5',
      '1.17',
      '1.17.1',
      '1.20.4',
      '1.20.6',
      '1.21.4',
      '1.21.8',
      '1.21.11',
      '26.1',
    ]) {
      expect(versions.has(expected), expected).toBe(true)
    }
    expect(fixtures.length).toBeGreaterThan(200)
  })

  for (const { version, file, fixture } of fixtures) {
    it(`${version}/${file}: ${fixture.description}`, () => {
      const profile = createProfile(version)
      const codec = createCodec(profile)
      const expected = Buffer.from(fixture.hex, 'hex')
      const slotCount = slotCountOf(fixture)

      const encoded = codec.encode({
        direction: fixture.direction,
        name: fixture.name,
        params: fixture.params,
        slotCount,
      })
      expect(encoded.buffer.equals(expected), 'encode(params) === hex').toBe(true)

      const decoded = codec.decode(expected, { direction: fixture.direction })
      expect(decoded.name).toBe(fixture.name)
      expect(comparable(fixture.name, decoded.params)).toEqual(
        comparable(fixture.name, fixture.params),
      )

      const reencoded = codec.encode({
        direction: fixture.direction,
        name: fixture.name,
        params: decoded.params,
        slotCount,
      })
      expect(reencoded.buffer.equals(expected), 'encode(decode(hex)) === hex').toBe(true)

      expect(() =>
        codec.validate(
          { direction: fixture.direction, name: fixture.name, params: fixture.params },
          { slotCount },
        ),
      ).not.toThrow()

      if (fixture.source === 'minecraft-protocol') {
        const serializer = createSerializer({
          state: minecraftProtocol.states.PLAY,
          version: profile.resolvedVersion,
          isServer: fixture.direction === 'clientbound',
          customPackets: undefined,
        })
        expect(
          serializer
            .createPacketBuffer({ name: fixture.name, params: fixture.params })
            .equals(expected),
          'independent minecraft-protocol encoding matches',
        ).toBe(true)
      }
    })
  }
})
