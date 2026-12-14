import { diffSnapshots } from '../state/patch.js'
import { cloneSnapshot } from '../state/snapshot.js'
import type { GameMode, WindowSnapshot } from '../state/types.js'
import type { ItemStack } from '../item/types.js'
import { PacketValidationError, PredictionUnavailableError } from '../util/errors.js'
import { dragButtonSequence, dragDistributionFor, dragType } from './drag.js'
import { menuForSnapshot, resolveMenuDefinition } from './registry.js'
import {
  assertMenuLayout,
  cloneItem,
  defaultMayPickup,
  defaultMayPlace,
  expandRange,
  isComputedSlot,
  itemMaxStackSize,
  maxStackForSlot,
  sameItemType,
  slotDefinition,
  slotInRanges,
  withCount,
} from './slots.js'
import type {
  ClickInput,
  ClickMode,
  ClickModeName,
  ClickPrediction,
  DragDistribution,
  DragMouse,
  DragPrediction,
  MenuDefinition,
  PredictionMode,
  PredictionOptions,
  SlotContext,
} from './types.js'

const MODE_NAMES: readonly ClickModeName[] = [
  'pickup',
  'quickMove',
  'swap',
  'clone',
  'throw',
  'drag',
  'pickupAll',
]

const MODE_ALIASES: Readonly<Record<string, ClickModeName | undefined>> = {
  pickup: 'pickup',
  click: 'pickup',
  quickMove: 'quickMove',
  quick_move: 'quickMove',
  shiftClick: 'quickMove',
  shift_click: 'quickMove',
  swap: 'swap',
  hotbarSwap: 'swap',
  hotbar_swap: 'swap',
  clone: 'clone',
  middleClick: 'clone',
  middle_click: 'clone',
  throw: 'throw',
  drop: 'throw',
  drag: 'drag',
  quickCraft: 'drag',
  quick_craft: 'drag',
  pickupAll: 'pickupAll',
  pickup_all: 'pickupAll',
  doubleClick: 'pickupAll',
  double_click: 'pickupAll',
}

interface SimState {
  slots: (ItemStack | null)[]
  cursor: ItemStack | null
}

interface SimIssue {
  readonly code: string
  readonly message: string
}

interface SimContext {
  readonly menu: MenuDefinition
  readonly before: WindowSnapshot
  readonly gameMode: GameMode
  readonly options: PredictionOptions
  readonly itemMax: (item: ItemStack) => number
  readonly slotMax: (slot: number, item: ItemStack) => number
  readonly mayPlace: (slot: number, item: ItemStack | null) => boolean
  readonly mayPickup: (slot: number, item: ItemStack | null) => boolean
}

interface NormalizedClick {
  readonly mode: ClickModeName
  readonly slot: number
  readonly button: number
  readonly paintedSlots: readonly number[]
  readonly drag?: {
    readonly mouse: DragMouse
    readonly distribution: DragDistribution
  }
}

interface Simulation {
  readonly sim: SimState
  readonly issue?: SimIssue
  readonly drag?: DragPrediction
}

function fail(message: string, details?: Record<string, unknown>): never {
  throw new PacketValidationError(message, details)
}

function normalizeMode(mode: ClickMode): ClickModeName {
  if (typeof mode === 'number') {
    const name = MODE_NAMES[mode]
    if (name === undefined) {
      fail('click mode must be an integer between 0 and 6', { mode })
    }
    return name
  }
  const name = MODE_ALIASES[mode]
  if (name === undefined) {
    fail(`unknown click mode "${mode}"`, { mode })
  }
  return name
}

function readButton(input: ClickInput, mode: ClickModeName): number {
  const button = input.button
  if (button === undefined) {
    switch (mode) {
      case 'pickup':
      case 'quickMove':
      case 'throw':
      case 'pickupAll':
        return 0
      case 'clone':
        return 2
      case 'drag':
        return 0
      case 'swap':
        fail('swap requires a button (hotbar 0-8 or offhand 40)')
    }
  }
  if (!Number.isInteger(button)) {
    fail('button must be an integer', { button })
  }
  return button
}

function normalizeClick(
  menu: MenuDefinition,
  before: WindowSnapshot,
  input: ClickInput,
  gameMode: GameMode,
): NormalizedClick {
  if (input === null || typeof input !== 'object') {
    fail('click input must be an object')
  }
  const mode = normalizeMode(input.mode)

  if (mode === 'drag') {
    if (input.slot !== undefined && input.slot !== -999) {
      fail('drag uses `slots`, not a single slot', { slot: input.slot })
    }
    if (!Array.isArray(input.slots) || input.slots.length === 0) {
      fail('drag requires at least one painted slot')
    }
    const paintedSlots: number[] = []
    const seen = new Set<number>()
    for (const slot of input.slots) {
      if (!Number.isInteger(slot) || slot < 0 || slot >= before.slotCount) {
        fail('drag slot is outside the window', { slot, slotCount: before.slotCount })
      }
      if (seen.has(slot)) {
        fail(`drag contains duplicate slot ${slot}`, { slot })
      }
      seen.add(slot)
      paintedSlots.push(slot)
    }
    const { mouse, distribution } = dragDistributionFor(input.mouse, input.distribution)
    if (distribution === 'creative' && gameMode !== 'creative') {
      fail('middle drag is only available in creative mode', { gameMode })
    }
    const buttons = dragButtonSequence(mouse, [])
    const allowed = new Set([buttons[0]?.button, buttons[1]?.button, buttons[2]?.button])
    if (input.button !== undefined && !allowed.has(input.button)) {
      fail('drag button does not belong to the selected mouse button', {
        button: input.button,
        mouse,
      })
    }
    return {
      mode,
      slot: -999,
      button: buttons[0]?.button ?? 0,
      paintedSlots,
      drag: { mouse, distribution },
    }
  }

  const slot = input.slot
  if (slot === undefined || !Number.isInteger(slot)) {
    fail(`${mode} requires an integer slot`)
  }
  if (mode === 'pickup' && slot === -999) {
    const button = readButton(input, mode)
    if (button !== 0 && button !== 1) {
      fail('pickup outside the window accepts button 0 or 1', { button })
    }
    return { mode, slot, button, paintedSlots: [] }
  }
  if (slot < 0 || slot >= before.slotCount) {
    fail('slot is outside the window', { slot, slotCount: before.slotCount })
  }

  const button = readButton(input, mode)
  switch (mode) {
    case 'pickup':
    case 'throw':
    case 'pickupAll':
    case 'quickMove':
      if (button !== 0 && button !== 1) {
        fail(`${mode} accepts button 0 or 1`, { button })
      }
      break
    case 'swap':
      if (!(button >= 0 && button <= 8) && button !== 40) {
        fail('swap button must be a hotbar index 0-8 or 40 for offhand', { button })
      }
      if (button !== 40 && button > menu.hotbarRange.end - menu.hotbarRange.start) {
        fail('swap hotbar index is outside this menu', { button })
      }
      break
    case 'clone':
      if (button !== 2) fail('clone button must be 2', { button })
      if (gameMode !== 'creative') {
        fail('clone is only available in creative mode', { gameMode })
      }
      break
  }

  return { mode, slot, button, paintedSlots: [] }
}

function makeSim(before: WindowSnapshot): SimState {
  return {
    slots: before.slots.map((item) => cloneItem(item)),
    cursor: cloneItem(before.cursor),
  }
}

function toSnapshot(before: WindowSnapshot, sim: SimState): WindowSnapshot {
  const base = cloneSnapshot(before)
  return {
    ...base,
    slots: sim.slots.map((item) => cloneItem(item)),
    cursor: cloneItem(sim.cursor),
  }
}

function slotContext(ctx: SimContext, slot: number): SlotContext {
  const definition = slotDefinition(ctx.menu, slot)
  return {
    menu: ctx.menu,
    slot: definition,
    snapshot: ctx.before,
    ...(ctx.options.profile === undefined ? {} : { profile: ctx.options.profile }),
    gameMode: ctx.gameMode,
    maxStackSize: ctx.itemMax,
  }
}

function makeContext(
  menu: MenuDefinition,
  before: WindowSnapshot,
  gameMode: GameMode,
  options: PredictionOptions,
): SimContext {
  const itemMax = (item: ItemStack): number =>
    itemMaxStackSize(item, {
      ...(options.profile === undefined ? {} : { profile: options.profile }),
      ...(options.maxStackSize === undefined ? {} : { maxStackSize: options.maxStackSize }),
    })

  const slotMax = (slot: number, item: ItemStack): number =>
    maxStackForSlot(menu, slot, item, slotContext(context, slot))

  const mayPlace = (slot: number, item: ItemStack | null): boolean =>
    defaultMayPlace(menu, slotDefinition(menu, slot), item, slotContext(context, slot))

  const mayPickup = (slot: number, item: ItemStack | null): boolean =>
    defaultMayPickup(slotDefinition(menu, slot), item, slotContext(context, slot))

  const context: SimContext = {
    menu,
    before,
    gameMode,
    options,
    itemMax,
    slotMax,
    mayPlace,
    mayPickup,
  }
  return context
}

function applyPickup(
  sim: SimState,
  ctx: SimContext,
  slot: number,
  button: number,
): void {
  if (slot === -999) {
    const cursor = sim.cursor
    if (cursor === null) return
    if (button === 0) {
      sim.cursor = null
    } else {
      sim.cursor = withCount(cursor, cursor.count - 1)
    }
    return
  }

  const slotItem = sim.slots[slot] ?? null
  const cursor = sim.cursor

  if (slotItem === null) {
    if (cursor === null) return
    if (!ctx.mayPlace(slot, cursor)) return
    const limit = ctx.slotMax(slot, cursor)
    if (limit <= 0) return
    const amount = button === 0 ? Math.min(cursor.count, limit) : Math.min(1, limit)
    if (amount <= 0) return
    sim.slots[slot] = withCount(cursor, amount)
    sim.cursor = withCount(cursor, cursor.count - amount)
    return
  }

  if (!ctx.mayPickup(slot, slotItem)) return

  if (cursor === null) {
    const amount = button === 0 ? slotItem.count : Math.ceil(slotItem.count / 2)
    sim.cursor = withCount(slotItem, amount)
    sim.slots[slot] = withCount(slotItem, slotItem.count - amount)
    return
  }

  if (ctx.mayPlace(slot, cursor)) {
    if (sameItemType(slotItem, cursor)) {
      const limit = ctx.slotMax(slot, cursor)
      const space = Math.max(0, limit - slotItem.count)
      if (space <= 0) return
      const amount = button === 0 ? Math.min(cursor.count, space) : Math.min(1, space)
      if (amount <= 0) return
      sim.slots[slot] = withCount(slotItem, slotItem.count + amount)
      sim.cursor = withCount(cursor, cursor.count - amount)
      return
    }

    if (cursor.count <= ctx.slotMax(slot, cursor)) {
      sim.slots[slot] = cloneItem(cursor)
      sim.cursor = cloneItem(slotItem)
    }
    return
  }

  // A slot that refuses placement (a result or computed slot) can still feed a matching cursor.
  if (sameItemType(slotItem, cursor)) {
    const itemMax = ctx.itemMax(cursor)
    if (itemMax <= 1) return
    if (cursor.count + slotItem.count > itemMax) return
    sim.cursor = withCount(cursor, cursor.count + slotItem.count)
    sim.slots[slot] = null
  }
}

function applyThrow(
  sim: SimState,
  ctx: SimContext,
  slot: number,
  button: number,
): void {
  if (sim.cursor !== null) return
  const item = sim.slots[slot] ?? null
  if (item === null) return
  if (!ctx.mayPickup(slot, item)) return
  const amount = button === 0 ? 1 : item.count
  sim.slots[slot] = withCount(item, item.count - amount)
}

function applyClone(
  sim: SimState,
  ctx: SimContext,
  slot: number,
): void {
  if (sim.cursor !== null) return
  const item = sim.slots[slot] ?? null
  if (item === null) return
  sim.cursor = withCount(item, ctx.itemMax(item))
}

function firstEmptyInventorySlot(sim: SimState, ctx: SimContext): number | undefined {
  for (const range of [ctx.menu.hotbarRange, ctx.menu.inventoryRange]) {
    for (const slot of expandRange(range)) {
      if (sim.slots[slot] == null) return slot
    }
  }
  return undefined
}

/** `InventoryPlayer.addItemStackToInventory`: merge matching stacks, then empty slots. */
function addItemToInventory(
  sim: SimState,
  ctx: SimContext,
  item: ItemStack,
): ItemStack | null {
  const order = [
    ...expandRange(ctx.menu.hotbarRange),
    ...expandRange(ctx.menu.inventoryRange),
  ]
  let remaining: ItemStack | null = cloneItem(item)

  for (const slot of order) {
    if (remaining === null) break
    const existing = sim.slots[slot] ?? null
    if (existing === null || !sameItemType(existing, remaining)) continue
    if (!ctx.mayPlace(slot, remaining)) continue
    const limit = ctx.slotMax(slot, remaining)
    const space = Math.max(0, limit - existing.count)
    if (space <= 0) continue
    const amount = Math.min(space, remaining.count)
    if (amount <= 0) continue
    sim.slots[slot] = withCount(existing, existing.count + amount)
    remaining = withCount(remaining, remaining.count - amount)
  }

  while (remaining !== null) {
    let placed = false
    for (const slot of order) {
      if (sim.slots[slot] != null) continue
      if (!ctx.mayPlace(slot, remaining)) continue
      const limit = ctx.slotMax(slot, remaining)
      if (limit <= 0) continue
      const amount = Math.min(limit, remaining.count)
      if (amount <= 0) continue
      sim.slots[slot] = withCount(remaining, amount)
      remaining = withCount(remaining, remaining.count - amount)
      placed = true
      break
    }
    if (!placed) break
  }

  return remaining
}

function applySwap(
  sim: SimState,
  ctx: SimContext,
  slot: number,
  button: number,
): SimIssue | undefined {
  const target =
    button === 40 ? ctx.menu.offhandSlot : ctx.menu.hotbarRange.start + button
  if (target === undefined || target < 0 || target >= ctx.menu.slotCount) {
    return {
      code: 'OFFHAND_NOT_IN_WINDOW',
      message:
        button === 40
          ? `offhand is not part of window type ${ctx.menu.id}`
          : `hotbar slot ${button} is not part of window type ${ctx.menu.id}`,
    }
  }
  if (target === slot) return undefined

  const slotItem = sim.slots[slot] ?? null
  const targetItem = sim.slots[target] ?? null
  if (slotItem === null && targetItem === null) return undefined

  if (targetItem === null) {
    if (slotItem === null || !ctx.mayPickup(slot, slotItem)) return undefined
    sim.slots[slot] = null
    sim.slots[target] = cloneItem(slotItem)
    return undefined
  }

  if (slotItem === null) {
    if (!ctx.mayPlace(slot, targetItem)) return undefined
    const limit = ctx.slotMax(slot, targetItem)
    if (limit <= 0) return undefined
    if (targetItem.count > limit) {
      return {
        code: 'SWAP_OVERFLOW',
        message: 'the hotbar stack does not fit the target slot',
      }
    }
    sim.slots[slot] = cloneItem(targetItem)
    sim.slots[target] = null
    return undefined
  }

  if (!ctx.mayPickup(slot, slotItem)) return undefined

  if (ctx.mayPlace(slot, targetItem)) {
    const limit = ctx.slotMax(slot, targetItem)
    if (targetItem.count > limit) {
      return {
        code: 'SWAP_OVERFLOW',
        message: 'swapping would overflow into another player inventory slot',
      }
    }
    sim.slots[slot] = cloneItem(targetItem)
    sim.slots[target] = cloneItem(slotItem)
    return undefined
  }

  // The clicked slot cannot accept the hotbar item (result/armor/wrong-offhand). Vanilla moves
  // the hotbar item into the player inventory and puts the clicked item on the hotbar.
  if (firstEmptyInventorySlot(sim, ctx) === undefined) return undefined
  const saved = sim.slots.map((item) => cloneItem(item))
  sim.slots[slot] = null
  sim.slots[target] = cloneItem(slotItem)
  const remaining = addItemToInventory(sim, ctx, targetItem)
  if (remaining !== null) {
    sim.slots = saved
  }
  return undefined
}

function moveStackToRange(
  sim: SimState,
  ctx: SimContext,
  sourceSlot: number,
  stack: ItemStack,
  range: { readonly start: number; readonly end: number },
  reverse: boolean,
): ItemStack | null {
  let remaining: ItemStack | null = cloneItem(stack)
  if (remaining === null) return null

  for (const index of expandRange(range, reverse)) {
    if (remaining === null) break
    if (index === sourceSlot) continue
    const target = sim.slots[index] ?? null
    if (target === null || !sameItemType(target, remaining)) continue
    if (!ctx.mayPlace(index, remaining)) continue
    const limit = ctx.slotMax(index, remaining)
    const space = Math.max(0, limit - target.count)
    if (space <= 0) continue
    const amount = Math.min(space, remaining.count)
    if (amount <= 0) continue
    sim.slots[index] = withCount(target, target.count + amount)
    remaining = withCount(remaining, remaining.count - amount)
  }

  if (remaining !== null) {
    // Vanilla `moveItemStackTo` fills matching stacks first, then places the remainder in the
    // first empty slot that accepts it. It does not continue filling further empty slots.
    for (const index of expandRange(range, reverse)) {
      if (index === sourceSlot) continue
      if (sim.slots[index] != null) continue
      if (!ctx.mayPlace(index, remaining)) continue
      const limit = ctx.slotMax(index, remaining)
      if (limit <= 0) continue
      const amount = Math.min(limit, remaining.count)
      if (amount <= 0) continue
      sim.slots[index] = withCount(remaining, amount)
      remaining = withCount(remaining, remaining.count - amount)
      break
    }
  }

  return remaining
}

function applyQuickMove(
  sim: SimState,
  ctx: SimContext,
  slot: number,
): void {
  const item = sim.slots[slot] ?? null
  if (item === null) return
  if (!ctx.mayPickup(slot, item)) return
  const rule = ctx.menu.quickMove.find((candidate) => slotInRanges(slot, candidate.slots))
  if (rule === undefined) return

  let remaining: ItemStack | null = cloneItem(item)
  for (const target of rule.targets) {
    if (remaining === null) break
    remaining = moveStackToRange(
      sim,
      ctx,
      slot,
      remaining,
      target.range,
      target.reverse ?? false,
    )
  }
  sim.slots[slot] = remaining
}

function validateDragAdds(
  sim: SimState,
  ctx: SimContext,
  paintedSlots: readonly number[],
): ItemStack {
  const cursor = sim.cursor
  if (cursor === null) {
    fail('drag requires a non-empty cursor')
  }
  if (cursor.count < paintedSlots.length) {
    fail('cursor does not contain enough items for the painted slots', {
      cursor: cursor.count,
      slots: paintedSlots.length,
    })
  }
  for (const slot of paintedSlots) {
    const slotItem = sim.slots[slot] ?? null
    if (slotItem !== null && !sameItemType(slotItem, cursor)) {
      fail('drag slot contains a different item', { slot })
    }
    if (slotItem !== null && slotItem.count > ctx.itemMax(cursor)) {
      fail('drag slot already holds more than the cursor item max stack', { slot })
    }
    if (!ctx.mayPlace(slot, cursor)) {
      fail('drag slot does not accept the cursor item', { slot })
    }
  }
  return cursor
}

function applyDrag(
  sim: SimState,
  ctx: SimContext,
  paintedSlots: readonly number[],
  distribution: DragDistribution,
): void {
  const cursor = validateDragAdds(sim, ctx, paintedSlots)

  if (paintedSlots.length === 1 && distribution !== 'creative') {
    const slot = paintedSlots[0]
    if (slot === undefined) return
    applyPickup(sim, ctx, slot, distribution === 'even' ? 0 : 1)
    return
  }

  const type = dragType(distribution)
  const base =
    type === 0
      ? Math.floor(cursor.count / paintedSlots.length)
      : type === 1
        ? 1
        : ctx.itemMax(cursor)

  let remaining = cursor.count
  for (const slot of paintedSlots) {
    const existing = sim.slots[slot] ?? null
    const existingCount = existing?.count ?? 0
    const limit = ctx.slotMax(slot, cursor)
    const target = Math.min(existingCount + base, limit)
    const placed = target - existingCount
    if (placed <= 0) continue
    sim.slots[slot] = withCount(cursor, target)
    remaining -= placed
    if (remaining < 0) remaining = 0
  }
  sim.cursor = withCount(cursor, remaining)
}

function applyPickupAll(
  sim: SimState,
  ctx: SimContext,
  slot: number,
  button: number,
): void {
  let cursor = sim.cursor
  if (cursor === null) return

  const clicked = sim.slots[slot] ?? null
  // Counter-intuitive but verified against AbstractContainerMenu#clicked:
  // PICKUP_ALL returns early when the clicked slot has a pickup-able item.
  // An empty clicked slot (or one that denies pickup) starts the collection.
  if (clicked !== null && ctx.mayPickup(slot, clicked)) return

  const max = ctx.itemMax(cursor)
  if (cursor.count >= max) return

  const order =
    button === 0
      ? Array.from({ length: ctx.menu.slotCount }, (_, index) => index)
      : Array.from({ length: ctx.menu.slotCount }, (_, index) => ctx.menu.slotCount - 1 - index)

  for (let pass = 0; pass < 2; pass += 1) {
    for (const index of order) {
      cursor = sim.cursor
      if (cursor === null || cursor.count >= max) break
      const item = sim.slots[index] ?? null
      if (item === null || !sameItemType(item, cursor)) continue
      if (!ctx.mayPickup(index, item)) continue
      if (item.count > max) continue
      if (pass === 0 && item.count === ctx.itemMax(item)) continue
      const amount = Math.min(max - cursor.count, item.count)
      if (amount <= 0) continue
      sim.cursor = withCount(cursor, cursor.count + amount)
      sim.slots[index] = withCount(item, item.count - amount)
    }
  }
}

function simulate(
  menu: MenuDefinition,
  before: WindowSnapshot,
  click: NormalizedClick,
  gameMode: GameMode,
  options: PredictionOptions,
): Simulation {
  const ctx = makeContext(menu, before, gameMode, options)
  const sim = makeSim(before)
  let issue: SimIssue | undefined
  let drag: DragPrediction | undefined

  switch (click.mode) {
    case 'pickup':
      applyPickup(sim, ctx, click.slot, click.button)
      break
    case 'quickMove':
      applyQuickMove(sim, ctx, click.slot)
      break
    case 'swap':
      issue = applySwap(sim, ctx, click.slot, click.button)
      break
    case 'clone':
      applyClone(sim, ctx, click.slot)
      break
    case 'throw':
      applyThrow(sim, ctx, click.slot, click.button)
      break
    case 'drag': {
      const dragInput = click.drag
      if (dragInput === undefined) fail('drag metadata is missing')
      applyDrag(sim, ctx, click.paintedSlots, dragInput.distribution)
      drag = {
        mouse: dragInput.mouse,
        distribution: dragInput.distribution,
        paintedSlots: [...click.paintedSlots],
        steps: dragButtonSequence(dragInput.mouse, click.paintedSlots),
      }
      break
    }
    case 'pickupAll':
      applyPickupAll(sim, ctx, click.slot, click.button)
      break
  }

  return {
    sim,
    ...(issue === undefined ? {} : { issue }),
    ...(drag === undefined ? {} : { drag }),
  }
}

function resolveForPrediction(
  menu: MenuDefinition | string | undefined,
  before: WindowSnapshot,
  options: PredictionOptions,
): { readonly menu: MenuDefinition; readonly warnings: readonly string[] } {
  if (typeof menu === 'string') {
    return resolveMenuDefinition(menu, {
      ...(options.profile === undefined ? {} : { profile: options.profile }),
      slotCount: before.slotCount,
      ...(options.hasher === undefined ? {} : { hasher: options.hasher }),
    })
  }
  if (menu !== undefined) {
    assertMenuLayout(menu, before.slotCount)
    return { menu, warnings: [] }
  }
  return menuForSnapshot(before, {
    ...(options.profile === undefined ? {} : { profile: options.profile }),
    ...(options.hasher === undefined ? {} : { hasher: options.hasher }),
  })
}

function dragPredictionFor(click: NormalizedClick): DragPrediction | undefined {
  if (click.mode !== 'drag' || click.drag === undefined) return undefined
  return {
    mouse: click.drag.mouse,
    distribution: click.drag.distribution,
    paintedSlots: [...click.paintedSlots],
    steps: dragButtonSequence(click.drag.mouse, click.paintedSlots),
  }
}

function serverPrediction(
  menu: MenuDefinition,
  before: WindowSnapshot,
  click: NormalizedClick,
  warnings: readonly string[],
  drag?: DragPrediction,
): ClickPrediction {
  return {
    mode: click.mode,
    prediction: 'server',
    menu,
    before: cloneSnapshot(before),
    after: cloneSnapshot(before),
    changedSlots: [],
    cursorItem: null,
    warnings,
    ...(drag === undefined ? {} : { drag }),
  }
}

function exactPrediction(
  menu: MenuDefinition,
  before: WindowSnapshot,
  after: WindowSnapshot,
  click: NormalizedClick,
  warnings: readonly string[],
  drag?: DragPrediction,
): ClickPrediction {
  const diff = diffSnapshots(before, after)
  return {
    mode: click.mode,
    prediction: 'exact',
    menu,
    before: cloneSnapshot(before),
    after,
    changedSlots: diff.slots ?? [],
    cursorItem: cloneItem(after.cursor),
    warnings,
    ...(drag === undefined ? {} : { drag }),
  }
}

function checkPredictionMode(mode: PredictionMode | undefined): PredictionMode {
  const value = mode ?? 'auto'
  if (value !== 'exact' && value !== 'server' && value !== 'auto') {
    fail(`unknown prediction mode "${String(value)}"`, { prediction: value })
  }
  return value
}

/**
 * Predicts the after-state of one semantic click.
 *
 * `exact` mode throws `PredictionUnavailableError` when the menu or the affected slots are
 * server-authoritative. `auto` mode falls back to a server prediction and reports a warning.
 */
export function predictClick(
  menu: MenuDefinition | string | undefined,
  before: WindowSnapshot,
  input: ClickInput,
  options: PredictionOptions = {},
): ClickPrediction {
  const requested = checkPredictionMode(options.prediction)
  const resolution = resolveForPrediction(menu, before, options)
  const resolvedMenu = resolution.menu
  const gameMode = options.gameMode ?? before.gameMode
  const click = normalizeClick(resolvedMenu, before, input, gameMode)

  if (requested === 'server') {
    return serverPrediction(resolvedMenu, before, click, resolution.warnings, dragPredictionFor(click))
  }

  // Dropping the cursor is independent of the open menu and is always predictable.
  if (click.mode === 'pickup' && click.slot === -999) {
    const sim = makeSim(before)
    const ctx = makeContext(resolvedMenu, before, gameMode, options)
    applyPickup(sim, ctx, click.slot, click.button)
    return exactPrediction(
      resolvedMenu,
      before,
      toSnapshot(before, sim),
      click,
      resolution.warnings,
    )
  }

  if (resolvedMenu.prediction === 'server') {
    const reason = `menu ${resolvedMenu.id} is server-authoritative`
    if (requested === 'exact') {
      throw new PredictionUnavailableError(click.mode, reason)
    }
    return serverPrediction(resolvedMenu, before, click, [
      ...resolution.warnings,
      'SERVER_PREDICTION:menu',
    ], dragPredictionFor(click))
  }

  const simulation = simulate(resolvedMenu, before, click, gameMode, options)
  if (simulation.issue !== undefined) {
    if (requested === 'exact') {
      throw new PredictionUnavailableError(click.mode, simulation.issue.message)
    }
    return serverPrediction(
      resolvedMenu,
      before,
      click,
      [...resolution.warnings, `SERVER_PREDICTION:${simulation.issue.code.toLowerCase()}`],
      simulation.drag ?? dragPredictionFor(click),
    )
  }

  const after = toSnapshot(before, simulation.sim)
  const diff = diffSnapshots(before, after)
  const computed = (diff.slots ?? []).filter((entry) =>
    isComputedSlot(resolvedMenu, entry.slot),
  )
  if (computed.length > 0) {
    const slots = computed.map((entry) => entry.slot).join(', ')
    const reason = `the action changes computed slot(s) ${slots}`
    if (requested === 'exact') {
      throw new PredictionUnavailableError(click.mode, reason)
    }
    return serverPrediction(resolvedMenu, before, click, [
      ...resolution.warnings,
      'SERVER_PREDICTION:computed-slots',
    ], simulation.drag ?? dragPredictionFor(click))
  }

  return exactPrediction(
    resolvedMenu,
    before,
    after,
    click,
    resolution.warnings,
    simulation.drag,
  )
}

/** Convenience wrapper for a complete drag action. */
export function predictDrag(
  menu: MenuDefinition | string | undefined,
  before: WindowSnapshot,
  input: Omit<ClickInput, 'mode'> & { readonly slots: readonly number[] },
  options: PredictionOptions = {},
): ClickPrediction {
  return predictClick(menu, before, { ...input, mode: 'drag' }, options)
}

export { MODE_NAMES, MODE_ALIASES }
