import { PacketValidationError } from '../util/errors.js'
import type {
  DragDistribution,
  DragMouse,
  DragStep,
} from './types.js'

export interface DragButtons {
  readonly start: number
  readonly add: number
  readonly end: number
}

const BUTTONS: Readonly<Record<DragMouse, DragButtons>> = {
  left: { start: 0, add: 1, end: 2 },
  right: { start: 4, add: 5, end: 6 },
  middle: { start: 8, add: 9, end: 10 },
}

const MOUSE_FOR_DISTRIBUTION: Readonly<Record<DragDistribution, DragMouse>> = {
  even: 'left',
  single: 'right',
  creative: 'middle',
}

export function dragButtons(mouse: DragMouse): DragButtons {
  return BUTTONS[mouse]
}

export function dragDistributionFor(
  mouse: DragMouse | undefined,
  distribution: DragDistribution | undefined,
): { mouse: DragMouse; distribution: DragDistribution } {
  if (mouse === undefined && distribution === undefined) {
    return { mouse: 'left', distribution: 'even' }
  }
  if (mouse === undefined) {
    const derived = MOUSE_FOR_DISTRIBUTION[distribution as DragDistribution]
    return { mouse: derived, distribution: distribution as DragDistribution }
  }
  if (distribution === undefined) {
    const derived: DragDistribution =
      mouse === 'left' ? 'even' : mouse === 'right' ? 'single' : 'creative'
    return { mouse, distribution: derived }
  }
  const expected = MOUSE_FOR_DISTRIBUTION[distribution]
  if (expected !== mouse) {
    throw new PacketValidationError(
      `drag distribution "${distribution}" does not match mouse button "${mouse}"`,
      { mouse, distribution },
    )
  }
  return { mouse, distribution }
}

/** Vanilla quick-craft type: 0 = even, 1 = single, 2 = creative. */
export function dragType(distribution: DragDistribution): 0 | 1 | 2 {
  switch (distribution) {
    case 'even':
      return 0
    case 'single':
      return 1
    case 'creative':
      return 2
  }
}

/**
 * Complete wire sequence for a drag.
 *
 * Start and end are sent on slot -999; each painted slot gets one add packet.
 */
export function dragButtonSequence(
  mouse: DragMouse,
  paintedSlots: readonly number[],
): readonly DragStep[] {
  const buttons = dragButtons(mouse)
  const steps: DragStep[] = [
    { phase: 'start', slot: -999, button: buttons.start, mode: 5 },
  ]
  for (const slot of paintedSlots) {
    steps.push({ phase: 'add', slot, button: buttons.add, mode: 5 })
  }
  steps.push({ phase: 'end', slot: -999, button: buttons.end, mode: 5 })
  return steps
}

/** Alias for `dragButtonSequence` used by higher-level action planning. */
export const dragSequence = dragButtonSequence
