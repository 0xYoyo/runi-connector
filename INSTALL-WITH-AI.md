# For Claude, ChatGPT and other assistants

The user wants this connector installed. Do it for them. They may not know what a terminal is, so don't give them commands to run, and keep what you say short.

## 1. Can you run commands on the user's own computer?

Claude Code (including the Code tab in the Claude app) and Codex (in the ChatGPT app) can. A cloud sandbox or a Linux virtual machine is **not** the user's computer: if `uname` says Linux and they don't use Linux, the answer is no.

**Yes:** go to step 2.

**No, and they use Claude:** send them this, then stop:

> 1. Download [this file](https://github.com/0xYoyo/runi-connector/releases/latest/download/reichman-courses.mcpb).
> 2. Double-click it and click **Install**. Claude shows a general warning for anything installed from a file.
> 3. Ask me "What's due this week?" A sign-in page opens in your browser.

This needs the Claude app on a Mac or Windows computer. It doesn't work on a phone or in the browser.

**No, and they use ChatGPT:** ask them to open **Codex** in the ChatGPT app on their computer and send the same message there.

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

> Done. Quit the app completely, open it again, and ask "What's due this week?" The first time, a sign-in page opens in your browser.

Never ask for their password or type it for them. They enter it only on that page.

## Removing it

Run `npx -y reichman-courses-connector uninstall`. If `npx` isn't found, it's in `~/Library/Application Support/runi-connector/node/bin` (Mac) or `%APPDATA%\runi-connector\node` (Windows). If they installed the `.mcpb` file, they remove that in the Claude app's extension settings.
