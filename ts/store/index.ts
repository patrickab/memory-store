/** Store surface: wave ts/store exports the memory store API here. */
export { defaultRoot, type StoreOptions } from "./paths.ts";
export type { MemoryFact } from "./memory.ts";
export {
  applyMemoryOps,
  createMemoryStore,
  type CreatedMemoryStore,
  type MemoryOp,
  type MemoryOpResult,
} from "./write.ts";
export {
  listMemories,
  readDocument,
  readMemories,
  readMemory,
  renderList,
  type DocumentEntry,
  type LogEntry,
  type Memory,
  type MemoryEntry,
  type MemoryListing,
} from "./read.ts";
