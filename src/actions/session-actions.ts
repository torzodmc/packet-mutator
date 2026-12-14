import { validatePacket } from '../codec/validation.js'
import type { ItemStack } from '../item/types.js'
import { MODE_NAMES, predictClick, predictDrag } from '../menu/predict.js'
import type {
  ClickInput,
  ClickPrediction,
  DragDistribution,
  DragMouse,
  DragStep,
} from '../menu/types.js'
import { diffSnapshots, patchIsEmpty } from '../state/patch.js'
import type { Session } from '../state/session.js'
import type { StatePatch } from '../state/types.js'
import { cloneValue } from '../util/clone.js'
import { PacketNotFoundError, PacketValidationError } from '../util/errors.js'
import { normalizePacketName } from '../version/profile.js'
import { buildClickParams } from './params.js'
import { SemanticActionPlan } from './plan.js'
import type {
  ActionKind,
  ActionOptions,
  ActionPlan,
  ActionWarning,
  CloseActionInput,
  DragActionInput,
  BeginDragActionInput,
  DragHandle,
  PacketIntent,
  RawActionInput,
} from './types.js'

const CLICK_MODES: readonly string[] = MODE_NAMES

function warningsFrom(prediction: ClickPrediction): ActionWarning[] {
  return prediction.warnings.map((warning) => {
    const separator = warning.indexOf(':')
    return separator === -1
      ? { code: warning, message: warning }
      : { code: warning.slice(0, separator), message: warning.slice(separator + 1) }
  })
}

function dedupeWarnings(warnings: readonly ActionWarning[]): ActionWarning[] {
  const seen = new Set<string>()
  const result: ActionWarning[] = []
  for (const warning of warnings) {
    const key = `${warning.code}:${warning.message}`
    if (seen.has(key)) continue
    seen.add(key)
    result.push(warning)
  }
  return result
}

function predictionOptions(session: Session, options: ActionOptions) {
  return {
    profile: session.profile,
    prediction: options.prediction ?? session.predictionMode,
    gameMode: options.gameMode ?? session.gameMode,
    maxStackSize: (item: ItemStack) => session.items.maxStackSize(item),
    ...(session.componentHasher === undefined ? {} : { hasher: session.componentHasher }),
  }
}

function peekLegacyActionIds(session: Session, count: number): number[] {
  if (!session.profile.features.actionId) return []
  const ids: number[] = []
  let current = session.nextActionId
  for (let index = 0; index < count; index += 1) {
    current = current === 32767 ? 1 : current + 1
    ids.push(current)
  }
  return ids
}

interface ClickStep {
  readonly slot: number
  readonly button: number
  readonly mode: number
  readonly dragPhase?: 'start' | 'add' | 'end'
}

function stepsFor(prediction: ClickPrediction, input: ClickInput): ClickStep[] {
  if (prediction.drag !== undefined) {
    return prediction.drag.steps.map((step: DragStep) => ({
      slot: step.slot,
      button: step.button,
      mode: step.mode,
      dragPhase: step.phase,
    }))
  }
  const mode = CLICK_MODES.indexOf(prediction.mode)
  if (mode < 0) {
    throw new PacketValidationError(`unknown click mode "${prediction.mode}"`)
  }
  return [{ slot: input.slot ?? -999, button: input.button ?? 0, mode }]
}

function buildClickPlan(
  session: Session,
  kind: ActionKind,
  input: ClickInput,
  prediction: ClickPrediction,
): ActionPlan {
  const profile = session.profile
  const before = prediction.before
  const id = session.allocatePlanId()
  const steps = stepsFor(prediction, input)
  const legacyIds = peekLegacyActionIds(session, steps.length)
  // 1.21.5+ click slots are component hashes. Without a ComponentHasher the
  // wire encoding falls back to the documented safe mode (empty changedSlots,
  // null cursorItem), so the plan must not claim an exact prediction: the
  // server, not the simulator, decides the resulting slot contents.
  const hashedSafe =
    prediction.prediction === 'exact' &&
    profile.features.hashedClick &&
    session.componentHasher === undefined
  const exact = prediction.prediction === 'exact' && !hashedSafe
  const predictedDiff = diffSnapshots(before, prediction.after)
  const expected: StatePatch = exact ? predictedDiff : {}
  const planPrediction: 'exact' | 'server' = exact ? 'exact' : 'server'
  // A hashed-safe no-op is known from the semantic simulation and produces no
  // server packet. Do not leave it pending merely because the wire encoding is
  // server-authoritative for real changes.
  const emptyHashedSafe = hashedSafe && patchIsEmpty(predictedDiff)

  const warnings: ActionWarning[] = [...warningsFrom(prediction)]
  const intents: PacketIntent[] = steps.map((step, index) => {
    const last = index === steps.length - 1
    const { params, warnings: stepWarnings } = buildClickParams(profile, session.items, {
      windowId: before.windowId,
      slot: step.slot,
      button: step.button,
      mode: step.mode,
      before,
      ...(last
        ? {
            changedSlots: exact ? prediction.changedSlots : [],
            cursorItem: exact ? prediction.cursorItem : null,
          }
        : {}),
      ...(legacyIds[index] === undefined ? {} : { legacyActionId: legacyIds[index] }),
      ...(session.componentHasher === undefined ? {} : { hasher: session.componentHasher }),
    })
    warnings.push(...stepWarnings)

    return {
      direction: 'serverbound',
      name: profile.packets.click,
      params,
      meta: {
        actionId: id,
        windowId: before.windowId,
        slot: step.slot,
        mode: step.mode,
        button: step.button,
        ...(params.stateId === undefined ? {} : { stateId: params.stateId as number }),
        ...(legacyIds[index] === undefined ? {} : { legacyAction: legacyIds[index] }),
        ...(step.dragPhase === undefined ? {} : { dragPhase: step.dragPhase }),
      },
      ...(last && (expected.slots !== undefined || expected.cursor !== undefined)
        ? { expected }
        : {}),
    }
  })

  const lastLegacyId = legacyIds[legacyIds.length - 1]
  return new SemanticActionPlan({
    session,
    id,
    kind,
    intents,
    expected,
    // Modern exact predictions are optimistic: when the server agrees with
    // changedSlots/cursorItem it may send no confirmation packet at all.
    // Legacy transactions and server-authoritative clicks still need pending
    // confirmation. Later server corrections remain authoritative either way.
    requiresConfirmation: emptyHashedSafe
      ? false
      : !exact || profile.features.confirmation === 'transaction',
    prediction: planPrediction,
    warnings: dedupeWarnings(warnings),
    ...(lastLegacyId === undefined ? {} : { legacyActionId: lastLegacyId }),
    click: prediction,
  })
}

export function createClickAction(
  session: Session,
  kind: ActionKind,
  input: ClickInput,
  options: ActionOptions = {},
): ActionPlan {
  session.assertSynced()
  const before = session.state
  const prediction = predictClick(options.menu ?? session.menu, before, input, {
    ...predictionOptions(session, options),
  })
  return buildClickPlan(session, kind, input, prediction)
}

export function createDragAction(
  session: Session,
  input: DragActionInput,
): ActionPlan {
  session.assertSynced()
  const before = session.state
  const prediction = predictDrag(optionsMenu(session, input), before, input, {
    ...predictionOptions(session, input),
  })
  return buildClickPlan(session, 'drag', { ...input, mode: 'drag' }, prediction)
}

function optionsMenu(session: Session, options: ActionOptions) {
  return options.menu ?? session.menu
}

class SessionDragHandle implements DragHandle {
  readonly mouse: DragMouse
  readonly distribution: DragDistribution
  private readonly session: Session
  private readonly options: BeginDragActionInput
  private readonly painted: number[] = []
  private open = true

  constructor(session: Session, options: BeginDragActionInput) {
    this.session = session
    this.options = options
    const { mouse, distribution } = normalizeDrag(options.mouse, options.distribution)
    this.mouse = mouse
    this.distribution = distribution
  }

  get slots(): readonly number[] {
    return [...this.painted]
  }

  get active(): boolean {
    return this.open
  }

  addSlot(slot: number): this {
    if (!this.open) throw new PacketValidationError('drag handle is no longer active')
    if (!Number.isInteger(slot) || slot < 0 || slot >= this.session.state.slotCount) {
      throw new PacketValidationError('drag slot is outside the window', { slot })
    }
    if (this.painted.includes(slot)) {
      throw new PacketValidationError(`drag contains duplicate slot ${slot}`, { slot })
    }
    this.painted.push(slot)
    return this
  }

  end(): ActionPlan {
    if (!this.open) throw new PacketValidationError('drag handle is no longer active')
    if (this.painted.length === 0) {
      throw new PacketValidationError('drag requires at least one painted slot')
    }
    this.open = false
    return createDragAction(this.session, {
      ...this.options,
      slots: this.slots,
      mouse: this.mouse,
      distribution: this.distribution,
    })
  }

  cancel(): void {
    this.open = false
    this.painted.length = 0
  }
}

function normalizeDrag(
  mouse: DragMouse | undefined,
  distribution: DragDistribution | undefined,
): { mouse: DragMouse; distribution: DragDistribution } {
  if (mouse === undefined && distribution === undefined) {
    return { mouse: 'left', distribution: 'even' }
  }
  if (distribution === undefined) {
    return {
      mouse: mouse as DragMouse,
      distribution: mouse === 'left' ? 'even' : mouse === 'right' ? 'single' : 'creative',
    }
  }
  if (mouse === undefined) {
    return {
      mouse: distribution === 'even' ? 'left' : distribution === 'single' ? 'right' : 'middle',
      distribution,
    }
  }
  return { mouse, distribution }
}

export function createDragHandle(
  session: Session,
  options: BeginDragActionInput = {},
): DragHandle {
  session.assertSynced()
  return new SessionDragHandle(session, options)
}

export function createCloseAction(
  session: Session,
  options: CloseActionInput = {},
): ActionPlan {
  session.assertSynced()
  const profile = session.profile
  const before = session.state
  const id = session.allocatePlanId()
  const closeAction = options.closeAction ?? session.closeAction
  const outsideClick =
    options.dropCursorFirst === true ||
    (closeAction === 'outside_click_then_packet' && profile.features.actionId)

  const intents: PacketIntent[] = []
  const warnings: ActionWarning[] = []
  const legacyIds = peekLegacyActionIds(session, outsideClick ? 1 : 0)

  if (outsideClick) {
    const { params, warnings: clickWarnings } = buildClickParams(profile, session.items, {
      windowId: before.windowId,
      slot: -999,
      button: 0,
      mode: 0,
      before,
      changedSlots: [],
      cursorItem: null,
      ...(legacyIds[0] === undefined ? {} : { legacyActionId: legacyIds[0] }),
      ...(session.componentHasher === undefined ? {} : { hasher: session.componentHasher }),
    })
    warnings.push(...clickWarnings)
    intents.push({
      direction: 'serverbound',
      name: profile.packets.click,
      params,
      meta: {
        actionId: id,
        windowId: before.windowId,
        slot: -999,
        mode: 0,
        button: 0,
        ...(params.stateId === undefined ? {} : { stateId: params.stateId as number }),
        ...(legacyIds[0] === undefined ? {} : { legacyAction: legacyIds[0] }),
      },
    })
  }

  const params: Record<string, unknown> = { windowId: before.windowId }
  validatePacket(
    profile,
    { direction: 'serverbound', name: profile.packets.closeWindow, params },
    { slotCount: before.slotCount },
  )
  intents.push({
    direction: 'serverbound',
    name: profile.packets.closeWindow,
    params,
    meta: { actionId: id, windowId: before.windowId },
  })

  return new SemanticActionPlan({
    session,
    id,
    kind: 'close',
    intents,
    expected: {},
    requiresConfirmation: false,
    prediction: 'server',
    warnings: dedupeWarnings(warnings),
    onCommit: () => {
      session.closeWindowLocally()
    },
  })
}

function rawClickInput(params: Record<string, unknown>): ClickInput {
  const mode = params.mode
  const slot = params.slot
  const button = params.mouseButton
  if (!Number.isInteger(mode) || !Number.isInteger(slot) || !Number.isInteger(button)) {
    throw new PacketValidationError('window_click prediction requires integer mode, slot and button')
  }
  if (mode === 5) {
    throw new PacketValidationError(
      'raw drag packets cannot be predicted from a single step; pass an explicit StatePatch',
    )
  }
  return {
    mode: mode as ClickInput['mode'],
    slot: slot as number,
    button: button as number,
  }
}

export function createRawAction(session: Session, input: RawActionInput): ActionPlan {
  session.assertSynced()
  const profile = session.profile
  const before = session.state
  const name = normalizePacketName(input.name)
  if (!profile.hasPacket(name, 'serverbound')) {
    throw new PacketNotFoundError(name, 'serverbound', profile.version)
  }
  const params = cloneValue(input.params)
  const legacyIds = peekLegacyActionIds(session, 1)
  const isRawClick = name === profile.packets.click
  if (isRawClick && params.action === undefined && legacyIds[0] !== undefined) {
    params.action = legacyIds[0]
  }
  const rawLegacyAction =
    isRawClick && isIntegerParam(params.action) ? (params.action as number) : legacyIds[0]
  validatePacket(
    profile,
    { direction: 'serverbound', name, params },
    { slotCount: before.slotCount },
  )

  const id = session.allocatePlanId()
  let expected: StatePatch = {}
  let prediction: 'exact' | 'server' = 'server'
  let click: ClickPrediction | undefined
  const warnings: ActionWarning[] = []

  if (input.predict !== undefined && input.predict !== false) {
    if (typeof input.predict === 'object') {
      expected = cloneValue(input.predict)
      prediction = 'exact'
    } else if (name === profile.packets.click) {
      click = predictClick(optionsMenu(session, input), before, rawClickInput(params), {
        ...predictionOptions(session, input),
      })
      prediction = click.prediction
      expected = click.prediction === 'exact' ? diffSnapshots(before, click.after) : {}
      warnings.push(...warningsFrom(click))
    } else {
      throw new PacketValidationError(
        'predict: true is only supported for window_click; pass an explicit StatePatch',
        { name },
      )
    }
  }

  return new SemanticActionPlan({
    session,
    id,
    kind: 'raw',
    intents: [
      {
        direction: 'serverbound',
        name,
        params,
        meta: {
          actionId: id,
          windowId: before.windowId,
          ...(rawLegacyAction === undefined || !isRawClick
            ? {}
            : { legacyAction: rawLegacyAction }),
        },
      },
    ],
    expected,
    requiresConfirmation: input.predict !== undefined && input.predict !== false,
    prediction,
    warnings,
    ...(rawLegacyAction === undefined || !isRawClick
      ? {}
      : { legacyActionId: rawLegacyAction }),
    ...(click === undefined ? {} : { click }),
  })
}

function isIntegerParam(value: unknown): boolean {
  return typeof value === 'number' && Number.isInteger(value)
}
