export type SlotScope = 'full' | 'click'

/**
 * One component patch entry.
 *
 * Full slots carry `data`; hashed click slots carry `hash`. A canonical item never carries both
 * for the same component.
 */
export interface SlotComponent {
  readonly type: string
  readonly data?: unknown
  readonly hash?: number
}

export interface ItemComponents {
  readonly added: readonly SlotComponent[]
  readonly removed: readonly string[]
}

/**
 * Canonical item representation.
 *
 * `raw` preserves the decoded wire value when the item came from a packet. It is ignored by
 * equality and fingerprints.
 */
export interface ItemStack {
  readonly itemId: number
  readonly count: number
  readonly name?: string
  /** Legacy metadata (pre-1.13). Modern damage is a component. */
  readonly damage?: number
  /** Pre-1.20.5 NBT payload. */
  readonly nbt?: unknown
  /** 1.20.5+ component patch. */
  readonly components?: ItemComponents
  readonly raw?: unknown
}

export interface HashContext {
  readonly version: string
  readonly itemId: number
  readonly componentType: string
}

/**
 * Computes the vanilla CRC32C hash of a component's codec value.
 *
 * Implementations must return a signed 32-bit integer. Throwing `HashUnavailableError` is
 * preferred over returning a placeholder hash.
 */
export interface ComponentHasher {
  hash(component: SlotComponent, context: HashContext): number
}
