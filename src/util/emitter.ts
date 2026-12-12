export type EventMap = object
export type EventListener<T> = (payload: T) => void

interface ListenerEntry {
  readonly listener: EventListener<unknown>
  readonly once: boolean
}

/**
 * Minimal typed event emitter.
 *
 * The core avoids Node's EventEmitter so it can run in browsers and workers without a shim.
 * Listener errors propagate, matching Node's default behavior.
 */
export class TypedEmitter<Events extends EventMap> {
  private readonly listeners = new Map<keyof Events, Set<ListenerEntry>>()

  on<K extends keyof Events>(event: K, listener: EventListener<Events[K]>): this {
    return this.add(event, listener, false)
  }

  once<K extends keyof Events>(event: K, listener: EventListener<Events[K]>): this {
    return this.add(event, listener, true)
  }

  off<K extends keyof Events>(event: K, listener: EventListener<Events[K]>): this {
    const set = this.listeners.get(event)
    if (!set) return this
    for (const entry of set) {
      if (entry.listener === (listener as EventListener<unknown>)) set.delete(entry)
    }
    if (set.size === 0) this.listeners.delete(event)
    return this
  }

  removeAllListeners(event?: keyof Events): this {
    if (event === undefined) this.listeners.clear()
    else this.listeners.delete(event)
    return this
  }

  listenerCount(event: keyof Events): number {
    return this.listeners.get(event)?.size ?? 0
  }

  emit<K extends keyof Events>(event: K, payload: Events[K]): void {
    const set = this.listeners.get(event)
    if (!set || set.size === 0) return
    for (const entry of [...set]) {
      if (entry.once) set.delete(entry)
      entry.listener(payload)
    }
    if (set.size === 0) this.listeners.delete(event)
  }

  private add<K extends keyof Events>(
    event: K,
    listener: EventListener<Events[K]>,
    once: boolean,
  ): this {
    let set = this.listeners.get(event)
    if (!set) {
      set = new Set()
      this.listeners.set(event, set)
    }
    set.add({ listener: listener as EventListener<unknown>, once })
    return this
  }
}
