export { createSession, Session } from './session.js'
export {
  deserializeSnapshot,
  normalizeSnapshot,
  serializeSnapshot,
  snapshotContentEqual,
} from './snapshot.js'
export {
  adoptActual,
  applyPatch,
  comparePatchOverlap,
  diffSnapshots,
  fullContentPatch,
  normalizePatch,
  patchIsEmpty,
} from './patch.js'
export {
  playerAreaStart,
  playerAreaToWindowSlot,
  playerInventoryToWindowSlot,
  resolveWindowSlotCount,
  resolveWindowType,
  slotCountForType,
} from './window.js'
export type {
  ApplyResult,
  CommitActionInput,
  ConfirmationKind,
  CursorMismatch,
  DesyncInfo,
  GameMode,
  HotbarMismatch,
  OnDesync,
  OutboundPacket,
  PendingAction,
  PendingKind,
  PendingStatus,
  ResyncReason,
  SessionEventListener,
  SessionEventName,
  SessionEvents,
  SessionOptions,
  SlotMismatch,
  SlotPatch,
  StateChangeCause,
  StatePatch,
  WindowSnapshot,
  WindowSnapshotInput,
} from './types.js'
