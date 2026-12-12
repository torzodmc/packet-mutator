export interface PacketMutatorErrorOptions {
  code: string
  details?: Record<string, unknown>
  cause?: unknown
}

/**
 * Base class for every error thrown by packet-mutator.
 *
 * Errors carry a stable `code`, optional structured `details`, and the original cause. They are
 * JSON-serializable through `toJSON()` so they can be recorded in journals and audit reports.
 */
export class PacketMutatorError extends Error {
  readonly code: string
  readonly details: Record<string, unknown> | undefined

  constructor(message: string, options: PacketMutatorErrorOptions) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause })
    this.name = new.target.name
    this.code = options.code
    this.details = options.details
  }

  toJSON(): Record<string, unknown> {
    return {
      name: this.name,
      code: this.code,
      message: this.message,
      ...(this.details === undefined ? {} : { details: this.details }),
    }
  }
}

export class UnsupportedVersionError extends PacketMutatorError {
  constructor(version: string, details?: Record<string, unknown>) {
    super(`Unsupported Minecraft version: ${version}`, {
      code: 'UNSUPPORTED_VERSION',
      ...(details === undefined ? {} : { details }),
    })
  }
}

export class PacketNotFoundError extends PacketMutatorError {
  constructor(name: string, direction: string, version: string) {
    super(`Packet "${name}" is not available for ${direction} on ${version}`, {
      code: 'PACKET_NOT_FOUND',
      details: { name, direction, version },
    })
  }
}

export class PacketValidationError extends PacketMutatorError {
  constructor(message: string, details?: Record<string, unknown>) {
    super(message, {
      code: 'PACKET_VALIDATION_FAILED',
      ...(details === undefined ? {} : { details }),
    })
  }
}

export class HashUnavailableError extends PacketMutatorError {
  constructor(componentType: string) {
    super(
      `No component hash provider is available for "${componentType}". ` +
        'Use safe mode or provide a ComponentHasher.',
      { code: 'HASH_UNAVAILABLE', details: { componentType } },
    )
  }
}

export class StateNotSyncedError extends PacketMutatorError {
  constructor(reason = 'the window state is not synchronized') {
    super(`Cannot build an action while ${reason}`, { code: 'STATE_NOT_SYNCED' })
  }
}

export class PredictionUnavailableError extends PacketMutatorError {
  constructor(action: string, reason: string) {
    super(`Exact prediction is unavailable for ${action}: ${reason}`, {
      code: 'PREDICTION_UNAVAILABLE',
      details: { action, reason },
    })
  }
}

export class ConfirmationTimeoutError extends PacketMutatorError {
  constructor(actionId: string, timeoutMs: number) {
    super(`Action "${actionId}" was not confirmed within ${timeoutMs}ms`, {
      code: 'CONFIRMATION_TIMEOUT',
      details: { actionId, timeoutMs },
    })
  }
}

export class DesyncError extends PacketMutatorError {
  constructor(details: Record<string, unknown> = {}) {
    super('Predicted container state diverged from the server', {
      code: 'DESYNC',
      details,
    })
  }
}

export class JournalFormatError extends PacketMutatorError {
  constructor(message: string, details?: Record<string, unknown>) {
    super(message, {
      code: 'JOURNAL_FORMAT_INVALID',
      ...(details === undefined ? {} : { details }),
    })
  }
}

export class RuleValidationError extends PacketMutatorError {
  constructor(message: string, details?: Record<string, unknown>) {
    super(message, {
      code: 'RULE_INVALID',
      ...(details === undefined ? {} : { details }),
    })
  }
}

export class MutationLimitError extends PacketMutatorError {
  constructor(limit: string, value: number, max: number) {
    super(`Mutation limit exceeded for ${limit}: ${value} > ${max}`, {
      code: 'MUTATION_LIMIT_EXCEEDED',
      details: { limit, value, max },
    })
  }
}
