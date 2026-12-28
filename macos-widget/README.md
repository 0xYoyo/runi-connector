# macOS course widget

Add **Reichman Courses** from the Mac's **Edit Widgets** gallery. The small size shows the next Moodle assignment. The medium size shows up to two and can include a short excerpt from a related Piazza post. Each deadline shows the Israel-local date, time and days remaining. Clicking an assignment opens Moodle. A question on Piazza is never displayed as an instruction. The connector currently reads post bodies, so a clarification posted only in a reply can be missed.

## Install on your Mac

The standalone installer is for macOS 14 or later. Once a maintainer publishes a signed package, download the `.pkg` for your Mac from the project's [Releases](https://github.com/0xYoyo/runi-connector/releases). Choose `arm64` for Apple Silicon or `x86_64` for Intel. You can check your chip in **About This Mac**.

1. Double-click the package and install it for your user account.
2. In Finder, press **Shift-Command-H**, open **Applications**, then **Reichman Courses**. Choose **Connect accounts…**, complete the browser sign-in and return to the app to click **Done**. Piazza is optional. The connector stores your login in your Mac's Keychain.
3. Right-click the desktop, choose **Edit Widgets**, and add **Reichman Courses**. The footer shows when it last fetched data. Open the app and choose **Refresh now** for a manual update.

The package includes the native widget, the connector and its Node and Python runtimes. Students only need the package and their own Reichman login. Installing a later signed version replaces the app in the same location.

## Build, sign and publish the installer

Run these commands from the repository root on a Mac of the target architecture, with Xcode Command Line Tools, Node and Python 3.12 installed. Use a Python build supporting macOS 14, such as the universal2 installer from python.org.

```sh
npm ci
python3.12 -m venv dist/widget-build-env
dist/widget-build-env/bin/python -m pip install PyInstaller==6.22.3
dist/widget-build-env/bin/python macos-widget/package.py
```

This produces an unsigned test installer in `dist/macos-widget/`. The script checks the official Node archive against a pinned SHA-256. CI builds separate Apple Silicon and Intel packages, installs each in a fresh runner account, opens the packaged sign-in service and exercises a deadline refresh with synthetic Moodle responses. CI artifacts ending in `-unsigned.pkg` are for testing.

For a public release, a maintainer installs the two Developer ID identities in their Keychain and configures a `notarytool` keychain profile. Run the following on each architecture using the actual certificate names and profile. The script signs the nested executables, extension, app and package, submits the package to Apple, staples the ticket and checks Gatekeeper's installer assessment.

```sh
dist/widget-build-env/bin/python macos-widget/package.py \
  --app-identity "Developer ID Application: NAME (TEAMID)" \
  --installer-identity "Developer ID Installer: NAME (TEAMID)" \
  --notary-profile "runi-notary"
```

After both packages pass, attach them to the intended GitHub Release using its **Edit release** page and share the asset links. The CLI equivalent for an existing release is `gh release upload TAG PATH_TO_SIGNED_PKG --repo 0xYoyo/runi-connector`. The widget uses its own version and a separate release asset from the cross-platform connector.

## Install from a checkout

On macOS 14 or later, install the Xcode Command Line Tools with a macOS 14+ SDK. The build uses Swift, Python 3.9+ and the Node executable on your PATH. Install the desktop connector using the Codex installation instructions in the main README and sign in to Reichman once. Piazza is optional.

From the repository root, run:

```sh
python3 macos-widget/build.py --install
```

The installer builds and signs the app locally for your Mac, copies it to `~/Applications/Reichman Courses.app`, opens it once and registers a per-user refresh task. Right-click the desktop, select **Edit Widgets**, search for **Reichman Courses** and choose a size. Rerun the same command to update the widget or point it at a new Node installation. To compile and verify the app without installing it, omit `--install`.

## Data and refresh

The companion app calls the installed local connector over standard input/output. The widget extension reads a snapshot in `~/Library/Caches/il.runi.studentdesk/`. The snapshot contains assignment titles, course names, dates, links and optional Piazza excerpts. Credentials stay with the connector. macOS refreshes on its own schedule. The per-user job checks every 30 minutes and fetches data only while a widget is placed. Open the app for a manual refresh. The last successful fetch time is shown on the widget; during an outage it can display older data.

## Remove

Remove the widget using its macOS context menu. To uninstall the companion app and delete its local data, run:

```sh
launchctl bootout "gui/$(id -u)/local.reichman.widget-refresh"
rm -f "$HOME/Library/LaunchAgents/local.reichman.widget-refresh.plist"
rm -rf "$HOME/Applications/Reichman Courses.app" "$HOME/Library/Caches/il.runi.studentdesk"
```

The Windows and Linux connector installs use the existing instructions in the main README. All widget build and installation steps are opt-in.
