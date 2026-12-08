# Meeting

One-tap call control for **Zoom** and **Teams** from the panel — mute, video, accept,
decline, leave — without touching the keyboard or mouse. It doesn't launch or manage a
call; it sends the same global keystroke Zoom/Teams themselves already bind, so it only
does anything useful while a call is actually active in that app.

Add a page → **+ App** → pick **Meeting**.

## Options

- **Default platform** — which tab (Zoom or Teams) the page opens to. You can still
  switch tabs on the panel for a one-off call on the other platform; this only sets
  what shows by default.
- **Use Zoom's default keymappings** — on by default. Zoom ships these combos already
  bound (the table below, per OS); if you haven't remapped them yourself in Zoom, leave
  this on and there's nothing else to configure. Turn it off to enter your own combos,
  matching whatever you've customized in Zoom → Settings → Keyboard Shortcuts.

| Action | Zoom default (Windows) | Zoom default (macOS) |
|---|---|---|
| Mute/unmute | `Alt+A` | `Cmd+Shift+A` |
| Start/stop video | `Alt+V` | `Cmd+Shift+V` |
| Accept inbound call | `Ctrl+Shift+A` | `Ctrl+Shift+A` |
| Decline inbound call | `Ctrl+Shift+D` | `Ctrl+Shift+D` |
| Leave meeting | `Alt+Q` | `Cmd+W` (Zoom's end-or-leave prompt) |
| Share screen (utility rail) | `Alt+S` | `Cmd+Shift+S` |
| Full screen (utility rail) | `Alt+F` | `Cmd+Shift+F` |

On Windows, whichever combo is active — default or custom — must have **"Enable Global
Shortcut"** ticked for that action in Zoom's own Keyboard Shortcuts settings, or Zoom won't
respond to it unless its window already has focus. On a Mac the panel does not send
keystrokes to Zoom at all for Mute, Video, Leave, Share, and Full screen: it presses Zoom's own
**Meeting** menu items (Mute Audio / Unmute Audio, Stop Video / Start Video, Share Screen,
Enter / Exit Full Screen) and, for Leave, the meeting window's own Leave / End button, through
Accessibility, with Zoom left in the background — bringing Zoom to the front makes it raise its home window and shrink the
meeting into the mini window. Bedrock Panel must be in **Privacy & Security → Accessibility**
(it already is for the other keystroke features). "Zoom is not running" and "not in a
meeting" are reported as such and nothing is sent. Only when the menu cannot be read (no
Accessibility grant, a non-English Zoom) do the macOS combos in the table go out, with Zoom
brought to the front first and nothing sent when that fails. The Zoom Phone accept/decline
keys are keystrokes on both platforms.

## Teams

Teams' combos are fixed and not configurable — they're Microsoft Teams' own built-in
shortcuts. Windows: `Ctrl+Shift+M` mute, `+A` accept with video, `+S` accept audio-only,
`+D` decline, `+H` hang up, `+O` toggle video, `+E` share. macOS: `Cmd+Shift+M` mute,
`+V` accept with video, `+A` accept audio-only (Microsoft's Mac column swaps those two
letters), `+D` decline, `+H` hang up, `+O` toggle video, `+E` share. Teams needs its
window force-focused immediately before each keystroke to respond reliably — Bedrock Panel
does this automatically, so it works even when Teams isn't the visible foreground app.

## Recording & transcription

The panel records meetings (one stereo WAV: your mic = left, everyone else = right) and
can send them to a diarizing transcription server, then to an AI for meeting notes.
The recorder captures the microphone without Chromium echo cancellation, noise suppression, or
automatic gain control. Your meeting app continues to use its own microphone settings.

**Everyone else's side** comes from the Windows default output device. If Zoom or Teams plays through a
different device (a headset, a second speaker), Bedrock Panel records that device too, for as long as the
call uses it. On macOS and Linux only the system audio capture is used.

**"Not recording the other people"** appears as a notification and on the Meeting page when the call is on a
device that can't be recorded, or when you have been talking and nobody else has been heard after
**Settings → Meeting → Warn if others are silent** minutes (default 2; 0 turns off this second check).
A long introduction before anyone answers can set it off; it clears once someone else is heard.

A finished call recording with your voice but nobody else's is marked **Other people not recorded** in
Unprocessed. Its note says so under the title and is not filed as complete: the frontmatter (or the Classic
tracking file) gets `status: failed` and `remote-audio-missing: true`. Recordings under a minute, or with
less than 25 seconds of you talking, are not judged.

**In room** records a meeting you attend in a conference room with its own speaker and microphones, without
touching Teams. Tap **In room** beside Record, or right-click the Bedrock Panel tray icon → **Record in room**
(the panel is usually back at your desk). Stop it from either place. It uses the computer's built-in microphone,
or the one picked in **Settings → Meeting → In room microphone**, and never falls back to a headset.

- The computer is kept awake while it records. Leave the lid open.
- One microphone hears everyone, so it is written to both channels, and the transcription server tells people
  apart by voice, you included. People far from the computer come out fainter and are named less reliably.
- Automatic gain control is on for these recordings only.
- If a call is already being recorded, **Switch to recording the room** ends that recording and starts this one.
- With the built-in macOS engine everyone is labelled "Others".

- A meeting passes through three folders (Settings → Meeting), and each folder means exactly one
  thing:
  - **Unprocessed Recordings** (default `Documents\Bedrock Panel Meetings\unprocessed`) —
    recordings waiting to be transcribed: the WAV with its calendar and capture sidecars. A
    recording that stops before any audio arrives (a call that flickers on and off as it
    connects) is deleted with its sidecars instead of being left here; an empty slide-capture
    folder goes with it, one holding slides is kept.
    If this folder cannot be reached when a recording starts (a network share while you are off
    that network), nothing is recorded and the Meeting page shows **Recording folder
    unavailable**; the app keeps running. If the folder is lost mid-recording the recording
    stops, and whatever already reached the file is left in place (it may be incomplete).
  - **Transcribed Recordings** (default `…\transcribed`) — transcribed, not yet analyzed: the
    WAV, its `<name>-diarizer-response.json` transcript, sidecars, captions and screenshots, in
    one flat folder (no date subfolders, no stub `.md`). The transcript is the row the Analysis
    screen shows. A set leaves only when its analysis succeeds.
  - **Completed Meetings** (default `…\processed`) — finished meeting files only, `<name>.md`
    with the sources under `details\`, in `YYYY\MM\` or recurring-meeting folders. This is the
    folder to open as an Obsidian vault.
  The three folders must be separate (none equal to or inside another); the panel refuses to
  analyze or delete while they overlap. Changing a folder setting never moves files by itself:
  when you save a new folder and the old one still holds meeting files, Settings asks
  **Move files** or **Leave them**. See [Settings → Meeting](settings.md) for what moves.
- The top row reads **Batch | Analysis | Unprocessed | Record**; the two screens open as
  their own full page with per-row select boxes, **Select all**, and act-on-selected
  buttons in the header.
- **Batch** — one tap does the whole pipeline: every unprocessed recording is queued for
  transcription (a recording still in progress or being finalized is left alone and picked
  up by the next batch; an older header-only WAV with no audio is skipped, not counted as a
  failure), and once that queue has fully drained (including the server
  start/stop hooks) every row the Analysis screen lists — every transcript waiting in the
  Transcribed folder — is queued for analysis. The tap also opens the **Batch** page: a
  status line (**Transcribing 2 of 5 processed · 1 failed · then analyzing**, or the
  server start/wait with its clock) over every file of the batch in order — the file being
  worked is outlined with its elapsed time, the row after it reads **Next**, finished rows
  read **Transcribed / Analyzed / Transcribe failed / Analyze failed** with the full error
  text under the name. **Back to meetings** returns to the console and **Batch** reopens
  the page while it runs; the space left of the button reads **Transcribing 4 of 12…**
  meanwhile. **Cancel batch** (two taps: `Cancel batch` → `Finish this file, then stop?`) drops
  every file not yet started and lets the one in progress finish its step; the status line
  says so while it finishes (*Finishing transcription of X, then stopping*) and afterwards
  (*Stopped after finishing X · … · finished recordings are on the Analysis screen*). When the batch ends the page is the summary — **Transcribed 3 of 4 · Analyzed
  2 of 3 · 2 failed · 1 not started** — and stays until the next batch starts; tapping
  **Batch** again is the retry (failed files are still where the screens list them).
  The batch runs in the main process, so leaving the page or reloading the panel doesn't
  stop it. If the analysis CLI reports it needs sign-in (for Claude: its login has
  expired), the batch drops the rest of the analysis queue and shows **Batch stopped:
  Claude needs sign-in** — run `claude auth login` on the PC, then tap **Batch** again.
  To avoid repeat logouts, save a long-lived **Claude token** on **Settings → Auth** (made
  with `claude setup-token`); the message then points you back there instead.
- **Unprocessed** — list, play, transcribe, and delete recordings in one screen. Each
  row has **Transcribe / Play / Delete**; the header adds **Transcribe selected** and
  **Delete selected** (deletes are two-tap: `Delete` → `Confirm?`). Transcription sends
  the WAV to the transcription server (tts-sst or meeting-diarizer, Settings → Meeting →
  Transcription Server; protocol in [meetings-api.md](meetings-api.md)); jobs queue and
  run one at a time (roughly ⅓ of the recording's length each), with the running job,
  elapsed time, and server health shown in the strip under the header. On success the
  WAV and every companion (calendar and capture sidecars, a Teams `.vtt`, the screenshots
  folder) move to the **Transcribed Recordings** folder with the transcript
  (`<name>-diarizer-response.json`); the transcript is written last, so a row never appears
  before its set is complete, and on failure everything stays in Unprocessed with the error on
  the row (tap **Retry**). A running or queued file can't be deleted.
- **Analysis** (top row) — opens on the Transcribed folder: one row per waiting transcript
  (flat, newest first) with **Analyze** and **Delete** (two-tap; removes that transcript's exact
  set, refused while it is analyzing or queued), plus **Select all / Analyze selected**. Analysis
  runs the chosen **Analysis AI** (Settings → Meeting: Claude, ChatGPT Codex, or GitHub Copilot —
  the locally installed CLI, using its own login, run so nothing said in a meeting can reach a
  shell: Claude with every tool, MCP server and customization disabled; Codex in a read-only
  sandbox with no MCP servers and its browser, computer-use and apps features off — or **Open
  WebUI**, your own server via the Auth-tab connection with a slimmed `Speaker: text` transcript)
  over the transcript and publishes the meeting file into **Completed Meetings** (below). The
  **Completed** button swaps the screen for a browser over that folder, one directory at a time
  (tap a folder to enter it, **⬆ Up** to go back; it opens on the current `YYYY\MM` when Organize
  by date is on), where each finished meeting has **Re-analyze**, **View** (renders the file on the
  panel) and, when a re-analysis is waiting for review, **Review new** → **Apply this version**.
  **Transcribed** on that screen goes back.

  Publishing is staged, never a chain of moves: every source is copied into the destination's
  `details\` folder and verified by hash, then the `.md` is written, then the originals leave
  Transcribed (the transcript last). A failure before the file is written leaves Transcribed
  intact; a failure removing the originals afterwards is reported on the panel as "committed,
  with leftovers in transcribed", and the next **Analyze** of that row clears the duplicates
  without another AI call. A finished file with *different* sources already at the destination
  is a conflict: nothing is moved and the row says so.

  **Which date files the meeting** (the `YYYY\MM` folder, and the year of a recurring folder) is
  the meeting's own date — the calendar sidecar's start, in this PC's local time; without a
  calendar entry, the capture sidecar's start; without that, the date in the recording's file
  name. Never the day it was processed. The file records which one was used
  (`bedrock.filing_date`: `calendar`, `capture` or `filename`) and, when a calendar start could
  not be read, a `bedrock.filing_warning`. A transcript with no usable date at all stays in
  Transcribed with an error on the row.

  **Ad-hoc meetings are named from what was discussed.** A recording with no calendar entry
  is just a time stamp (`2026-11-13-09-37-48`). When the analysis gives the meeting a subject
  in its title line — `# Meeting Analysis — <subject>` (a `:` works too) — that subject becomes
  the meeting's `title` and joins the stamp in every file name the first time the meeting is
  published: `2026-11-13-09-37-48-SAP plant copy check.md`, and the same name for its
  `details\` files (`-diarizer-response.json`, `.capture.json`, `.wav`), the Obsidian vault copy
  and the task-list entry. The subject is cleaned exactly like a calendar subject (no
  `/ \ : * ? " < > |`) and cut to 80 characters at a word. The file records
  `bedrock.title_source: analysis`. No subject in the output: the stamp stays the name, as
  before. Calendar meetings, and recordings you named yourself, keep their names. A meeting
  already in Completed is never renamed by a re-analysis; it only takes the new subject as its
  `title` (and keeps the one it has when the new output gives none). The bundled prompt does not
  ask for a subject; to get one, add a line to your own copy (**Settings → Meeting → Analysis prompt → Edit prompt file**), such as:
  *"Always extend the title line to `# Meeting Analysis — <subject>` (em dash): 3–8 plain words,
  no speaker labels, no dates."*

### The meeting file

**Settings → Meeting → Advanced settings → Note style** picks one of two shapes. Installs that had
settings before the option existed use **Classic**; new installs use **Minutes Compatible**.
Changing it rewrites no existing file: the next analysis of a meeting writes the new style,
carries the meeting's identity, action-item status and export state across, and keeps the
old-style file as a revision.

**Classic** writes `<recording>-analysis.md` exactly as 0.9.9 did: the analysis prompt's
sections as the AI wrote them, transcript turns labelled `**Name:**`, no header. With
**Separate Clean Transcript** on, everything from `## Transcript` on goes to
`<recording>-clean_transcript.txt` instead. The sources move into `details\` only with **Use
Details Folder** on; off, they stay beside the `.md`. One file is new:
`<recording>.bedrock.json`, beside the sources, holds the same record the Minutes header holds
(meeting id, revision, extracted action items and decisions, the hand-edit baseline, export
state), so a re-analysis still never overwrites notes you edited, a completed action item stays
completed, and Joplin, the Obsidian vault and the task list are never written twice. A Classic
note without a usable tracking file (a 0.9.9 analysis, or a damaged or ambiguous one) is never
overwritten: its re-analysis is saved for **Review new**, in `details\` or beside the note. The
Obsidian vault copy keeps the local name, `<recording>-analysis.md`; the tracking file never goes
to the vault.

**Minutes Compatible** is described below. Every analyzed meeting is one markdown file whose first block is YAML frontmatter in the
[Minutes](https://github.com/silverstein/minutes/blob/6a5a8cbf9c4236f55814cccafb50a840fbf15c86/docs/architecture/frontmatter-schema.md)
schema, so Obsidian, grep, Minutes-aware tools and future agents can read the facts without
parsing prose: `title`, `type`, `date` (capture start with its UTC offset), `duration`,
`attendees`, `people`, `tags`, `action_items`, `decisions`, `intents` (open questions and
items without a named owner), and `speaker_map` (diarizer label → person, with how confident
and how it was established). The app's own bookkeeping sits under one `bedrock:` key
(meeting id, revision, hashes, extraction state, export state). Below the frontmatter come the
human sections exactly as the analysis prompt produces them, ending with the full transcript
as `[Name m:ss] text` lines whose times come from the diarizer segments the model cited.

The model never writes the YAML. The app appends a fixed instruction block to whatever
analysis prompt is in use asking for labelled lists at the end of its output, parses those,
builds and validates the frontmatter from data it already holds, and refuses to publish a
file that fails validation. A missing or malformed block keeps the prose and marks the file
`extraction: "malformed"` rather than dropping anything. The panel hides the frontmatter when
it shows a meeting.

People slugs are derived per meeting from the display names (calendar attendees and
speakers); two different people whose names collide within one meeting get distinct slugs
and are listed under `bedrock.slug_collisions` for you to look at. There is no corpus-wide
identity registry yet: that belongs to the knowledge-base phase (people pages), and the raw
names and speaker provenance are kept in each file so it can reconcile them later.
- **Settings** (utility rail, replaces the old Full screen row) — picks the recording
  microphone. It must be the same mic Teams is using; if you switch mics in Teams,
  switch here too.
- **Calendar meeting info** (optional, Settings → Meeting → Advanced) — choose classic
  Outlook on this PC, macOS Calendar on a Mac, or the signed-in Microsoft 365 calendar. When a recording starts,
  the matching appointment's details are saved as `<recording>.json` beside the WAV and
  move with it through transcription. The attendee names are sent to the diarizer to
  improve speaker identification. See [settings.md](settings.md).
- **On a Mac** the first recording asks for three permissions: **Microphone**, **Screen Recording**
  (Chromium needs a screen source to hand over system audio; that video is discarded, so denying it
  only costs nothing), and **System Audio Recording Only**, which is what captures everyone else —
  without it the recording stops with a "system audio is blocked" error instead of saving a silent
  right channel. macOS 14.2 or newer is required for system audio. The Documents folder prompt
  appears the first time a recording is saved. **Auto-record** works on macOS 14.2+: the monitor
  watches which app is capturing the microphone, and the Windows names in the call-app list
  (Zoom.exe, Teams.exe, ms-teams.exe, Discord.exe, …) are recognised for the Mac apps too. Teams
  window focus works. Calendar meeting info comes from **macOS Calendar** (any account under System
  Settings → Internet Accounts with Calendars on; the first Check Connection asks for Calendar
  access) or from the **Microsoft 365** source — Outlook for Mac itself shares no calendar. The hotkeys, manual recording, transcription, and analysis work as on Windows;
  pre/post transcription commands run through `/bin/sh`.
- **On Linux** recording, transcription and analysis work as they do elsewhere, and transcripts can
  be made on this computer: set Engine to *Built-in speech on this computer* in Settings → Meetings,
  which uses the same built-in engine as dictation and the voice apps. You are separated from the
  call by audio channel, and the people on the call are separated by voice, so anyone enrolled once
  under **Known voices** is named in every later transcript and everyone else is numbered. Profiles
  are ordinary `.npy` files, the same ones the Windows helper writes, so the folder copies between
  machines. **Auto-record** watches which application has taken the microphone, but the names to
  list are program names such as `zoom` or `chromium` rather than Windows `.exe` names. Two things
  do not work: **meeting info from a calendar on this computer**, since Linux has no single desktop
  calendar to read, so the **Microsoft 365** source is preselected and the local option is greyed
  out; and the **Teams** tiles that focus the Teams window first, because Wayland does not allow
  focusing another application's window. Zoom is unaffected — its shortcuts need no focus.

## Slide capture

Enable **Meeting Slide Capture** (Settings → Meeting → Meeting Slide Capture) to grab a
screenshot of a presentation window each time the slide changes — automatically, while you
record. It watches for the picture to *settle*: a static slide is saved once, and live video
(which never settles) is never captured, so you get the slides without the motion.

When enabled, a **Slide Capture** column appears on the meeting panel (toggled from the top
bar — see Panel columns below):

- **Select window** — opens a picker of open windows (filtered to the app set in Settings,
  e.g. `ms-teams`). Pick the one showing the presentation. You can select ahead of the call.
- **Start / Stop capture** — begins or ends automatic slide capture. Enabled only while a
  recording is running, so every slide has a home. Turns red while capturing, with a live
  slide count.
- **Manual capture** — saves the current frame immediately, regardless of the automatic
  detection (also recording-only).

Capture uses the same screen-capture API the OS uses, so it reads Teams/Electron windows
correctly — but a **minimized** window can't be captured (the OS hands back a black frame);
you'll get a "restore the window" notice instead of black slides.

Slides file into a **`<recording>-screenshots\`** folder right next to the WAV, named
`YYYYMMDD-HHMMSS-slideNNN.png` at the moment each is captured. That folder is a sidecar of the
recording: it renames when the meeting name is appended and travels with the WAV all the way
through transcription and analysis (into the meeting's folder, or its `details\` subfolder,
wherever the recording lands).

Optional **global hotkeys** (Settings) drive the same three actions without touching the
panel — defaults `Ctrl+Alt+S` (start/stop), `Ctrl+Alt+W` (select window), `Ctrl+Alt+C`
(manual). Each needs Ctrl and/or Alt and they must differ. An **auto-stop** setting ends a
forgotten capture after N idle minutes.

## Highlights

Enable **Meeting Highlights** (Settings → Meeting → Capture) to flag moments while a meeting
is running. Tap **Start highlighting** when something worth remembering begins, tap again when
it's done. The flagged spans are handed to the analysis AI, which opens the meeting notes with
a **Highlights** section calling out what was said in each one.

When enabled, a **Highlight** column appears on the meeting panel:

- **Start / Stop highlighting** — opens and closes a span. Turns red with a pulsing dot while
  a span is open. Enabled only while a recording is running, since a highlight is an offset
  into that recording.
- **Clear current highlight** — throws away the span in progress (a mis-tap). Finished spans
  are untouched; there's no undo for those, by design — the analysis just gets one extra
  moment to describe.
- The status line shows the running span length while highlighting, and the count so far
  otherwise.

If a call ends while a span is still open, it's **auto-closed** at the end of the recording —
losing the flag would be worse than a slightly long one. A start-and-stop inside one second is
dropped as a mis-tap.

Spans are stored as millisecond offsets from the start of the recording, in the recording's
**`<recording>.json`** sidecar (the same file the Outlook lookup writes). That's the same clock
the diarizer uses for segment `start`/`end`, so they line up exactly — no alignment guesswork,
unlike a Teams VTT. The sidecar renames with the WAV and travels with it through transcription,
so highlights reach the analysis wherever the recording lands.

## Panel columns

The meeting panel's three utility columns — **Control** (volume, mic, share screen),
**Slide Capture**, and **Highlight** — are each toggled by a button at the left of the top bar.
All three start closed, and the set you leave open is remembered across restarts. Slide Capture
and Highlight only appear when their feature is enabled in Settings.

## Honest limits

Bedrock Panel has no way to know whether a call is actually active — a tap just sends the
configured keystroke. If nothing's on the call, nothing visibly happens. There's no
on-panel call timer or participant list; this is a remote control, not a client.
Transcription progress is elapsed time only — the diarizer reports no percentage, so
none is shown.

## Transcribing on a Mac without a server

On macOS the Meeting settings offer a **Transcription engine**: *Built-in macOS speech* (the
default) transcribes each recording on the Mac itself with Apple's on-device speech — no server,
nothing leaves the machine — and files the same `<name>-diarizer-response.json` a diarizer server
would, so the AI notes and the library work unchanged. Speakers come from the recording's stereo
layout: the microphone channel is labelled with **Your name**, the system-audio channel "Others";
one remote voice cannot be told from another. Choose *Diarizer server* for named attendees,
enrolled voices, and the speaker report. Details and permissions: [macos.md](macos.md).

## Meeting audio on a speaker

**Off by default.** Editor → Settings → Meeting → *Send call audio to a speaker through Music Assistant*.

While one of the **Call apps** holds the microphone, Bedrock Panel sends this computer's system audio (what the
others say, never your microphone) to Music Assistant's **VBAN Receiver** plugin as 48 kHz, 16-bit stereo over
UDP. It stops 5 seconds after the call app lets go of the mic. It does not depend on recording.

Set up the plugin in Music Assistant (Settings → Plugins → Add a plugin → VBAN Receiver) with the same UDP port and
stream name as the editor shows, format S16LE, sample rate 48000, 2 channels, and the sending computer's address.

Bedrock Panel does not choose or start a speaker. With **Busy status** and its Home Assistant (MQTT) option on, the
busy sensor carries a `meeting_audio` attribute (`true` while audio is being sent) for an automation to act on. The
playable source in Music Assistant is `<VBAN Receiver instance id>://audio_source/main`.

Everything the computer plays during the call is sent, unencrypted, and played out loud.

Leave the computer's sound unmuted. With some audio drivers, muting the computer also silences what Bedrock Panel
captures, so the speaker goes quiet.
