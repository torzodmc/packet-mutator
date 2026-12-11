import minecraftData from 'minecraft-data'

import { UnsupportedVersionError } from '../util/errors.js'
import type { ProtocolVersionInfo, VersionData } from './types.js'

export function tryGetVersionData(version: string): VersionData | null {
  if (typeof version !== 'string' || version.length === 0) return null
  if (version === 'bedrock' || version.startsWith('bedrock_') || version.startsWith('pe_')) {
    return null
  }

  const raw = minecraftData(version)
  if (!raw || typeof raw !== 'object') return null

  const data = raw as VersionData
  if (!data.version || !data.protocol?.play?.toServer?.types) return null
  return data
}

function suggestVersions(version: string): string[] {
  const versions = minecraftData.supportedVersions?.pc ?? []
  const suggestions = versions.filter(
    (candidate) =>
      candidate.startsWith(version) ||
      version.startsWith(candidate) ||
      candidate.split('.').slice(0, 2).join('.') === version.split('.').slice(0, 2).join('.'),
  )
  return suggestions.slice(0, 8)
}

/**
 * Resolves data for a requested version, compensating for minecraft-data gaps where a version
 * maps to an older protocol folder.
 *
 * Example: minecraft-data lists 1.21.7 as protocol 772 but resolves it to 1.21 (767). The 1.21.8
 * data folder uses 772 and is protocol-identical, so it is used as the canonical source.
 */
export function getVersionData(version: string): VersionData {
  const versions = minecraftData.versions?.pc ?? []
  const info = versions.find(
    (entry: ProtocolVersionInfo) =>
      entry.minecraftVersion === version && (entry.releaseType === 'release' || !entry.releaseType),
  )
  const data = tryGetVersionData(version)

  if (data) {
    if (!info || data.version.version === info.version) return data

    const candidates = versions.filter(
      (entry: ProtocolVersionInfo) =>
        entry.version === info.version && entry.minecraftVersion !== version,
    )
    for (const candidate of candidates) {
      const candidateData = tryGetVersionData(candidate.minecraftVersion)
      if (candidateData && candidateData.version.version === info.version) {
        return candidateData
      }
    }

    throw new UnsupportedVersionError(version, {
      reason: 'minecraft-data resolves this version to the wrong protocol',
      expectedProtocol: info.version,
      resolvedProtocol: data.version.version,
    })
  }

  const suggestions = suggestVersions(version)
  throw new UnsupportedVersionError(version, {
    ...(suggestions.length === 0 ? {} : { suggestions }),
    supported: listSupportedVersions(),
  })
}

/** Major/public versions exposed by minecraft-data (not necessarily protocol-complete). */
export function listSupportedVersions(): string[] {
  return [...(minecraftData.supportedVersions?.pc ?? [])]
}

/** Every release build known to minecraft-data, newest first. */
export function listReleaseVersions(): string[] {
  const versions = minecraftData.versions?.pc ?? []
  return versions
    .filter((entry: ProtocolVersionInfo) => entry.releaseType === 'release')
    .map((entry: ProtocolVersionInfo) => entry.minecraftVersion)
}

export function isKnownVersion(version: string): boolean {
  return tryGetVersionData(version) !== null
}

/** Resolves a protocol number to the newest known release using it. */
export function resolveVersionByProtocol(protocolVersion: number): string | undefined {
  const versions = minecraftData.versions?.pc ?? []
  return versions.find(
    (entry: ProtocolVersionInfo) =>
      entry.version === protocolVersion && (entry.releaseType === 'release' || !entry.releaseType),
  )?.minecraftVersion
}
