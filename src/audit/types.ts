import type { Direction } from '../version/types.js'

export type FindingSeverity = 'info' | 'warn' | 'error' | 'fatal'

export interface Finding {
  readonly code: string
  readonly severity: FindingSeverity
  readonly message: string
  readonly path?: string
  readonly expected?: unknown
  readonly actual?: unknown
  readonly seq?: number
  readonly packet?: { readonly direction: Direction | string; readonly name: string }
}

export interface AuditReport {
  /** No error/fatal findings. In strict mode, warnings also fail. */
  readonly ok: boolean
  readonly findings: readonly Finding[]
  readonly summary: Record<string, number>
}

export interface AuditOptions {
  /** Warnings make the report not-ok as well. */
  readonly strict?: boolean
}

export function makeFinding(
  code: string,
  severity: FindingSeverity,
  message: string,
  extra: Partial<Omit<Finding, 'code' | 'severity' | 'message'>> = {},
): Finding {
  return { code, severity, message, ...extra }
}

export function createAuditReport(
  findings: readonly Finding[],
  options: AuditOptions = {},
): AuditReport {
  const summary: Record<string, number> = {
    total: findings.length,
    info: 0,
    warn: 0,
    error: 0,
    fatal: 0,
  }
  for (const finding of findings) {
    summary[finding.severity] = (summary[finding.severity] ?? 0) + 1
    summary[`code.${finding.code}`] = (summary[`code.${finding.code}`] ?? 0) + 1
  }
  const failed = findings.some(
    (finding) =>
      finding.severity === 'error' ||
      finding.severity === 'fatal' ||
      (options.strict === true && finding.severity === 'warn'),
  )
  return { ok: !failed, findings: [...findings], summary }
}
