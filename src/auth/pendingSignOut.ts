import { AppState } from "react-native";
import * as Network from "expo-network";
import * as SecureStore from "expo-secure-store";
import { mobileLogout } from "./api";

/**
 * Sign-outs the server has not confirmed.
 *
 * Signing out never waits for the network: the phone forgets its tokens and
 * shows the sign-in screen. When the request did not get through, the session
 * lived on for up to 60 days, and this phone went on showing the notifications
 * of the person who had left. So the refresh token of such a sign-out is kept
 * here, and the request is sent again at the next start, when the app comes to
 * the front and when the network returns.
 *
 * Nobody is signed in with it again: loadTokens() does not read this entry.
 */
const KEY = "dosya.signOut.pending";

// The class of the live session's own entry (tokenStore.ts), so a backup
// restored onto another phone does not carry the token there.
const OPTIONS: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
};

/** Keeps the entry small enough for the keychain, whoever shares this phone. */
const MAX_PENDING = 10;

async function read(): Promise<string[]> {
  try {
    const list: unknown = JSON.parse((await SecureStore.getItemAsync(KEY)) ?? "[]");
    return Array.isArray(list) ? list.filter((t): t is string => typeof t === "string") : [];
  } catch {
    return [];
  }
}

// One change at a time: somebody can sign out while an older sign-out is being
// sent, and neither may overwrite what the other has just written.
let changes: Promise<void> = Promise.resolve();

function change(edit: (pending: string[]) => string[]): Promise<void> {
  changes = changes.then(async () => {
    try {
      const pending = edit(await read());
      if (pending.length > 0) await SecureStore.setItemAsync(KEY, JSON.stringify(pending), OPTIONS);
      else await SecureStore.deleteItemAsync(KEY);
    } catch {
      /* a store that cannot be written must not keep anybody signed in */
    }
  });
  return changes;
}

/** Keeps a sign-out the server did not confirm. Never rejects. */
export function rememberSignOut(refresh: string): Promise<void> {
  return change((pending) => [...pending.filter((t) => t !== refresh), refresh].slice(-MAX_PENDING));
}

let sending: Promise<void> | null = null;

/** Sends what is owed. What the server still does not confirm stays for the next time. */
function sendPendingSignOuts(): Promise<void> {
  sending ??= (async () => {
    for (const refresh of await read()) {
      try {
        await mobileLogout(refresh);
      } catch {
        continue;
      }
      await change((pending) => pending.filter((t) => t !== refresh));
    }
  })().finally(() => {
    sending = null;
  });
  return sending;
}

/** For the life of the app, from its start. Returns the stop. */
export function watchPendingSignOuts(): () => void {
  void sendPendingSignOuts();
  const app = AppState.addEventListener("change", (state) => {
    if (state === "active") void sendPendingSignOuts();
  });
  let network: { remove(): void } | null = null;
  try {
    network = Network.addNetworkStateListener((state) => {
      if (state.isConnected) void sendPendingSignOuts();
    });
  } catch {
    /* the start and the front still send it */
  }
  return () => {
    app.remove();
    network?.remove();
  };
}
