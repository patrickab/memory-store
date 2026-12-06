/**
 * Pid locks of the store and the logs: one writer process at a time per lock file. Linux only (`/proc`).
 * - A lock file holds `<pid> <start time>\n`; a holder that no longer runs leaves a stale lock the next `lockFile` takes over
 * - The lock is per process: in-process callers sharing a path must queue themselves
 */
import { link, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { ifMissing, isBusy, MemoryStoreError } from "./util.ts";

const RETRY_INTERVAL_MS = 20;
const LINK_ATTEMPTS = 2;

async function lockOwner(pid: number): Promise<string> {
  return `${pid} ${(await procStart(pid)) ?? "0"}\n`;
}

/** Start time of the running process `pid` (field 22 of /proc/<pid>/stat), null when it does not run. */
export async function procStart(pid: number): Promise<string | null> {
  try {
    const stat = await readFile(`/proc/${pid}/stat`, "utf8");
    // The fields after the name in parentheses (which may hold spaces), start time is the 20th of them.
    return stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19] ?? null;
  } catch {
    return null;
  }
}

/** Whether the lock text `<pid> <start time>` names a running process. */
async function isHolderAlive(text: string): Promise<boolean> {
  const [pid = "", start = ""] = text.trim().split(" ");
  if (pid === "") return false;
  return (await procStart(Number(pid))) === start;
}

/** Whether the lock file's holder still runs; false for a missing, empty or unreadable file. */
export async function lockHeld(path: string): Promise<boolean> {
  const text = await readFile(path, "utf8").catch(() => "");
  return isHolderAlive(text);
}

/**
 * Clears the way for another link attempt after one failed on the existing lock `path`; false while a live holder has it.
 * - A file that vanished is not removed: its holder released it, and a removal could delete a lock another process
 *   linked in that instant, giving two holders
 * - Only a file that exists and names no live holder is removed
 * - The stale file is first renamed to a unique name and its content checked again: a rename moves whatever is at
 *   `path` now, so a lock another process linked after our read is detected (and put back) instead of deleted blindly
 */
async function clearStaleLock(path: string): Promise<boolean> {
  const text = await ifMissing(readFile(path, "utf8"), null);
  if (text === null) return true;
  if (await isHolderAlive(text)) return false;
  const claimed = `${path}.${process.pid}.${crypto.randomUUID()}.stale`;
  try {
    await rename(path, claimed);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return true;
    throw error;
  }
  const claimedText = await readFile(claimed, "utf8");
  if (!(await isHolderAlive(claimedText))) {
    await rm(claimed, { force: true });
    return true;
  }
  // A live holder linked in between: give its lock back unless yet another lock took the place.
  await link(claimed, path).catch((error) => {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  });
  await rm(claimed, { force: true });
  return false;
}

/** Takes the lock file `path` for this process; throws MemoryStoreError("busy", busy) while a live process holds it. */
export async function lockFile(path: string, busy: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  // Written in full first, then linked: `link` fails on an existing lock, and no reader sees a half-written one.
  const temp = `${path}.${process.pid}.${crypto.randomUUID()}.tmp`;
  await writeFile(temp, await lockOwner(process.pid), "utf8");
  try {
    for (let attempt = 0; attempt < LINK_ATTEMPTS; attempt += 1) {
      try {
        await link(temp, path);
        return;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
      if (!(await clearStaleLock(path))) break;
    }
  } finally {
    await rm(temp, { force: true });
  }
  throw new MemoryStoreError("busy", busy);
}

/** Removes the lock file `path` if this process's pid is the one written in it; otherwise does nothing. */
export async function unlockFile(path: string): Promise<void> {
  const text = await readFile(path, "utf8").catch(() => "");
  if (text.split(" ")[0] === String(process.pid)) await rm(path, { force: true });
}

/** Runs `act` holding the lock file `path`, retrying while busy up to `waitMs`, then rethrows busy; an aborted `signal` ends the wait. */
export async function withLock<T>(
  path: string,
  busy: string,
  waitMs: number,
  act: () => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  const deadline = Date.now() + waitMs;
  for (;;) {
    try {
      await lockFile(path, busy);
      break;
    } catch (error) {
      if (!isBusy(error) || Date.now() > deadline || signal?.aborted) throw error;
      await Bun.sleep(RETRY_INTERVAL_MS);
    }
  }
  try {
    return await act();
  } finally {
    await unlockFile(path);
  }
}
