import chalk from "chalk";
import type { ChatItem, MessageItem } from "./queries.js";

export function formatTimestamp(ts: number): string {
  const date = new Date(ts * 1000);
  const now = new Date();
  const isToday = date.toDateString() === now.toDateString();
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  const isYesterday = date.toDateString() === yesterday.toDateString();

  const time = date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

  if (isToday) return time;
  if (isYesterday) return `Yesterday ${time}`;
  return date.toLocaleDateString([], { month: "short", day: "numeric" }) + " " + time;
}

export function formatChat(chat: ChatItem, index: number): string {
  const num = chalk.dim(`${String(index + 1).padStart(3)}.`);
  const name = chat.is_group ? chalk.yellow(chat.name) : chalk.white(chat.name);
  const unread = chat.unread_count > 0 ? chalk.red(` (${chat.unread_count})`) : "";
  const count = chalk.dim(` [${chat.message_count} msgs]`);
  const time = chat.last_message_time ? chalk.dim(` ${formatTimestamp(chat.last_message_time)}`) : "";
  const preview = chat.last_message
    ? chalk.dim(`  ${truncate(chat.last_message, 50)}`)
    : "";

  return `${num} ${name}${unread}${count}${time}\n     ${preview}`;
}

export function formatMessage(msg: MessageItem): string {
  const time = chalk.dim(formatTimestamp(msg.timestamp));
  const sender = msg.from_me
    ? chalk.green("You")
    : chalk.cyan(msg.sender_name || "Unknown");

  let body: string;
  if (msg.content) {
    body = msg.content;
  } else if (msg.message_type && msg.message_type !== "text") {
    body = chalk.italic.dim(`[${msg.message_type}]`);
  } else {
    body = chalk.italic.dim("[empty]");
  }

  return `${time}  ${sender}: ${body}`;
}

export function truncate(str: string, len = 60): string {
  const clean = str.replace(/\n/g, " ");
  return clean.length > len ? clean.slice(0, len - 1) + "..." : clean;
}
