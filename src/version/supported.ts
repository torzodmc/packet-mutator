import { isKnownVersion } from './detect.js'

/** Versions with live-server tests in CI. */
export const TIER_A_VERSIONS = [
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
] as const

/** Fast pull-request live-test subset. */
export const PR_CI_VERSIONS = ['1.8.8', '1.12.2', '1.16.5', '1.20.4', '1.21.8', '26.1'] as const

export type SupportTier = 'A' | 'B' | 'C'

const tierASet = new Set<string>(TIER_A_VERSIONS)

export function supportTier(version: string): SupportTier {
  if (tierASet.has(version)) return 'A'
  return isKnownVersion(version) ? 'B' : 'C'
}

export function listTierAVersions(): string[] {
  return [...TIER_A_VERSIONS]
}
