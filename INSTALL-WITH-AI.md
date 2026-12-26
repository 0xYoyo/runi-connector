# For Claude, ChatGPT and other assistants

The user wants this connector installed. Do it for them. They may not know what a terminal is, so don't give them commands to run, and keep what you say short.

The goal: it works in the chats they normally use, and they do as little as possible.

## 1. Try it yourself first

Look at the tools you have in this chat and try to run the command in step 2 on their computer. If an app asks the user for permission, let it ask. Don't decide in advance that you can't, and don't send the user to another tab or app before you've tried.

One thing to check: `uname -s` (or `ver` on Windows) shows where your commands run. If it says Linux and they use a Mac or Windows, that shell is a sandbox and installing in it won't reach their app. See if another tool of yours reaches the computer. If the app or the user refuses something, don't work around it.

## 2. Run one command

Install only in the app they asked for. The names are `claude` (the Claude app), `chatgpt` (the ChatGPT app) and `claude-code`; you can give several. If they didn't say, use only the app you're in: from Claude's Code tab that's `claude`, which covers its normal chats and the Code tab; from ChatGPT it's `chatgpt`. Then say in one line that you can add it to the other app too.

It gets Node.js by itself if it's missing, needs no administrator password, and is safe to run again.

Mac (example for the Claude app):

```sh
curl -fsSL https://raw.githubusercontent.com/0xYoyo/runi-connector/main/install.sh | sh -s -- claude
```

Windows (PowerShell):

```powershell
$env:RUNI_APPS='claude'; irm https://raw.githubusercontent.com/0xYoyo/runi-connector/main/install.ps1 | iex
```

It needs internet access and writes outside the current project folder (the connector's own folder, and the settings of the Claude and ChatGPT apps). If your sandbox blocks that, ask for permission to run it outside the sandbox. You can read the script first: [install.sh](install.sh), [install.ps1](install.ps1).

## 3. Tell the user

The command prints where it was installed. Tell the user:

> Done. Quit the app completely, open it again, and ask "What's due this week?" The first time, a sign-in page opens in your browser.

In ChatGPT a new **Work** chat is enough. Its regular Chat tab doesn't receive tools that run on the computer, whoever made them (an open OpenAI bug, [#38162](https://github.com/openai/codex/issues/38162), checked 26 December 2026). Don't reinstall or change settings to fix that; use Work until OpenAI fixes it.

Never ask for their password or type it for them. They enter it only on that page.

## Only if you tried and couldn't

Say in one sentence what stopped you, then give the shortest way that's left:

- **Claude, paid plan:** they open the **Code** tab in the Claude app, choose **Local** and any folder, and send the same message there. No file, no warning, and afterwards it works in their normal chats.
- **Claude, free plan:** they download [this file](https://github.com/0xYoyo/runi-connector/releases/latest/download/reichman-courses.mcpb), double-click it and click **Install**. Claude shows a general warning for anything installed from a file.
- **ChatGPT:** they send the same message in the **Work** tab.

Use one way, not two, or the tools appear twice in Claude.

## Removing it

Run `npx -y reichman-courses-connector uninstall`, followed by the app names if it should go from only some of them. If `npx` isn't found, it's in `~/Library/Application Support/runi-connector/node/bin` (Mac) or `%APPDATA%\runi-connector\node` (Windows). If they installed the `.mcpb` file, they remove that in the Claude app's extension settings.
