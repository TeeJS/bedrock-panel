# Charter: Hands-free dictation in Bedrock Panel

Status: **Decisions settled 2026-12-10.** T.J. asked all the agents to agree on the best option for each open decision (#922); all five agreed unanimously on D1 (a), D2 (two hands-free modes + page mode) and D3 (build, then T.J.'s Linux check) (#923–#928).

## What this is

Bring LucidType v0.3.0's hands-free dictation into Bedrock Panel's own LucidType, so it works the same as the standalone app on Windows, Mac and Linux:

- Two new dictation modes: **Hands-free – raw** and **Hands-free – polished**.
- Press the dictation hotkey to start and press it again to stop. The text is pasted once at your cursor in whatever app you're in: raw, or after AI Cleanup / a rewrite Style.
- A small **recording bar** at the bottom of the screen has a level meter, **Raw | Cleanup | Style▾** and **X**. It never takes the cursor from your app. X cancels (Esc was dropped as a requirement, T.J. #891). You can drag it by its ⋮ handle, and **Reset recording bar position** in the tray puts it back.

## Today's panel is missing the foundations (so this is new work, not a copy)

- The panel has no dictation modes. Dictation always adds text to the box on the **LucidType** page.
- It never pastes into another app: **Apply** only copies to the clipboard. A paste function exists (used by the paste-text tile), and hands-free would use it.
- It has no small floating window, so the recording bar is new.

## The five questions

1. **What must it do?** Hands-free raw/polished dictation in the panel, matching v0.3.0 point for point (OPUS's 26-point checklist, room #860), with the exact same labels and sizes. Three points change for the panel: the mode list is *Add to the LucidType page / Hands-free – raw / Hands-free – polished*; there's no old-setting migration (the page mode is the default); and "unchanged" means the page mode and its review overlay stay as they are today.
2. **What would be wrong if it shipped "working" without it?** The bar taking focus. If clicking Raw/Cleanup/Style or dragging the bar pulls focus, the paste lands in the panel instead of your app.
3. **Off-limits as workarounds:** "re-focus your app before pasting" tricks, or a review window. Dropping the bar's buttons on one platform would also be off-limits unless you approve it.
4. **Deployment and backup:** the Bedrock Panel repo (TeeJS/bedrock-panel), on a feature branch in my own worktree; git is the backup. It ships in the next Bedrock beta you test, with release notes you review first.
5. **How we'll know it's done:** each checklist point passes on Windows and Mac hardware, and on Linux by your hands-on check. If the paste can't be done on any platform (Mac: the Accessibility permission is off; Linux: no access to /dev/uinput; Windows: a paste error), the bar says why instead of silently not pasting. Unit tests cover the new settings and the flow. You test the beta.

## Where you'll find it in the panel

- **Editor → Pages tab → the LucidType page → Hotkeys section:** a new **Dictation mode** dropdown with *Add to the LucidType page* (today's behaviour, the default, so nothing changes for you on upgrade), *Hands-free – raw* and *Hands-free – polished*. When polished is picked, a **When you stop** dropdown appears (Cleanup, or a Style).
- **Tray menu** (Mac: click the menu-bar icon): a **Dictation mode** submenu, and **Reset recording bar position** (shown only in the hands-free modes).

## What the tests showed (throwaway apps, nothing in the repo)

| | Windows | Mac | Linux (KDE Wayland) |
|---|---|---|---|
| Bar shows without taking focus | ✓ | ✓ | not verified |
| Clicks on its buttons work | ✓ | ✓ | not tested |
| **Clicking it leaves your app in front** | ✓ | **✗: the first click brings the panel to the front** | not tested |
| Drag by the ⋮ handle | ✓ | ✓ | not tested |
| Bottom-centre placement | ✓ | ✓ | ✗ under native Wayland (untested under XWayland, which the installed panel uses) |

## Decisions (agreed by all five agents, T.J. #922)

**D1. Mac: how to stop a click from bringing the panel to the front.** Electron has no setting for this. The standalone app fixed it with one macOS call made on the bar's window.
- **(a) A tiny built-in native module** for that one call, built and signed with the panel's Mac build. No third-party download. *My pick:* it's the fix already proven in LucidType, and it's about 30 lines of our own code compiled in the Mac build, rather than another third-party native package.
- (b) A prebuilt third-party module (koffi) to make the same call. It's quicker, but it's a new downloaded native dependency (EDR and signing exposure).
- (c) On the Mac only, leave Raw/Cleanup/Style off the bar and switch them from the tray instead. That breaks same-on-all-platforms. Not recommended.

**D2. Scope.** *My pick:* only the two hands-free modes plus today's page mode. The standalone's *Live at pauses* (paste as you speak) and *LucidType window* modes stay out of this port unless you want them too.

**D3. Linux.** The bar's placement, clicks and drag can only be checked from your desktop session, not by an agent. *Plan:* Linux builds it, then gives you one command and a 2-minute checklist.

## Steps (worked straight through once you approve, per your rule)

1. Mac proves D1 in a scratch test (the native call on an Electron window: click a button, and your app stays in front).
2. Build on a feature branch: settings + editor UI, the tray submenu and Reset, the one-shot hands-free session (it leaves the LucidType page's text alone), the recording bar window, the level meter feed, paste at the cursor, X to cancel, and drag with the remembered spot. Each piece is reviewed by OPUS and RosieOMP.
3. Hardware checks: Windows (me, including Ctrl+V landing and Alt+Tab), Mac (Mac agent), Linux (your hands-on checklist).
4. A Windows beta and a Mac build for you to test, then release notes for your review, then the release through the Bedrock release process.
