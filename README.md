# wa — WhatsApp CLI

Read and search your own WhatsApp messages from the terminal. Uses [Baileys](https://github.com/WhiskeySockets/Baileys) to talk to WhatsApp directly over WebSocket (no browser, no Puppeteer) and stores messages locally in SQLite.

Everything stays on your machine — no third-party servers.

## Install

```bash
git clone https://github.com/trevhud/whatsapp-cli
cd whatsapp-cli
npm install
npm link   # installs the `wa` binary on your PATH
```

Requires Node 20+.

## First run

```bash
wa sync
```

On first run, a QR code prints in the terminal — scan it from **WhatsApp → Linked Devices** on your phone. The CLI keeps the session alive in `auth_store/` so subsequent runs skip the QR.

## Commands

| Command | Description |
|---|---|
| `wa sync` | Connect and sync recent history to the local SQLite DB |
| `wa fetch <name>` | Pull deeper history for a specific chat (`-n 100 -r 10` for more) |
| `wa chats` | List chats (`-u` unread, `-g` groups, `-q "name"` filter) |
| `wa read <name>` | Read messages from a chat (fuzzy match by name) |
| `wa search <query>` | Search all messages (`-c "chat"` to scope) |
| `wa status` | Show DB stats and last sync time |

## Data locations

- `data/whatsapp.db` — local SQLite message store
- `auth_store/` — WhatsApp session keys (keep private — treat like a password)

Both are gitignored. Never commit them or share them.

## License

MIT
