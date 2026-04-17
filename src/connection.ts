import makeWASocket, {
  useMultiFileAuthState,
  fetchLatestBaileysVersion,
  makeCacheableSignalKeyStore,
  DisconnectReason,
  Browsers,
  type WASocket,
  type WAMessageContent,
} from "@whiskeysockets/baileys";
import { Boom } from "@hapi/boom";
import P from "pino";
import qrcode from "qrcode-terminal";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  initDatabase,
  storeMessages,
  storeMessage,
  storeChats,
  storeContacts,
  getDb,
  setSyncState,
} from "./store.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const AUTH_DIR = path.join(__dirname, "..", "auth_store");
const logger = P({ level: "silent" });

export interface SyncProgress {
  chats: number;
  contacts: number;
  messages: number;
  progress: number;
  done: boolean;
}

export async function connect(options?: {
  onProgress?: (p: SyncProgress) => void;
  waitForSync?: boolean;
}): Promise<WASocket> {
  initDatabase();

  const totals: SyncProgress = { chats: 0, contacts: 0, messages: 0, progress: 0, done: false };

  // Outer loop: reconnect on stream errors (expected during auth handshake)
  const MAX_RETRIES = 5;

  for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
    try {
      const sock = await attemptConnect(options, totals, attempt);
      return sock;
    } catch (err: any) {
      if (err.loggedOut) {
        throw new Error("Logged out. Delete auth_store/ and run `wa sync` again.");
      }
      if (err.retryable && attempt < MAX_RETRIES - 1) {
        console.log(`Reconnecting... (attempt ${attempt + 2}/${MAX_RETRIES})`);
        continue;
      }
      throw err;
    }
  }

  throw new Error("Max reconnection attempts reached.");
}

async function attemptConnect(
  options: { onProgress?: (p: SyncProgress) => void; waitForSync?: boolean } | undefined,
  totals: SyncProgress,
  attempt: number
): Promise<WASocket> {
  const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
  const { version } = await fetchLatestBaileysVersion();

  const sock = makeWASocket({
    version,
    logger,
    auth: {
      creds: state.creds,
      keys: makeCacheableSignalKeyStore(state.keys, logger),
    },
    browser: Browsers.macOS("Desktop"),
    syncFullHistory: true,
    shouldSyncHistoryMessage: () => true,
    markOnlineOnConnect: false,
    getMessage: async (key): Promise<WAMessageContent | undefined> => {
      try {
        const row = getDb()
          .prepare("SELECT raw_message FROM messages WHERE id = ? AND chat_jid = ?")
          .get(key.id, key.remoteJid) as { raw_message: string } | undefined;
        if (row?.raw_message) return JSON.parse(row.raw_message);
      } catch {}
      return undefined;
    },
  });

  return new Promise<WASocket>((resolve, reject) => {
    let connected = false;
    let syncTimeout: ReturnType<typeof setTimeout> | undefined;

    function resetSyncTimeout() {
      if (syncTimeout) clearTimeout(syncTimeout);
      if (options?.waitForSync) {
        syncTimeout = setTimeout(() => {
          if (!totals.done) {
            totals.done = true;
            setSyncState("last_sync", new Date().toISOString());
            options.onProgress?.({ ...totals, done: true });
            resolve(sock);
          }
        }, 8000);
      }
    }

    sock.ev.process(async (events) => {
      if (events["connection.update"]) {
        const { connection, lastDisconnect, qr } = events["connection.update"];

        if (qr && attempt === 0) {
          console.log("\nScan this QR code with WhatsApp:\n");
          qrcode.generate(qr, { small: true });
          console.log("Open WhatsApp > Settings > Linked Devices > Link a Device\n");
        }

        if (connection === "open" && !connected) {
          connected = true;
          if (!options?.waitForSync) {
            resolve(sock);
          }
          resetSyncTimeout();
        }

        if (connection === "close") {
          if (syncTimeout) clearTimeout(syncTimeout);
          const statusCode = (lastDisconnect?.error as Boom)?.output?.statusCode;

          if (statusCode === DisconnectReason.loggedOut) {
            reject(Object.assign(new Error("Logged out"), { loggedOut: true, retryable: false }));
          } else {
            // Stream error or other disconnect — retryable
            reject(
              Object.assign(
                new Error(lastDisconnect?.error?.message || "Connection closed"),
                { retryable: true, loggedOut: false }
              )
            );
          }
        }
      }

      if (events["creds.update"]) {
        await saveCreds();
      }

      if (events["messaging-history.set"]) {
        const { chats, contacts, messages, progress } =
          events["messaging-history.set"];

        if (chats.length) storeChats(chats);
        if (contacts.length) storeContacts(contacts);
        const stored = messages.length ? storeMessages(messages) : 0;

        totals.chats += chats.length;
        totals.contacts += contacts.length;
        totals.messages += stored;
        totals.progress = progress ?? totals.progress;

        options?.onProgress?.({ ...totals });
        resetSyncTimeout();

        if (progress && progress >= 100) {
          totals.done = true;
          setSyncState("last_sync", new Date().toISOString());
          options?.onProgress?.({ ...totals, done: true });
          if (options?.waitForSync && connected) resolve(sock);
        }
      }

      if (events["messages.upsert"]) {
        for (const msg of events["messages.upsert"].messages) {
          storeMessage(msg);
        }
      }

      if (events["contacts.upsert"]) storeContacts(events["contacts.upsert"]);
      if (events["contacts.update"]) storeContacts(events["contacts.update"] as any);
      if (events["chats.upsert"]) storeChats(events["chats.upsert"]);

      if (events["chats.update"]) {
        for (const update of events["chats.update"]) {
          if (update.id) {
            getDb().prepare(`
              UPDATE chats SET
                name = COALESCE(?, name),
                unread_count = COALESCE(?, unread_count),
                conversation_timestamp = COALESCE(?, conversation_timestamp)
              WHERE jid = ?
            `).run(
              (update as any).name || null,
              update.unreadCount ?? null,
              update.conversationTimestamp ? Number(update.conversationTimestamp) : null,
              update.id
            );
          }
        }
      }
    });
  });
}
