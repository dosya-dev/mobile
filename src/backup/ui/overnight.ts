import { clearManualStop, runBackup, stopBackup } from "@/backup/orchestrator";
import { setLastRunAt } from "@/backup/settings";

/** One overnight session: `done` settles when its pass is over or it was ended. */
export interface OvernightRun {
  done: Promise<void>;
  /** "user": the Stop button. "interrupted": unplugged, or the screen went away. */
  end(why: "user" | "interrupted"): void;
}

type SessionStarter = (opts?: { signal?: AbortSignal }) => Promise<unknown>;

/** The engine's own overnight session, or null in a build that has none. */
function sessionStarter(): SessionStarter | null {
  // Loaded on demand: background.ts defines the OS task at import, which a
  // screen should not pull in just to render.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const engine = require("@/backup/background") as { runOvernightSession?: SessionStarter };
  return typeof engine.runOvernightSession === "function" ? engine.runOvernightSession : null;
}

/** The ordinary manual pass over every destination, for a build without the session. */
async function plainPass(destinations: { id: string; name?: string }[], signal: AbortSignal): Promise<void> {
  for (const d of destinations) {
    if (signal.aborted) return;
    await runBackup(d.id, d.name);
  }
  if (!signal.aborted) await setLastRunAt(Math.floor(Date.now() / 1000));
}

export function startOvernightRun(destinations: { id: string; name?: string }[]): OvernightRun {
  const abort = new AbortController();
  clearManualStop(); // starting here re-arms automatic backup after a manual stop
  const session = sessionStarter();
  const done = (async () => {
    if (session) await session({ signal: abort.signal });
    else await plainPass(destinations, abort.signal);
  })();
  return {
    done,
    end(why) {
      if (abort.signal.aborted) return;
      abort.abort();
      if (why === "user") {
        stopBackup();
      } else if (!session) {
        // Nothing listens to the signal inside a plain run. The user did not
        // press Stop, so automatic backup must not stay latched off.
        stopBackup();
        clearManualStop();
      }
    },
  };
}
