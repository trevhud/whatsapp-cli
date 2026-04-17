import Database from "better-sqlite3";
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import type { WAMessage, Chat, Contact } from "@whiskeysockets/baileys";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.join(__dirname, "..", "data");
const DB_PATH = path.join(DATA_DIR, "whatsapp.db");

let db: Database.Database;

export function initDatabase(): Database.Database {
  if (db) return db;
  fs.mkdirSync(DATA_DIR, { recursive: true });

  db = new Database(DB_PATH);
  db.pragma("journal_mode = WAL");

  db.exec(`
    CREATE TABLE IF NOT EXISTS contacts (
      jid TEXT PRIMARY KEY,
      name TEXT,
      notify TEXT,
      phone_number TEXT,
      lid TEXT
    );

    CREATE TABLE IF NOT EXISTS chats (
      jid TEXT PRIMARY KEY,
      name TEXT,
      unread_count INTEGER DEFAULT 0,
      conversation_timestamp INTEGER,
      archived INTEGER DEFAULT 0,
      pinned INTEGER DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS messages (
      id TEXT NOT NULL,
      chat_jid TEXT NOT NULL,
      sender_jid TEXT,
      from_me INTEGER NOT NULL DEFAULT 0,
      timestamp INTEGER NOT NULL,
      message_type TEXT,
      content TEXT,
      raw_message TEXT,
      PRIMARY KEY (id, chat_jid)
    );

    CREATE INDEX IF NOT EXISTS idx_messages_chat_ts ON messages (chat_jid, timestamp DESC);
    CREATE INDEX IF NOT EXISTS idx_messages_content ON messages (content) WHERE content IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_chats_timestamp ON chats (conversation_timestamp DESC);

    CREATE TABLE IF NOT EXISTS sync_state (
      key TEXT PRIMARY KEY,
      value TEXT
    );
  `);

  return db;
}

export function getDb(): Database.Database {
  if (!db) initDatabase();
  return db;
}

// --- Extract text content from a WAMessage ---
function extractContent(msg: WAMessage): { type: string; text: string | null } {
  const m = msg.message;
  if (!m) return { type: "unknown", text: null };

  if (m.conversation) return { type: "text", text: m.conversation };
  if (m.extendedTextMessage?.text) return { type: "text", text: m.extendedTextMessage.text };
  if (m.imageMessage) return { type: "image", text: m.imageMessage.caption || null };
  if (m.videoMessage) return { type: "video", text: m.videoMessage.caption || null };
  if (m.audioMessage) return { type: "audio", text: null };
  if (m.documentMessage) return { type: "document", text: m.documentMessage.fileName || null };
  if (m.stickerMessage) return { type: "sticker", text: null };
  if (m.contactMessage) return { type: "contact", text: m.contactMessage.displayName || null };
  if (m.locationMessage) return { type: "location", text: m.locationMessage.address || null };
  if (m.pollCreationMessage) return { type: "poll", text: m.pollCreationMessage.name || null };
  if (m.reactionMessage) return { type: "reaction", text: m.reactionMessage.text || null };

  const viewOnce = m.viewOnceMessage?.message || m.viewOnceMessageV2?.message;
  if (viewOnce) {
    if (viewOnce.imageMessage) return { type: "image", text: "[view once]" };
    if (viewOnce.videoMessage) return { type: "video", text: "[view once]" };
  }

  return { type: Object.keys(m)[0] || "unknown", text: null };
}

// --- Batch store ---
const insertMessage = () =>
  getDb().prepare(`
    INSERT OR REPLACE INTO messages (id, chat_jid, sender_jid, from_me, timestamp, message_type, content, raw_message)
    VALUES (@id, @chat_jid, @sender_jid, @from_me, @timestamp, @message_type, @content, @raw_message)
  `);

export function storeMessages(msgs: WAMessage[]): number {
  const stmt = insertMessage();
  let count = 0;
  const tx = getDb().transaction((messages: WAMessage[]) => {
    for (const msg of messages) {
      if (!msg.key?.id || !msg.key?.remoteJid) continue;
      const { type, text } = extractContent(msg);
      stmt.run({
        id: msg.key.id,
        chat_jid: msg.key.remoteJid,
        sender_jid: msg.key.participant || (msg.key.fromMe ? null : msg.key.remoteJid),
        from_me: msg.key.fromMe ? 1 : 0,
        timestamp: Number(msg.messageTimestamp) || Math.floor(Date.now() / 1000),
        message_type: type,
        content: text,
        raw_message: JSON.stringify(msg.message),
      });
      count++;
    }
  });
  tx(msgs);
  return count;
}

export function storeMessage(msg: WAMessage): void {
  storeMessages([msg]);
}

export function storeChats(chats: Chat[]): void {
  const stmt = getDb().prepare(`
    INSERT INTO chats (jid, name, unread_count, conversation_timestamp, archived, pinned)
    VALUES (@jid, @name, @unread_count, @ts, @archived, @pinned)
    ON CONFLICT(jid) DO UPDATE SET
      name = COALESCE(excluded.name, chats.name),
      unread_count = COALESCE(excluded.unread_count, chats.unread_count),
      conversation_timestamp = COALESCE(excluded.conversation_timestamp, chats.conversation_timestamp),
      archived = COALESCE(excluded.archived, chats.archived),
      pinned = COALESCE(excluded.pinned, chats.pinned)
  `);
  const tx = getDb().transaction((items: Chat[]) => {
    for (const chat of items) {
      stmt.run({
        jid: chat.id,
        name: chat.name || (chat as any).displayName || null,
        unread_count: chat.unreadCount ?? 0,
        ts: chat.conversationTimestamp ? Number(chat.conversationTimestamp) : null,
        archived: chat.archived ? 1 : 0,
        pinned: chat.pinned ? 1 : 0,
      });
    }
  });
  tx(chats);
}

export function storeContacts(contacts: Contact[]): void {
  const stmt = getDb().prepare(`
    INSERT INTO contacts (jid, name, notify, phone_number, lid)
    VALUES (@jid, @name, @notify, @phone, @lid)
    ON CONFLICT(jid) DO UPDATE SET
      name = COALESCE(excluded.name, contacts.name),
      notify = COALESCE(excluded.notify, contacts.notify),
      phone_number = COALESCE(excluded.phone_number, contacts.phone_number),
      lid = COALESCE(excluded.lid, contacts.lid)
  `);
  const tx = getDb().transaction((items: Contact[]) => {
    for (const c of items) {
      stmt.run({
        jid: c.id,
        name: c.name || null,
        notify: c.notify || null,
        phone: (c as any).phoneNumber || null,
        lid: c.lid || null,
      });
    }
  });
  tx(contacts);
}

export function setSyncState(key: string, value: string): void {
  getDb()
    .prepare("INSERT OR REPLACE INTO sync_state (key, value) VALUES (?, ?)")
    .run(key, value);
}

export function getSyncState(key: string): string | undefined {
  const row = getDb()
    .prepare("SELECT value FROM sync_state WHERE key = ?")
    .get(key) as { value: string } | undefined;
  return row?.value;
}
