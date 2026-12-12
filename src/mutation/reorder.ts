import { MutationLimitError, RuleValidationError } from '../util/errors.js'

/** Moves one element inside an ordered batch. Returns a new array. */
export function reorder<T>(packets: readonly T[], from: number, to: number): T[] {
  if (!Number.isInteger(from) || !Number.isInteger(to)) {
    throw new RuleValidationError('reorder indices must be integers', { from, to })
  }
  if (from < 0 || from >= packets.length || to < 0 || to >= packets.length) {
    throw new RuleValidationError('reorder indices are outside the batch', {
      from,
      to,
      length: packets.length,
    })
  }
  const result = [...packets]
  const [moved] = result.splice(from, 1)
  result.splice(to, 0, moved as T)
  return result
}

/**
 * Bounded reorder window for streaming proxies.
 *
 * Packets are held until `drain()`/`flush()`; `move()` changes the emission order. The buffer never
 * grows past `maxQueue`.
 */
export class ReorderBuffer<T> {
  readonly maxQueue: number
  private items: T[] = []

  constructor(options: { maxQueue?: number } = {}) {
    this.maxQueue = options.maxQueue ?? 16
  }

  get size(): number {
    return this.items.length
  }

  push(item: T): void {
    if (this.items.length >= this.maxQueue) {
      throw new MutationLimitError('reorderQueue', this.items.length + 1, this.maxQueue)
    }
    this.items.push(item)
  }

  move(from: number, to: number): void {
    this.items = reorder(this.items, from, to)
  }

  /** Removes and returns up to `count` packets in their current order. */
  drain(count = this.items.length): T[] {
    return this.items.splice(0, Math.max(0, count))
  }

  flush(): T[] {
    return this.drain()
  }

  reset(): void {
    this.items = []
  }
}
