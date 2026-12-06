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
export {
  listMemories,
  readMemories,
  readMemory,
  renderList,
  type DocumentEntry,
  type Memory,
  type MemoryEntry,
  type MemoryListing,
} from "./read.ts";
