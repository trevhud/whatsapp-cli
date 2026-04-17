#!/usr/bin/env tsx

import { program } from "commander";
import chalk from "chalk";
import ora from "ora";
import { connect } from "./connection.js";
import { listChats, findChat, getMessages, searchMessages, getStats, getOldestMessage, getMessageCount } from "./queries.js";
import { formatChat, formatMessage, truncate } from "./format.js";

program
  .name("wa")
  .description("CLI for reading WhatsApp messages")
  .version("2.0.0");

// ── sync ───────────────────────────────────────────────────────
program
  .command("sync")
  .description("Connect to WhatsApp and sync message history to local DB")
  .action(async () => {
    const spinner = ora("Connecting to WhatsApp...").start();

    const sock = await connect({
      waitForSync: true,
      onProgress: (p) => {
        if (p.done) {
          spinner.succeed(
            `Sync complete: ${p.chats} chats, ${p.contacts} contacts, ${p.messages} messages`
          );
        } else {
          spinner.text = `Syncing... ${p.messages} messages, ${p.chats} chats (${p.progress}%)`;
        }
      },
    });

    await sock.end(undefined);
    process.exit(0);
  });

// ── chats ──────────────────────────────────────────────────────
program
  .command("chats")
  .description("List chats (from local DB — run `wa sync` first)")
  .option("-n, --limit <n>", "Number of chats to show", "30")
  .option("-g, --groups", "Show only group chats")
  .option("-u, --unread", "Show only chats with unread messages")
  .option("-q, --query <text>", "Filter chats by name")
  .action(async (opts) => {
    ensureSynced();
    const chats = listChats({
      limit: parseInt(opts.limit),
      groupsOnly: opts.groups,
      unreadOnly: opts.unread,
      query: opts.query,
    });

    if (chats.length === 0) {
      console.log(chalk.yellow("\nNo chats found. Run `wa sync` first.\n"));
      return;
    }

    console.log(chalk.bold(`\nChats (${chats.length}):\n`));
    for (let i = 0; i < chats.length; i++) {
      console.log(formatChat(chats[i], i));
    }
    console.log();
  });

// ── read ───────────────────────────────────────────────────────
program
  .command("read <name>")
  .description("Read messages from a chat matching <name>")
  .option("-n, --limit <n>", "Number of messages to show", "50")
  .action(async (name, opts) => {
    ensureSynced();
    const matches = findChat(name);

    if (matches.length === 0) {
      console.log(chalk.red(`\nNo chat found matching "${name}"\n`));
      return;
    }

    // If multiple matches, show them and use the first
    if (matches.length > 1) {
      console.log(chalk.dim(`\nMultiple matches (using first):`));
      for (const m of matches) {
        console.log(chalk.dim(`  - ${m.name} (${m.message_count} msgs)`));
      }
    }

    const chat = matches[0];
    console.log(chalk.bold(`\n--- ${chat.name} ---\n`));

    const messages = getMessages(chat.jid, { limit: parseInt(opts.limit) });

    if (messages.length === 0) {
      console.log(chalk.yellow("No messages synced for this chat."));
      console.log(chalk.dim("Run `wa sync` to fetch message history.\n"));
      return;
    }

    for (const msg of messages) {
      console.log(formatMessage(msg));
    }
    console.log(chalk.dim(`\n--- ${messages.length} messages ---\n`));
  });

// ── search ─────────────────────────────────────────────────────
program
  .command("search <query>")
  .description("Search messages")
  .option("-c, --chat <name>", "Limit search to a specific chat")
  .option("-n, --limit <n>", "Max results", "30")
  .action(async (query, opts) => {
    ensureSynced();
    let chatJid: string | undefined;

    if (opts.chat) {
      const matches = findChat(opts.chat);
      if (matches.length === 0) {
        console.log(chalk.red(`\nNo chat found matching "${opts.chat}"\n`));
        return;
      }
      chatJid = matches[0].jid;
      console.log(chalk.dim(`\nSearching in: ${matches[0].name}`));
    }

    const results = searchMessages(query, { chatJid, limit: parseInt(opts.limit) });

    if (results.length === 0) {
      console.log(chalk.yellow(`\nNo messages matching "${query}"\n`));
      return;
    }

    console.log(chalk.bold(`\nFound ${results.length} messages:\n`));
    for (const msg of results) {
      const chatLabel = chalk.dim(`[${truncate(msg.chat_name || "?", 25)}]`);
      console.log(`${chatLabel} ${formatMessage(msg)}`);
    }
    console.log();
  });

// ── fetch ──────────────────────────────────────────────────────
program
  .command("fetch <name>")
  .description("Fetch deeper message history for a specific chat from your phone")
  .option("-n, --count <n>", "Number of messages to request per batch", "50")
  .option("-r, --rounds <n>", "Number of fetch rounds (each requests --count msgs)", "5")
  .action(async (name, opts) => {
    ensureSynced();
    const matches = findChat(name);

    if (matches.length === 0) {
      console.log(chalk.red(`\nNo chat found matching "${name}"\n`));
      return;
    }

    if (matches.length > 1) {
      console.log(chalk.dim(`\nMultiple matches (using first):`));
      for (const m of matches) {
        console.log(chalk.dim(`  - ${m.name} (${m.message_count} msgs)`));
      }
    }

    const chat = matches[0];
    const countBefore = getMessageCount(chat.jid);
    console.log(chalk.bold(`\nFetching history for: ${chat.name}`));
    console.log(chalk.dim(`Currently have ${countBefore} messages in DB\n`));

    const spinner = ora("Connecting to WhatsApp...").start();

    const sock = await connect({ waitForSync: false });
    spinner.succeed("Connected");

    const batchSize = parseInt(opts.count);
    const rounds = parseInt(opts.rounds);

    // Wait a moment for connection to stabilize
    await new Promise((r) => setTimeout(r, 2000));

    for (let i = 0; i < rounds; i++) {
      const oldest = getOldestMessage(chat.jid);

      if (!oldest) {
        console.log(chalk.yellow("No messages in DB for this chat to paginate from."));
        console.log(chalk.dim("Requesting initial history..."));

        // Try requesting without a cursor
        try {
          await (sock as any).fetchMessageHistory(batchSize, { remoteJid: chat.jid, id: "", fromMe: false }, 0);
        } catch (err: any) {
          console.log(chalk.red(`Request failed: ${err.message}`));
        }
        // Wait for response
        await new Promise((r) => setTimeout(r, 5000));
        continue;
      }

      const roundSpinner = ora(`Round ${i + 1}/${rounds}: requesting ${batchSize} messages before ${new Date(oldest.timestamp * 1000).toLocaleDateString()}...`).start();

      try {
        await (sock as any).fetchMessageHistory(
          batchSize,
          {
            remoteJid: chat.jid,
            id: oldest.id,
            fromMe: Boolean(oldest.from_me),
          },
          oldest.timestamp
        );
      } catch (err: any) {
        roundSpinner.fail(`Request failed: ${err.message}`);
        break;
      }

      // Wait for the on-demand sync response to arrive and be stored
      await new Promise((r) => setTimeout(r, 5000));

      const countNow = getMessageCount(chat.jid);
      const fetched = countNow - countBefore;
      roundSpinner.succeed(`Round ${i + 1}: ${countNow} messages total (+${fetched} new)`);

      // If no new messages came in, stop
      if (countNow === countBefore && i > 0) {
        console.log(chalk.dim("No new messages received, stopping."));
        break;
      }
    }

    const countAfter = getMessageCount(chat.jid);
    console.log(chalk.bold(`\nDone: ${countAfter} messages (was ${countBefore}, +${countAfter - countBefore} new)\n`));

    await sock.end(undefined);
    process.exit(0);
  });

// ── status ─────────────────────────────────────────────────────
program
  .command("status")
  .description("Show sync status and database stats")
  .action(() => {
    const stats = getStats();
    console.log(chalk.bold("\nWhatsApp CLI Status:\n"));
    console.log(`  Chats:    ${stats.chats}`);
    console.log(`  Contacts: ${stats.contacts}`);
    console.log(`  Messages: ${stats.messages}`);
    console.log(`  Last sync: ${stats.lastSync || chalk.yellow("never — run `wa sync`")}`);
    console.log();
  });

function ensureSynced() {
  const stats = getStats();
  if (!stats.lastSync) {
    console.log(chalk.yellow("\nNo data yet. Run `wa sync` first to download your messages.\n"));
    process.exit(1);
  }
}

program.parse();
