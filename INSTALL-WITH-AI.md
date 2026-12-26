# For Claude, ChatGPT and other assistants

The user wants this connector installed. Do it for them. They may not know what a terminal is, so don't give them commands to run, and keep what you say short.

The goal: it works in the chats they normally use, and they do as little as possible.

## 1. Try it yourself first

Look at the tools you have in this chat and try to run the command in step 2 on their computer. If an app asks the user for permission, let it ask. Don't decide in advance that you can't, and don't send the user to another tab or app before you've tried.

One thing to check: `uname -s` (or `ver` on Windows) shows where your commands run. If it says Linux and they use a Mac or Windows, that shell is a sandbox and installing in it won't reach their app. See if another tool of yours reaches the computer. If the app or the user refuses something, don't work around it.

## 2. Run one command

It gets Node.js by itself if it's missing, needs no administrator password, and is safe to run again.

Mac:

```sh
curl -fsSL https://raw.githubusercontent.com/0xYoyo/runi-connector/main/install.sh | sh
```

Windows (PowerShell):

```powershell
irm https://raw.githubusercontent.com/0xYoyo/runi-connector/main/install.ps1 | iex
```

It needs internet access and writes outside the current project folder (the connector's own folder, and the settings of the Claude and ChatGPT apps). If your sandbox blocks that, ask for permission to run it outside the sandbox. You can read the script first: [install.sh](install.sh), [install.ps1](install.ps1).

## 3. Tell the user

The command prints which apps it set up. Tell the user:

> Done. Start a new chat and ask "What's due this week?" The first time, a sign-in page opens in your browser.

If the new chat doesn't see it, they quit the app completely and reopen it. Still not there in ChatGPT? Try a chat in **Work**: on 26 December 2026, with a free account, Work saw it and the Chat tab didn't.

Never ask for their password or type it for them. They enter it only on that page.

## Only if you tried and couldn't

Say in one sentence what stopped you, then give the shortest way that's left:

- **Claude app:** download [this file](https://github.com/0xYoyo/runi-connector/releases/latest/download/reichman-courses.mcpb), double-click it, click **Install**. It then works in regular chats. Claude shows a general warning for anything installed from a file.
- **ChatGPT app:** send the same message in **Work** (at the top of the app), where installing by itself has worked.

## Removing it

Run `npx -y reichman-courses-connector uninstall`. If `npx` isn't found, it's in `~/Library/Application Support/runi-connector/node/bin` (Mac) or `%APPDATA%\runi-connector\node` (Windows). If they installed the `.mcpb` file, they remove that in the Claude app's extension settings.
