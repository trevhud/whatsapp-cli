import { getDb, initDatabase } from "./store.js";

export interface ChatItem {
  jid: string;
  name: string;
  unread_count: number;
  last_message_time: number | null;
  last_message: string | null;
  is_group: number;
  message_count: number;
}

export interface MessageItem {
  id: string;
  chat_jid: string;
  sender_jid: string | null;
  sender_name: string | null;
  from_me: number;
  timestamp: number;
  message_type: string;
  content: string | null;
  chat_name?: string;
}

export function listChats(options?: {
  limit?: number;
  query?: string;
  unreadOnly?: boolean;
  groupsOnly?: boolean;
}): ChatItem[] {
  initDatabase();
  const { limit = 30, query, unreadOnly, groupsOnly } = options || {};

  const conditions: string[] = [];
  const params: any[] = [];

  if (query) {
    conditions.push(`LOWER(COALESCE(ch.name, ct.name, ct.notify, '')) LIKE LOWER(?)`);
    params.push(`%${query}%`);
  }
  if (unreadOnly) {
    conditions.push("ch.unread_count > 0");
  }
  if (groupsOnly) {
    conditions.push("ch.jid LIKE '%@g.us'");
  }

  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";

  const sql = `
    SELECT
      ch.jid,
      COALESCE(ch.name, ct.name, ct.notify, ct.phone_number, ch.jid) AS name,
      ch.unread_count,
      ch.conversation_timestamp AS last_message_time,
      (SELECT m.content FROM messages m WHERE m.chat_jid = ch.jid ORDER BY m.timestamp DESC LIMIT 1) AS last_message,
      CASE WHEN ch.jid LIKE '%@g.us' THEN 1 ELSE 0 END AS is_group,
      (SELECT COUNT(*) FROM messages m WHERE m.chat_jid = ch.jid) AS message_count
    FROM chats ch
    LEFT JOIN contacts ct ON ch.jid = ct.jid
    ${where}
    ORDER BY ch.conversation_timestamp DESC NULLS LAST
    LIMIT ?
  `;
  params.push(limit);

  return getDb().prepare(sql).all(...params) as ChatItem[];
}

export function findChat(query: string): ChatItem[] {
  return listChats({ query, limit: 10 });
}

export function getMessages(
  chatJid: string,
  options?: { limit?: number; before?: number }
): MessageItem[] {
  initDatabase();
  const { limit = 50, before } = options || {};

  let sql = `
    SELECT
      m.id, m.chat_jid, m.sender_jid,
      COALESCE(ct.name, ct.notify, ct.phone_number, m.sender_jid) AS sender_name,
      m.from_me, m.timestamp, m.message_type, m.content
    FROM messages m
    LEFT JOIN contacts ct ON m.sender_jid = ct.jid
    WHERE m.chat_jid = ?
  `;
  const params: any[] = [chatJid];

  if (before) {
    sql += " AND m.timestamp < ?";
    params.push(before);
  }

  sql += " ORDER BY m.timestamp ASC LIMIT ?";
  params.push(limit);

  return getDb().prepare(sql).all(...params) as MessageItem[];
}

export function searchMessages(
  query: string,
  options?: { chatJid?: string; limit?: number }
): (MessageItem & { chat_name: string })[] {
  initDatabase();
  const { chatJid, limit = 30 } = options || {};

  let sql = `
    SELECT
      m.id, m.chat_jid, m.sender_jid,
      COALESCE(ct.name, ct.notify, ct.phone_number, m.sender_jid) AS sender_name,
      m.from_me, m.timestamp, m.message_type, m.content,
      COALESCE(ch.name, ct2.name, ct2.notify, ch.jid) AS chat_name
    FROM messages m
    LEFT JOIN contacts ct ON m.sender_jid = ct.jid
    LEFT JOIN chats ch ON m.chat_jid = ch.jid
    LEFT JOIN contacts ct2 ON ch.jid = ct2.jid
    WHERE m.content LIKE ? COLLATE NOCASE
  `;
  const params: any[] = [`%${query}%`];

  if (chatJid) {
    sql += " AND m.chat_jid = ?";
    params.push(chatJid);
  }

  sql += " ORDER BY m.timestamp DESC LIMIT ?";
  params.push(limit);

  return getDb().prepare(sql).all(...params) as any[];
}

export function getOldestMessage(chatJid: string): { id: string; from_me: number; timestamp: number } | undefined {
  initDatabase();
  return getDb().prepare(`
    SELECT id, from_me, timestamp
    FROM messages
    WHERE chat_jid = ?
    ORDER BY timestamp ASC
    LIMIT 1
  `).get(chatJid) as any;
}

export function getMessageCount(chatJid: string): number {
  initDatabase();
  return (getDb().prepare("SELECT COUNT(*) as c FROM messages WHERE chat_jid = ?").get(chatJid) as any).c;
}

export function getStats(): { chats: number; contacts: number; messages: number; lastSync: string | null } {
  initDatabase();
  const chats = (getDb().prepare("SELECT COUNT(*) as c FROM chats").get() as any).c;
  const contacts = (getDb().prepare("SELECT COUNT(*) as c FROM contacts").get() as any).c;
  const messages = (getDb().prepare("SELECT COUNT(*) as c FROM messages").get() as any).c;
  const row = getDb().prepare("SELECT value FROM sync_state WHERE key = 'last_sync'").get() as any;
  return { chats, contacts, messages, lastSync: row?.value || null };
}
