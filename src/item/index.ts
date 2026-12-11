export { createItemCodec } from './item-codec.js'
export type { ItemCodec, ItemCodecOptions } from './item-codec.js'
export {
  canonicalItem,
  componentData,
  componentEqual,
  componentsEqual,
  itemEqual,
  itemFingerprint,
  readComponent,
  readComponents,
  readHashedComponents,
} from './equality.js'
export type {
  ComponentHasher,
  HashContext,
  ItemComponents,
  ItemStack,
  SlotComponent,
  SlotScope,
} from './types.js'
