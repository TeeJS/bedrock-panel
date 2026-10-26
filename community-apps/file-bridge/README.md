# FileBridge monitor (`file-bridge`)

A read-only panel page showing what **FileBridge** is doing on this PC.

FileBridge used to run inside Bedrock Panel (up to 1.7.4). It is now its own Windows app,
[TeeJS/filebridge](https://github.com/TeeJS/filebridge), which manages and runs the jobs in a
normal desktop window and keeps running in the tray. This page only **reports**. It has no
controls and never starts, stops or changes anything.

## What it shows

- **The run in progress:** the job, its phase (scanning, copying, checking for deletions,
  downloading), a progress bar, the file being handled, transfer rate, and the live
  up-to-date · to copy · filtered tally.
- **When idle:** the next scheduled run and the one after, the last finished run, or
  "Scheduled runs are paused".
- **Every job:** a result dot (ok, failed, running, never run, off), the last run, and the next run.
- **Grand totals** across all runs.
- **FileBridge isn't running:** shown when its status heartbeat is more than 90 seconds old or it
  quit. The last-known job list stays visible.
- **FileBridge isn't installed:** shown with a warning when old Bedrock Panel jobs are still
  waiting to be imported. From this version on, nothing runs them until FileBridge is installed.

## Moving from the Bedrock Panel version

1. Install FileBridge from its [Releases](https://github.com/TeeJS/filebridge/releases) page.
2. On its first screen, click **Import**. Your jobs, stats, filters, rules, seen-ledgers and
   history come across, and Bedrock Panel's copy of `jobs.json` is renamed (nothing is deleted).
3. Update this app with **Check for updates**, then restart Bedrock Panel. The page becomes this
   monitor.

## How it works

FileBridge writes `%APPDATA%\FileBridge\status.json` (schema 1) whenever something changes, at
most once a second, plus a heartbeat every 30 seconds. It holds no secrets, tokens or cookies.
`server.js` reads that file and nothing else. No options are needed.
