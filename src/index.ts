export const VERSION = '0.1.0'

export {
  PacketMutatorError,
  UnsupportedVersionError,
  PacketNotFoundError,
  PacketValidationError,
  HashUnavailableError,
  StateNotSyncedError,
  PredictionUnavailableError,
  ConfirmationTimeoutError,
  DesyncError,
  JournalFormatError,
  RuleValidationError,
  MutationLimitError,
} from './util/errors.js'

export type { PacketMutatorErrorOptions } from './util/errors.js'

export * from './version/index.js'
export * from './item/index.js'
export * from './codec/index.js'
export * from './state/index.js'
export * from './menu/index.js'
export * from './actions/index.js'
export type { MutablePacket, MutationEffect, MutationRule, PacketMatcher } from './mutation/types.js'
