# For Claude, ChatGPT and other assistants

The user wants this connector installed. Do it for them. They may not know what a terminal is, so don't give them commands to run, and keep what you say short.

## 1. Do your commands run directly on the user's computer?

Check instead of assuming; the apps change. Run `uname -s` (or `ver` on Windows).

- `Darwin` on a Mac, or Windows itself: **yes**, go to step 2. This is the case in **Work** and **Codex** in the ChatGPT app, and in Claude Code.
- `Linux` when they use a Mac or Windows, or you can't run commands: **no**. You're in the cloud or in an isolated virtual machine, even if you can read some of their folders. Installing there does nothing for them. This is the case in regular Claude chats and in ChatGPT's Chat tab.

**If no, and they use Claude,** send them this, then stop:

> 1. Download [this file](https://github.com/0xYoyo/runi-connector/releases/latest/download/reichman-courses.mcpb).
> 2. Double-click it and click **Install**. Claude shows a general warning for anything installed from a file.
> 3. Start a new chat and ask "What's due this week?" A sign-in page opens in your browser.

This needs the Claude app on a Mac or Windows computer. It then works in their regular chats.

**If no, and they use ChatGPT,** ask them to open the ChatGPT app on their computer, choose **Work** at the top, and send the same message there.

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

In ChatGPT it has to be a new **Work** (or Codex) chat; the Chat tab can't use it. If the new chat doesn't see it, or in the Claude app, they quit the app completely and reopen it.

Never ask for their password or type it for them. They enter it only on that page.

## Removing it

Run `npx -y reichman-courses-connector uninstall`. If `npx` isn't found, it's in `~/Library/Application Support/runi-connector/node/bin` (Mac) or `%APPDATA%\runi-connector\node` (Windows). If they installed the `.mcpb` file, they remove that in the Claude app's extension settings.
