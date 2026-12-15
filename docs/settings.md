# Settings & knob lighting

The editor's **⚙ Settings** page (top-right) holds the app- and device-level options,
split into a **Software** tab (on launch, screen rotation, updates), a **Hardware** tab (knob
ring, microphone, and on a Mac the permissions block), a **Theme** tab (light/dark + accent color), an **Apps** tab
(which apps appear in the picker), a **Drop-In Apps** tab (manage installed drop-ins),
an **Auth** tab (Home Assistant credentials — see below), a **Meeting** tab (recording
folders, mic, transcription — see below), and a **Monitor** tab (Reserved Display
protection and what the knob does in monitor mode):

- **On launch** — open the editor window, start **minimized** to the taskbar, or run
  **tray-only** (panel + system tray, no window). Bedrock Panel always sits in the system
  tray with quick toggles (mic, knob ring, re-place panel on the device).
- **Screen rotation** — auto-cycle the panel through chosen pages on a timer. Turn it on,
  set the interval (5–3600 s), and pick which **categories** to include (grids, dashboards,
  apps); then tick **Include in rotation** on each page you want in the loop (a page rotates
  only when both its category and its own box are checked). Start or pause it any time from
  the knob's page selector (double-click), the tray menu, or a **hotkey** — click the Hotkey
  box and press a combo with a modifier (e.g. Ctrl+Alt+R) to get a global start/stop that
  works even when Bedrock Panel isn't focused. The hotkey is only live while Auto-rotate is on,
  and a combo another app (or one of your page hotkeys) already owns simply won't fire.
- **Hotkey shortcut** (per page, in that page's settings) — a global combo that jumps the
  panel to the page from anywhere, even when Bedrock Panel isn't focused. Tick **Disables
  rotation** next to it and firing the hotkey also turns auto-rotation off, so the panel
  stays put on that page until you start rotation again (knob, tray, or panel) — handy for
  a page you jump to when you need it to stay on screen.
- **Desktop focus** — auto-switch the panel to a page when a chosen desktop app becomes
  the focused window on the PC. Turn on **Auto-follow**, then add one or more **Focus
  trigger app(s)** to any page's **Advanced settings** (type a process name, or pick one
  from the **browse running apps** list; on a Mac these are app names such as "Google Chrome").
  Detection polls in the background and only
  switches after the new app holds focus for a couple seconds, so quick alt-tabbing won't
  cause flicker — and manually navigating away is never overridden, since it only
  re-triggers on the next focus change. Tick **Pause auto-rotation** to hold rotation off
  for as long as a mapped app stays focused, picking back up the moment it loses focus.
- **Updates** (Software tab) — Bedrock Panel updates itself from its GitHub releases. With
  **Automatic updates** on (the default) it checks about a minute after it starts, then every
  12 hours while it runs. When a new version is found you get a prompt with four choices:
  **Install when I close Bedrock Panel** (the default), **Install now and restart** (if a
  recording or transcription is running you're asked first), **Skip this version** (no more
  prompts for it until a newer one ships), or **Not now** (asked again after 24 hours or at the
  next start). The tray menu shows the update's state and has **Check for updates**; the editor
  header shows a **vX available** link. **Include beta versions** (off by default) also offers
  pre-releases; it's greyed out while automatic updates are off. **Check now** works any time,
  even with automatic updates off. Turning automatic updates off stops all automatic checks,
  notifications and installs. Both boxes apply on **Save**. The portable version and the zip
  download never update themselves; their prompt links to the download instead. On Windows the update's signature is checked
  with PowerShell, so on a machine where that's a problem, turn automatic updates off and install
  new versions from the [releases page](https://github.com/TeeJS/bedrock-panel/releases).
- **Portable version → Extract folder** (Software tab, Windows) — `bedrock-panel-portable.exe` is a
  single file that unpacks Bedrock Panel into a folder the first time it starts and runs it from
  there. Later starts reuse that folder, so only the first start of each new version is slow, and
  starting it again while it is already running just brings the running copy forward. The folder
  stays on disk (about 300 MB); a new version replaces the files in place, and you can delete the
  folder yourself at any time while Bedrock Panel is closed. To start a new version while an older
  one is still running from the folder, quit the older one first; the launcher says so.
  The app's files go straight into the folder you set, with no subfolder, so give it a folder of
  its own. It unpacks to `%USERPROFILE%\temp\Bedrock Panel` by default, never into AppData, because security software
  often blocks programs that run from AppData. Enter a full path (`%NAME%` variables are allowed)
  or use **Browse…** to pick another folder; leave the box empty for the default. The line under
  the box shows the folder that will be used and warns if it is inside AppData. The change applies
  on **Save** and takes effect the next time the portable version starts. If the folder can't be
  created, the default is used. The installed version and the zip download ignore this setting.
- **Dashboards → Reload hotkey** — a global combo that force-reloads whatever dashboard
  page is currently showing, from anywhere, even when Bedrock Panel isn't focused. Switching
  away to another page and back does **not** reload a dashboard on its own (that's what
  keeps its session/scroll state across page switches) — this hotkey is the way to force
  one. Only acts while a dashboard page is on screen; does nothing on a grid or app page.
- **Knob ring** — the RGB ring around the knob. Pick an **effect** (the 44 QMK
  RGB-matrix modes, or *All Off* to turn it off), a **color**, **brightness**, and
  **effect speed**. By default the ring **follows the Theme accent** (below); tick
  **Override theme accent** to set its hue/saturation by hand instead. Changes apply to
  the ring **instantly**; **Save to device** writes them to the device's own memory so
  they persist across power-cycles.
- **macOS permissions** (Hardware tab, Mac only) — one row each for **Accessibility** (keystrokes:
  paste tiles, macros, meeting hotkeys, media keys, Reserved Display, and the DK-QUAKE touchscreen —
  macOS treats Accessibility as covering Input Monitoring for physical devices, and the first refused
  touchscreen open raises the Accessibility prompt), **Input Monitoring** (informational: covered by
  Accessibility; macOS never prompts for it on its own, so on its own it is a manual **+** in that pane),
  **Microphone**, and **Screen & System Audio Recording** (slide capture, and the other side of a
  meeting recording), with a status pill, **Request** (fires the system prompt where macOS allows
  it) and **Open System Settings** (jumps to the matching Privacy & Security pane). Nothing is
  requested at startup — each feature asks the first time it needs a permission; this block is
  where to check and repair. Grants attach to the app's code signature, so released builds keep
  their permissions across updates; a build signed with a different certificate asks once more. See
  [building.md](building.md#build--run-macos) for the full list.
- **Device access** (Hardware tab, Linux only) — says whether the udev rule that makes the knob,
  the touchscreen and `/dev/uinput` reachable by your user is active, and gives you the one command
  to install it when it is not. The `.deb` installs the rule itself, so this row is for AppImage and
  source-checkout users. Reserved Display and follow-the-focused-app are greyed out on Linux with
  the reason beside them, because Wayland does not allow moving or watching other applications'
  windows. See [linux.md](linux.md).
- **Knob behavior** (under the ring controls) — what **turning** and **clicking** the knob
  does, set per page **kind** (grid / dashboard / app):
  - **Turn** — *Scroll pages* (default: previous/next page), *System volume*, *Scroll in
    window* (scrolls the page, e.g. a dashboard or the Music lyrics), or *Select button*
    (highlights tiles one-by-one with a thick accent border; wraps around).
  - **Click** — *Start/stop rotation* (default; shows an on-screen indicator), *System audio
    toggle* (mute), or *Enter* (activates the highlighted button, play/pauses the Music app,
    or otherwise sends a real Enter key to the PC).
  - **Per-page override** — any page can override its kind's defaults in that page's
    **Advanced settings** (tick *Knob → Override*). A **double-click** always opens the page
    selector regardless.
- **Microphone** — the on-board mic's LED lights whenever the mic is enabled (it's a
  single hardware switch). Choose whether it's on at launch, and toggle it any time from
  the tray menu or a **System → mic** tile.
- **Theme** — one global look for everything on the panel:
  - **Appearance** — *System* (follow Windows light/dark), *Light*, or *Dark*. Applies to
    the panel grid, the clocks, and the bundled apps, and is passed to web dashboards as the
    browser light/dark (`prefers-color-scheme`).
  - **Accent color** — a single accent with up to **6 savable presets** (*＋ Save current*
    stores the picker's color, click a preset to apply it, right-click a preset to remove
    it). The accent drives the clock digits/hands, the tile-tap highlight, the music play
    button, and the **knob LED ring**.
  - **Per-page override** — any page can override the global appearance and/or accent for
    just itself, in that page's **Advanced settings** in the editor (e.g. one light page
    while the rest stays dark). Web dashboards follow the global light/dark only.
  - Theme changes apply when you **Save**.
- **Apps** — show or hide each bundled app in the editor's **+ App** picker (it only
  affects the picker, not pages already built on an app).
- **Reserved Display** (Monitor tab; on by default on a Mac, where it needs the Accessibility permission) — prevents ordinary application
  windows from remaining on the Quake while the panel is active. A window dropped there
  is returned to a non-Quake display. If every other display disconnects, eligible
  windows are recoverably minimized with their last placement cached, then restored when a
  display returns. Bedrock Panel windows, shell/taskbar surfaces, tool windows, cloaked
  windows, and secure-desktop UI are excluded. This setting is off by default.
- **Keep the panel display at the far right of the display arrangement** (Monitor tab, Mac only;
  on by default) — macOS gives the display you clicked last the active menu bar and every new
  window, and a 1920×480 strip arranged under a display catches the cursor as it moves down. The
  app keeps the Quake at the far right of your other displays, never mirrored and never the main
  display (DK-Suite applies the same rule), checking at launch, on display changes, and when
  Settings are saved. The change is written to macOS like one made in System Settings → Displays;
  nothing else about the displays is touched. Paused during Monitor Mode. Untick it to arrange the
  Quake yourself.
- **Mouse and keyboard can use the panel** (Monitor tab, Mac only; on by default) — on, the panel
  behaves as on Windows: mouse clicks press tiles and a dashboard on the panel takes keyboard input
  after a click (a click makes the Quake the active display until you click elsewhere). Off, the
  panel is touch-only: clicks pass through it and it never takes keyboard focus, the way DK-Suite's
  panel behaves. Saving re-creates the panel window.
- **Monitor Mode** — intentionally exposes the Quake as a normal Windows desktop
  monitor. Reserved Display protection is suspended for the duration of Monitor Mode and
  resumes when it exits; the USB panel keepalive continues in either mode.

The ring is driven over the device's QMK VIA lighting channel; settings are stored in
`%APPDATA%\bedrock-panel` and re-applied on connect.

## Audio

**Settings → General → Audio** picks the **default microphone** and **default speaker** for the
whole app. **Show levels** watches the input live, **Test microphone** records five seconds and plays
them back, and **Test speaker** plays a short tone. These are Bedrock Panel's own defaults: a page
uses them even when Windows (or macOS/Linux) has a different system default.

Which mic a page uses:

- **LucidType, Live Translate and web pages** — the default above, unless the page's **Advanced
  settings → Audio → Override default audio sources** is on, in which case it uses the mic chosen
  there.
- **AI Voice** and the **meeting recorder** — the default above, unless a different mic is picked in
  the page's own settings (on the panel, or on the **Meeting** tab).
- **Web pages** (dashboards such as a voice app on your own server) get Bedrock Panel's mic when they
  ask for "a microphone" without choosing one themselves; a page that offers its own mic picker keeps
  its choice. A change applies the next time the page loads.

Mics are matched by name. If the chosen mic is unplugged, the page falls back to the system default,
and LucidType says so in its header.

## Meeting

Recording and transcription for the Meeting panel (details in [meeting.md](meeting.md)):

- **Unprocessed Recordings** — where new recordings land. Blank =
  `Documents\Bedrock Panel Meetings\unprocessed`. (An existing `Documents\OpenQuake Meetings` folder is
  renamed to that on first launch when the setting is blank; custom paths are never touched. Recordings from before v0.4.8 that sat in
  the root of that folder are moved into `unprocessed\`
  automatically at launch, only when this setting is blank.)
- **Transcribed Recordings** — transcribed but not yet analyzed: the WAV, its transcript,
  sidecars, captions and screenshots wait here in one flat folder until you analyze them.
  Blank = `Documents\Bedrock Panel Meetings\transcribed`.
- **Completed Meetings** — finished meeting files only (`<recording>-analysis.md` or
  `<recording>.md`, by **Note style**, with their sources); the folder to open as an Obsidian vault. Blank =
  `Documents\Bedrock Panel Meetings\processed`. The three folders must be separate — none may be
  equal to or inside another; the panel refuses to analyze or delete while they overlap.
- **Moving files after a folder change** — when you save a new folder and the old one still
  holds meeting files, a box lists each changed folder with its meeting count and size and asks
  **Move files** or **Leave them** (Leave changes nothing on disk). What moves: each recording or
  transcript with its sidecars, captions and screenshots; for Completed, the date and meeting
  folders, the notes, and `.obsidian\`. Anything else stays and is named afterwards. A file that
  already exists in the new folder is never overwritten; one that a running recording,
  transcription or analysis is using stays put. On another drive each file is copied, both
  copies are checksummed, and only then is the original deleted. The result lists everything
  that stayed, with **Try again**. A new folder inside the old one (or the reverse) is refused.
- **Organize by date** — files each completed meeting into `YYYY\MM\` subfolders under the
  Completed folder, by the meeting's calendar date (or the recording date when there is no
  calendar entry) — never the day it was processed.
- **Microphone** — the mic recorded as your channel. This must be the same mic you use
  with Teams; it can also be changed from the panel's Settings row.
- **Transcription Server** — the tts-sst / meeting-diarizer URL (either the base URL or
  the full `/transcribe` URL works; default `http://127.0.0.1:10301/transcribe`). Wire
  protocol: [meetings-api.md](meetings-api.md). Changes apply when you **Save** (button
  at the top of the settings page and in the footer).
- **Analysis AI** — **Claude**, **ChatGPT Codex**, **GitHub Copilot**, or **Open WebUI**: what
  turns a transcript into meeting notes. The three CLIs use their own login (no API key stored);
  **Open WebUI** posts to your own server using the connection on the **Auth** tab (URL, API key,
  and default model set there) — the transcript is slimmed to `Speaker: text` lines so local
  models fit it, and an analysis that would be truncated fails loudly instead of writing half
  notes.
- **Claude model** (shown when Analysis AI is **Claude**) — **Default**, **Fable**, **Opus**, or
  **Sonnet**. **Default** passes no `--model`, so the CLI uses the model set for Claude Code on
  this PC (`"model"` in `~/.claude/settings.json`, else the account default) and analysis shares
  that model's usage limit: hitting it fails every meeting in a batch. Pick a model here to keep
  analysis independent of your interactive default. Applies from the next job, even mid-batch.
- **Codex model** / **Copilot model** (shown when Analysis AI is **ChatGPT Codex** or **GitHub
  Copilot**) — **Default**, or one of the models that CLI offers. The list is asked from the CLI
  itself when you open the tab (a few seconds), so it always matches your account. **Default**
  passes no model: Codex uses the one in its own settings (`model` in `~/.codex/config.toml`),
  Copilot chooses for itself. A picked model the CLI later stops offering is shown as **no longer
  offered** and analysis runs on the default instead of failing. If the CLI gives no list (not
  installed, or not signed in) only **Default** is offered. Applies from the next job, even
  mid-batch.
- **Warn if others are silent** — minutes into a call with nobody else heard before Bedrock Panel warns
  that it isn't recording the other people (default 2, 0 = never). See [meeting.md](meeting.md).
- **Auto-record / Call apps / Stop after silence / Echo-gate** — unchanged recording
  behavior options. **Call apps** is a chip list: pick from **Add a running app…** (on
  Windows it stores the name with `.exe`, e.g. `ms-teams.exe`, which is what call
  detection matches) or type a process name and press **Add**; ✕ removes one. Names with
  spaces can't be matched, because every reader of the list splits it on spaces — on macOS
  the pulldown saves such an app by its bundle ID instead (Microsoft Teams →
  `com.microsoft.teams2`), and a typed name with a space is refused. Leaving it empty uses
  the default list (Zoom.exe, Teams.exe, ms-teams.exe).
- **Busy status** — off by default. Turns a busy light red while a call app has your
  microphone, and back to free when the call ends, replacing the light vendor's own
  software. It uses the same app-scoped detection as auto-record, so it never triggers
  on Claude voice or other microphone use.
  - **Call apps** is a *separate* list from the auto-record one above, because the calls
    worth showing a light for are usually more than the calls worth recording (Discord,
    Slack and Webex are in the default list; the recorder's is not). Same chip list and
    running-apps pulldown as the auto-record one; empty means no app turns the light on.
  - **Also show busy while Bedrock Panel is recording** keeps the light on for a recording
    you started by hand, after the call app has let go of the microphone.
  - **Return to free after** is a short delay before going free. Teams releases and
    retakes the microphone when its meeting window changes; without the delay the light
    visibly blinks mid-meeting. Going *busy* is always immediate.
  - **Busy light (USB)** drives a Kuando Busylight directly. **Kuando's own "Busylight
    for UC" software must be closed or uninstalled** — Windows lets only one program hold
    the device, so with both running the light appears to flicker or ignore Bedrock Panel.
    That is the first thing to check if the light misbehaves. **Test light** confirms the
    connection; the status line beside the checkbox reports the model it found.
  - **Busylight schedule** — off by default. Restricts the Busylight to chosen days and
    hours; outside the window it stays off. Tick the days (Mon–Fri by default) and set a
    start and stop time. **Use different hours for each day** replaces the shared pair with
    a start and stop for every ticked day.
    - An end time earlier than the start runs the window **overnight**: `22:00`–`06:00` with
      Friday ticked keeps the light active until 06:00 on Saturday, without ticking Saturday.
      The window belongs to the day it started.
    - Unticking every day means the light never comes on. An unparseable time is ignored and
      the light works as if unscheduled, rather than going mysteriously dark.
    - The schedule applies to the **USB Busylight only**. The Home Assistant entity and any
      WLED light keep reporting your real status outside the window.
  - **DIY light (WLED)** drives an ESP32 running WLED over the network — enter its IP
    address. It uses the same busy and free colours.
  - **Home Assistant (MQTT)** publishes a `binary_sensor.bedrock_panel_busy` entity, created
    automatically through MQTT discovery — nothing to configure on the Home Assistant
    side. Automations trigger on it like any other sensor, and the attributes carry why
    you are busy, which app, and since when. This is independent of the Home Assistant
    connection on the **Auth** tab, which stays read-only. The broker password is
    encrypted at rest.
  - If Bedrock Panel stops, crashes, or the PC loses power, the light goes dark on its own
    (the device requires a keep-alive) and the Home Assistant entity goes *unavailable*
    (an MQTT last-will). Neither can get stuck showing you as busy.
  - **Custom colour** is the colour the panel's **Custom** mode shows. Pick it here or on
    the panel itself.
  - On the panel, an opt-in **Busy** column shows the current state and offers four modes:
    - **Auto** — follow the microphone and the recorder. The normal setting.
    - **Busy** — force busy in the ordinary busy colour, for deep work or an in-person
      visitor that no microphone can detect.
    - **Free** — force free, even during a live call.
    - **Custom** — force busy in your own colour, so "busy because I said so" looks
      different from "busy because Teams has the mic". Tap **Custom** to switch to it using
      the colour you last chose; tap it again while it is already active to change that
      colour from eight presets. The choice is saved and survives a restart.

    The state shown at the top of the column is what you *are* right now; the four buttons
    are the mode you have *chosen*. In **Auto** those differ, which is the point.

    The **Busy** button in the panel's top bar gains a red ring while you are busy, so the
    state is visible with the column closed.
- **Advanced → Pull meeting information from my calendar** — off by default. Choose a
  **Calendar source**:
  - **Classic Outlook (this PC)** attaches to the running OUTLOOK.EXE through COM and
    uses its signed-in MAPI profile; no OAuth or app registration is needed. **Check
    Connection** fills the Account dropdown. Set the Calendar folder (usually
    "Calendar"). The new Outlook (olk.exe) has no COM interface.
  - **macOS Calendar (this Mac)** is the same option on a Mac: it reads today's meetings from
    macOS Calendar (EventKit), so any account under **System Settings → Internet Accounts** with
    Calendars turned on works (Exchange / Microsoft 365, Google, iCloud). Outlook for Mac keeps
    its calendar to itself, so add the same account there, or use the Microsoft 365 source.
    The first **Check Connection** raises the Calendars prompt (Full Access). Account is the
    account as Calendar names it; Calendar is the calendar's name, which Check Connection fills
    in when the saved name does not exist (a Google account names its calendar after the address).
  - **Microsoft 365 (Graph)** uses the installed Microsoft 365 drop-in app and its app-scoped
    `Calendars.Read` connection. Select that app's page in the editor and use its **Microsoft
    365 account → Connect** control before choosing **Check Connection** here. The panel also
    offers Connect when disconnected. This source does not require classic Outlook or a global
    Microsoft OAuth setting.

  Both sources select the meeting the same way: if the next :00/:30 boundary is under
  5 minutes away, the meeting starting then wins; otherwise the meeting containing the
  current time wins. They save subject, organizer, attendees, body, join link, and other
  metadata as `<recording>.json` beside the WAV. The file travels through transcription,
  and its attendee names improve speaker identification. An ad-hoc call with nothing
  scheduled saves nothing. Optional comma-separated **Skip prefixes** (for example
  `Canceled:, Focus time`) keep non-meetings out of either lookup.
- **Advanced → Separate recurring meetings** — when a recurring meeting (per its
  calendar info) is analyzed, its file set moves from the date folder to
  `YYYY\<Meeting-Name>\` (name sanitized like the OpenHiNotes pipeline). Un-analyzed
  meetings stay in the date folders so they're easy to find.
- **Advanced → Append meeting name to filename** — renames a finished recording to
  `<timestamp>-<Meeting Name>.wav` (sidecar too) when the calendar matched a meeting; all
  later files inherit the name. Requires calendar meeting info; the rename happens when
  the recording stops (an open file can't be renamed).
- **Advanced → Note style** — how each analyzed meeting is written (details in
  [meeting.md](meeting.md#the-meeting-file)):
  - **Classic** — `<recording>-analysis.md`, exactly as 0.9.9 wrote it, plus a small
    `<recording>.bedrock.json` beside the sources that keeps track of hand edits, action-item
    status and exports. Installs that had settings before this option existed start here.
  - **Minutes Compatible** — one `<recording>.md` whose YAML header carries the meeting's facts
    for Minutes, Obsidian and other tools; the sources always move into `details\` and the `.md`
    always contains the full transcript. New installs start here.
  Changing the style rewrites no existing file; the next analysis of a meeting writes the new
  style and keeps the old file as a revision.
- **Advanced → Separate Clean Transcript** (Classic only) — the analysis `.md` keeps the notes
  only; the cleaned transcript saves as `<name>-clean_transcript.txt`. (The split keys off
  the prompt's `## Transcript` heading — a custom prompt without it falls back to the
  combined file.)
- **Advanced → Use Details Folder** (Classic only) — at analysis, everything except the notes
  `.md` (WAV, transcript JSON, meeting info, clean transcript) moves into a `details\`
  subfolder of the meeting's folder — date folders and recurring-meeting folders alike. Off,
  they stay beside the `.md`.
- **Advanced → Speaker threshold** — optional speaker-identification cosine cutoff
  (e.g. `0.70`) sent with each transcription; blank = the server's default. When a
  recording has calendar meeting info, its attendee list (organizer + required +
  optional) is sent along automatically — the diarizer penalizes enrolled speakers not
  on the list, reducing false speaker matches.
- **Advanced → Create task-lists for post-analysis processing** — after each analysis
  batch finishes, writes a dated checklist (`2026-08-17_10-42-13.md`) to the
  **Task-list folder** (blank = `task-list` under Processed Recordings): one checkbox
  per analyzed meeting, pointing at its meeting `.md` (and meeting metadata when the
  calendar integration provided it) — the hand-off for pulling action items onto a
  kanban board. Only successful analyses are listed.
- **Advanced → Copy meeting files into an Obsidian vault** — after each analysis (and
  after **Apply this version** on a reviewed re-analysis), copies the finished meeting
  `.md` into the **Vault folder** at the same relative path it has under Completed
  Meetings (`YYYY\<Meeting-Name>\` for recurring meetings, `YYYY\MM\` with Organize by
  date, the root otherwise), so the vault mirrors Completed one-to-one. Only the
  `.md` is copied; the sources in `details\` stay in Completed. The copy itself never runs
  git: the vault is committed and pushed by **Push the vault to its git remote after each
  export** (below) when that is on, and otherwise by the vault's own sync (the Obsidian Git
  plugin, a phone git client). The meeting file records the export under
  `bedrock.exports.obsidian` (`state`: `pending` → `succeeded` or `conflict`, the
  vault-relative `path`, and the `hash` of the bytes written), so an agent reading
  Completed can tell whether a meeting is in the vault. Edits made in the vault are never
  overwritten: a re-analysis replaces the vault copy only while it still hashes to what
  Bedrock last wrote; otherwise the edited copy stays and the new analysis is written
  beside it as `<name>.conflict.md` (state `conflict`, reported on the panel) for a manual
  merge. When a meeting moves to its recurring folder on re-analysis, an unedited earlier
  copy is removed from the vault and an edited one is left in place. A vault folder that
  is not set or not there (an unmounted drive) is reported on the panel and nothing is
  written or recorded; a failed export never fails the analysis.
- **Advanced → Push the vault to its git remote after each export** (off by default; needs
  **Copy meeting files into an Obsidian vault**) — after the copy, Bedrock commits
  everything changed in the vault (`vault backup: bedrock <PC name> <date>`), merges in
  the remote's changes, and pushes, so meetings reach the remote with Obsidian closed.
  The Obsidian Git plugin can stay enabled; the two share the vault.
  - **What it needs:** Git installed, and the vault folder itself a git repository with a
    remote branch and a sign-in already saved on the PC. Bedrock starts `git` directly,
    only in the vault folder, and never asks for a password or shows a sign-in window.
  - **What it never does:** force-push, reset, or rewrite history. When the remote changed
    the same file as this PC (a speaker name fixed on a phone, say), the merge is backed
    out, both versions are kept (this PC's as a local commit, the phone's on the remote),
    nothing is pushed, and the Meeting panel says a merge is needed.
  - **When a push fails** (sign-in refused, remote unreachable, the vault is not a git
    repository, Git is not installed) the export still succeeds, the reason shows on the
    Meeting panel as **Vault push: …** and as a warning on the analysis, and the commit
    waits on the PC. The next export, and the next start of Bedrock, push everything
    still waiting.
  - **A refused sign-in is tried once more** in the same push before it is reported. Some
    saved sign-ins expire (a Gitea server's lasts one hour) and Git renews them on the
    second try, so the first push after a quiet hour no longer shows a warning. The log
    says `vault push: sign-in refused, trying once more`. A sign-in that is refused both
    times is reported as above; sign in again by running `git push` in the vault folder
    from a terminal.
  - The push result is not written into the meeting file.
- **Advanced → Create Joplin notes for analyses** — after each analysis, creates a note
  in Joplin through the **Joplin API URL** (the Web Clipper service of Joplin Desktop,
  Tools › Options › Web Clipper — default port 41184) using the **API token** shown
  there (stored encrypted). Title = the recording basename, body = the analysis
  markdown, filed to **Notebook** (default `NW Pipe`), tagged `meeting notes` + the
  year + title keywords. Only tags that already exist in Joplin are applied — none are
  created; skipped tags are logged. Joplin Desktop must be running when the analysis
  finishes; a failed note is reported on the panel but never fails the analysis.
  Analyses also send the calendar meeting-info JSON and any companion Teams `.vtt`
  caption file (same folder, same timestamp prefix) to the AI as speaker-identity
  aids, and the `.vtt` is filed with the recording's other artifacts afterwards.
- **Advanced → Run commands before/after transcription** — start and stop the
  transcription server around each batch (e.g. `ssh root@host "docker start
  meeting-diarizer"` — a loaded diarizer holds ~3.4 GB of GPU memory). **Before** runs
  once when the queue goes active; Bedrock Panel then waits up to 5 minutes for the
  server's `/health` before uploading. **After** runs once when the queue drains; jobs
  arriving mid-shutdown wait, then trigger a fresh start — the commands never overlap.
  If the start command or health wait fails, every queued file gets a clear error and
  stays put. Full cmd.exe syntax, multi-line allowed, or call a `.bat`. While idle with
  this on, the panel shows "starts on demand" instead of a server-unreachable error.
- **Advanced → My name** — your enrolled speaker name. When set, it's sent as
  `me_name` with each transcription: since your mic is the isolated left channel, the
  server labels your voice with certainty (channel-guided ID) instead of relying on the
  cosine threshold. Blank = off. In hybrid meetings, in-room voices share your mic
  channel and still go through normal identification.
- **Meeting Slide Capture** (its own collapsible section) — **Enable Meeting Slide
  Capture** turns on automatic slide screenshots during a recording and adds the Slide
  Capture column to the meeting panel (see [meeting.md](meeting.md)). Options:
  **Automatically start capture when a window is selected**; **Show a notification when a
  slide is captured**; three **global hotkeys** (toggle capture / select window / manual
  capture — each needs Ctrl and/or Alt, all three distinct, blank disables one); **Limit
  window picker to apps** (a chip list of process names, e.g. `ms-teams` and `chrome`,
  picked from **Add a running app…** or typed; the panel picker lists windows from any of
  them; no apps shows every window); and **Auto-stop after inactive** minutes (0 = never; the clock resets on each
  capture). Slides save into a `<recording>-screenshots\` sidecar folder that travels and
  renames with the WAV.

## Auth (Home Assistant, Open WebUI)

The **Auth** tab holds credentials shared across Bedrock Panel features that talk to a
single server — today Home Assistant and Open WebUI.

- **Use Home Assistant** — off by default. When on, Bedrock Panel caches your HA
  configuration (dashboards, areas, devices, entities, floors, labels) at launch and
  exposes the **Home Assistant Dashboard** app and **HA entity** tile type.
- **URL** — your HA base URL (e.g. `https://ha.example.com` or `http://homeassistant.local:8123`).
- **Long-Lived Access Token** — create one in HA (profile → Security → bottom of the
  page). Stored **encrypted at rest** — on Windows via per-value DPAPI (tied to your
  Windows login, no key file to lose across restarts), the same secret store
  per-dashboard HA tokens and app secret options use. macOS uses Keychain-backed
  Electron `safeStorage` instead.
- **Refresh Configuration** — pulls a fresh copy of the registries from HA. If you
  toggle Use HA or change credentials, click Refresh — it auto-saves first so the
  refresh sees your edits.
- Status line shows what loaded (`12 dashboards, 487 entities, 24 areas, …`) or any
  error.

The full HA integration guide — what gets cached, the Dashboard app, entity tiles, the
service catalog, icon resolution, memory footprint — lives in
[Home Assistant integration](home-assistant.md).

### Open WebUI

One connection shared by the meeting **Analysis AI** (Meeting tab) and the
**[AI Voice](ai-voice.md)** app's Open WebUI backend:

- **URL** — the server's address (e.g. `http://192.168.1.25:3000`). Any pasted form works —
  bare host:port, trailing slash, or a full path; the app derives `/api/chat/completions` and
  `/api/models` from the origin itself.
- **API key** — created in Open WebUI under avatar → Settings → Account → API Keys (an admin may
  need to enable API keys first). Stored **encrypted at rest**, same secret store as the HA token.
- **Default model** — used wherever no per-page model is picked. Enter the model's **ID** (shown in
  grey beside its name under Workspace → Models, e.g. `basis-admin` for "ERP Admin"); Open WebUI
  matches IDs, not display names. AI Voice pages (Model button) and LucidType (**Override model**)
  can pick their own model; meeting analysis on Open WebUI can't (the Meeting tab's **Claude
  model**, **Codex model** and **Copilot model** settings are for those CLIs only), so when
  **Meeting → Analysis AI** is
  **Open WebUI** it always uses this default — a general model suits that better than a
  tool-heavy workspace model.
- **Test connection** — saves any pending edits, then hits `/api/models` and reports the live
  model count or a clear error (server down vs. bad key).

This is the only Open WebUI connection. The older per-page **Open WebUI** chat app was removed;
its pages became [AI Voice](ai-voice.md) pages on the Open WebUI backend, and the first one's
URL / key / model seeded these fields if they were still blank.

## AI Profiles

The global library behind the [AI Voice](ai-voice.md) app's **Profile** button: each row is a
name plus the instruction the AI receives for the conversation (Translator, Summarizer, Writer, …).
Rename, rewrite, add, or remove rows here — changes apply the next time a profile is picked (or a
session starts). **General Chat** ships with an empty instruction, which means plain, unmodified
chat. Deleting a profile that a page was using safely falls back to the first one in the list.
