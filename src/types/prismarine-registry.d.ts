declare module 'prismarine-registry' {
  export interface Registry {
    version: string
    supportFeature(feature: string): boolean
    items: Record<string, unknown>
    itemsByName: Record<string, unknown>
    blocks: Record<string, unknown>
    [key: string]: unknown
  }

  const registry: (version: string) => Registry
  export default registry
}
