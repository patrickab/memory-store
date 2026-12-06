/** Store surface: wave ts/store exports the memory store API here. */
export { defaultRoot, type StoreOptions } from "./paths.ts";
export type { MemoryFact } from "./memory.ts";
export {
  applyMemoryOps,
  createMemoryStore,
  moveMemoryStore,
  type CreatedMemoryStore,
  type MemoryOp,
  type MemoryOpResult,
} from "./write.ts";
