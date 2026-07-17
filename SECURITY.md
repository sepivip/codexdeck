# Security

codexdeck runs entirely on your own machine. It opens **no external network
connections**: the bridge listens on a local Windows named pipe
(`\\.\pipe\codex-micro-vhid`) and a localhost WebSocket only.

## What the shim does

To make the Codex desktop app detect the virtual device, codexdeck injects a small
CommonJS module into the app at launch via `NODE_OPTIONS="--require …"`. This runs
inside the app's process. It:

- patches only `node-hid` (advertises a fake Codex Micro; forwards 64-byte HID
  reports over the local named pipe), delegating everything else to the real module;
- modifies **no app files** and leaves the app's code signature untouched;
- never crashes the host app if it fails to load (guarded).

It is for **personal use on your own machine** and may break when the app updates.

## Env-var hygiene

`NODE_OPTIONS` is set **process-scoped** for the launched Codex app only — never at
User or Machine scope. A global `NODE_OPTIONS` would make every `node`/`npm` process
on your machine load the preload; codexdeck never does this.

## Reporting

This is an early, private project. Report issues privately to the maintainer.
