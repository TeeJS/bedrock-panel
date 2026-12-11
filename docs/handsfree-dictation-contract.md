# Hands-free dictation: build contract

This is the contract every piece is built against, so the parts fit together. The charter
(`docs/handsfree-dictation-charter.md`) says WHAT the feature does. OPUS's checklist (room #860, minus
points #1, #3 and #25, which differ in the panel, and #16's Esc, which is dropped) gives the exact
behaviour. This file says WHO builds which part and HOW the parts connect.

**One source of names and numbers:** `app/lucidtypeModes.js`. Every label, settings key, default,
message text, timing and size comes from it. Never retype a label or a number in your own file. If you
need something it doesn't have, ask Claude to add it there.

## Rules for everyone

- Branch from `feature/handsfree-dictation` and name it `hf/<you>-<area>`. Open a PR into
  `feature/handsfree-dictation`. Claude merges each PR once its named reviewer has posted "ok" in the room.
- Touch only the files assigned to you. If you need a change in someone else's file, ask its owner in the room.
- Post START and END for every step in the room. In your END, give the PR link and what you tested.
- Keep commit messages terse, and don't bump any version. Comments explain *why*, the house style.
- No `focus()` calls on the bar, ever. Nothing in this feature may take keyboard focus from the user's app.
- EDR rules: don't spawn shells, open listening sockets or download anything at runtime.

## Settings (on the lucidtype page's `grid.options`)

| key (`KEYS.*`) | values | default |
|---|---|---|
| `dictationMode` | `page`, `raw`, `polished` | `page` (today's behaviour) |
| `handsfreeFinish` | `cleanup`, `style` | `cleanup` (used for polished only) |
| `handsfreeStyle` | `professional`, `concise`, `confident`, `custom` | `professional` |
| `barPos` | `null` or `{x, y}` fractions | `null` (bottom centre) |

`barPos` (#17): `x = (barLeft − workLeft) / (workWidth − barWidth)` and
`y = (workBottom − barBottom) / workHeight`. The default spot is horizontally centred, with
`barBottom = workBottom − BAR.GAP`. Every value is clamped so the bar stays fully on the screen.

**Writes (#26):** main.js is the only writer. Tray mode changes, drags and Reset go through main's
`setLucidOption(key, value)`, which changes the live config and saves it. An Editor Save keeps the live
`barPos` (the Editor never edits it). It also keeps the live `dictationMode` unless the Editor's
dropdown was changed during that session; the Editor sends `lucidModeTouched: true` in the save
payload when it was.

## Recording bar IPC (main ⇄ bar renderer)

The preload `app/lucidtype-bar-preload.js` exposes `window.lucidBar`:
`{ onState(cb), onLevel(cb), action(obj) }`.

- main → bar `lucid-bar-state`: `{ phase, choice, style, customAvailable, message, messageLevel, accent, dark }`
  - `phase`: `'recording'` | `'working'` | `'message'`
  - `choice`: `'raw'` | `'cleanup'` | `'style'`, plus `style` (one of the four style values)
  - `customAvailable`: false means the Custom item shows `TEXT.customDisabled`, disabled (#14)
  - `message`: already cut to `LIMITS.MSG_MAX`. It can show during `'recording'` (#20); `''` means none.
  - `messageLevel`: `'error'` | `'warn'` | `''`
  - `accent`: CSS colour for the 1 px outline (#15). `dark`: the theme's light/dark mode.
- main → bar `lucid-bar-level`: a number from 0 to 1, only while recording. It comes once per 256 ms audio buffer (about 4 per second, the capture's own rate), so the bar's meter should ease between values (a CSS transition of about 200 ms).
- bar → main `lucid-bar-action`:
  - `{type:'choose', choice:'raw'|'cleanup'}` or `{type:'choose', choice:'style', style}`
  - `{type:'cancel'}`, sent by X. It works in every phase (#16, #24).
  - `{type:'drag-start'}` on pointerdown on the ⋮ grip, and `{type:'drag-end'}` on pointerup or lostpointercapture.
  - `{type:'size', width, height}`: the content size after any layout change, such as the Style menu
    opening or a message showing. The host grows the window upward and keeps its bottom edge fixed (#11).

The Raw / Cleanup / Style buttons are disabled in `'working'` and `'message'`. X is never disabled.

## Bar window host: `app/lucidtypeBarWindow.js` (owner RosieOMP)

```js
createBarWindow({ preload, url, activeDisplay, getPos, savePos, onAction, noActivate, log })
  -> { show(state), setState(state), setLevel(v), hide(), resetPosition(), isOpen() }
```

- `activeDisplay()` returns the Electron Display to open on (main supplies it). `getPos()` returns the
  valid `barPos` or null. `savePos(pos|null)` persists it through main.
- Window options: `frame:false`, `transparent:true`, `resizable:false`, `focusable:false`,
  `skipTaskbar:true`, `hasShadow:false`, `show:false`. Then `setAlwaysOnTop(true,'screen-saver')`.
  On Mac add `type:'panel'`, `acceptFirstMouse:true` and `setVisibleOnAllWorkspaces(true)`, and call
  `noActivate(win)` once before the first show. Show only with `showInactive()`.
- Width is at least `BAR.MIN_WIDTH`. Place the bar from `getPos()` on `activeDisplay()`, or at the
  default spot. Clamp it on screen.
- Drag (#17): the host handles `drag-start` and `drag-end` itself; they never reach `onAction`. On
  `drag-start`, poll `screen.getCursorScreenPoint()` every 16 ms and `setPosition` with the grab offset.
  On `drag-end`, stop polling and `savePos()` the fractions. Stop polling on `hide()` too.
- `resetPosition()` calls `savePos(null)`. If a bar is open, it moves to the default spot and returns
  true. Otherwise it returns false, and main shows the notice.
- Every other action goes to `onAction(action)`.

## Bar renderer: `app/lucidtype-bar.html` + `lucidtype-bar.js` (owner RosieOMP)

The row, left to right (#12): the ⋮ grip, a mic icon, the live level meter, Raw | Cleanup | Style▾,
then X. The Style▾ menu opens above the row (#14). There's a 1 px `accent` outline with an 8 px radius
(`BAR.*`), and a transparent window background outside the rounded rectangle. `'working'` shows
`TEXT.working`. The renderer must not call `focus()` or put focus in any input. It sends
`{type:'size'}` after every layout change.

## Mac no-activate: `native/mac/noactivate.m` + `app/macNoActivate.js` + `build-mac-helpers.js` step (owner Mac)

`require('./macNoActivate').preventActivation(win) -> boolean`. It is a no-op returning false off
darwin, or when the addon is missing or the method doesn't exist. Each case is logged once.

## Paste readiness: `mediaKeys.pasteReadiness()` (Linux owns its backend, Mac the darwin branch)

`pasteReadiness() -> { ok: true } | { ok: false, reason: 'uinput' | 'accessibility' | 'unavailable' }`
- It must not prompt or open settings; it only reports.
- Linux backend: `'uinput'` when the input helper failed, otherwise ok.
- Robot backend: `'unavailable'` when robotjs didn't load. On darwin it also returns
  `'accessibility'` when Accessibility isn't granted.

## Mac pasting: `app/macPaste.js` + `app/lucidtypePasteSetup.js` + `native/mac/keystrokes.m` (owner Mac)

The same rules as LucidType. On a Mac `pasteAtCursor` hands over to `macPaste.paste(text, isCurrent)`.
- The text always goes on the clipboard first. Nothing retries when the permission changes later.
- **Not allowed:** no key is pressed. The bar shows `TEXT.pasteNoAccessibility` with a button, and the
  "Pasting" window plus macOS's own page open by themselves (at most once a minute). Before macOS 27.3, the
  first time in a run it is macOS's own permission box instead of the page. One action never brings up both:
  the window has a button for each, and the bar's button opens the page.
- **macOS 27.3+ "Choose Apps", and this app isn't chosen:** Cmd+V is still tried, then the bar says so
  (`TEXT.pasteNotListed`) with the same button, at most once a minute per app; in between the bar
  closes quietly, and the result is `quiet`, never `ok`. Nothing opens by itself.
- **Clipboard only** (`settings.handsfreePaste`): no key and no permission; the bar says the text is ready.
- **The add-on won't load:** no key, and the old keystroke code is never used instead; "Clipboard only"
  still works. The bar's button leads to the window, which offers the download.
- The window also opens when hands-free is switched on (tray or editor) and macOS would block it, but never
  while something is being dictated or the bar shows a message: it waits for the end (`lucidBusy`, `offerPasteSetup`). Its buttons and
  the editor's are off until then too.
- The choice is the app's, not a page's: `config.settings.handsfreePaste`, changed only in the window and saved
  right away. A failed save puts the old one back and says so; an editor Save never undoes it
  (`keepLivePasteMethod`).
- **The add-on loads but can't answer** (`permission()` throws): that is our fault, so it never counts as macOS
  saying no and never opens System Settings. The bar says `TEXT.pasteCheckFailed`.

## A button on a bar message

`M.ACTIONS.<name> = { id, label }`. `showThenClose(text, ms, level, action)` or `setMessage(text, level,
action)` shows it, and the state gains `messageAction`. A click sends `{type:'message-action'}`; the
controller first discards anything still running, then calls `onMessageAction(id)` in main.

## Editor + tray (owner OPUS)

- Editor (`app/config.js`, LucidType page box → Hotkeys section):
  - Add a **Dictation mode** dropdown (`MODES`).
  - When the mode is polished, show **When you stop** (`FINISHES`). When that is Style, also show the
    style dropdown (`STYLES`).
  - Saving Custom without a `rewriteCustomPrompt` is blocked with `TEXT.customNeedsPrompt` (#4).
  - Add the hint line: "Press the dictation hotkey to start and again to stop. The text is pasted at
    your cursor. The recording bar's X cancels."
  - Get every value from `configApi.getLucidModes()`, which Claude adds. It returns
    `{ MODES, FINISHES, STYLES, DEFAULTS, TEXT }` with the functions stripped.
  - Send `lucidModeTouched` as described under Writes.
- Tray (`app/lucidtypeTray.js`, pure, unit-tested):
  `lucidTrayItems({ hasPage, mode, setMode, resetBar }) -> MenuItemConstructorOptions[]`
  - Return `[]` when there's no LucidType page.
  - Otherwise return a `TEXT.modeMenu` submenu of radio items from `MODES` (#2), followed by
    `TEXT.resetBar` only when `isHandsfree(mode)` (#18).

## Controller, capture, main wiring (owner Claude)

- `app/lucidtypeHandsfree.js` + tests: the session state machine, errors #19–#24, the X discard, and
  the late AI result being thrown away.
- Capture: `lucidDictation.startSession({ onText, onLevel, onSttError })` transcribes in order and
  never touches the page's own text. The capture renderer sends levels only during a session.
- main.js:
  - The hotkey goes to page dictation or the hands-free session by mode, on each press.
  - `setLucidOption`, the Editor-save merge, `getLucidModes` and the tray insertion.
  - `pasteAtCursor(text)` uses `pasteReadiness()` and returns `{ok, reason}`. The text stays on the
    clipboard whatever happens.
  - `activeDisplay()` and the bar host wiring.

## Reviews (a different agent checks each piece)

| piece | owner | reviewer | also runs it |
|---|---|---|---|
| modes, controller, capture, main wiring | Claude | RosieOMP | OPUS traces it against #860 |
| bar host + renderer | RosieOMP | Claude | Mac (Mac placement) |
| Mac addon, loader, build step, darwin readiness | Mac | Claude | RosieOMP (Windows cross-build) |
| editor + tray | OPUS | Linux (npm test) | RosieOMP (runs the editor) |
| Linux readiness + tests, Linux checklist | Linux | OPUS | n/a |

Claude reads every merged PR against this contract for cohesion: the same names, texts and patterns
throughout.
