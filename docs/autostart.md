# codexdeck autostart & reboot persistence

Two decoupled lanes make the Codex Micro reappear after every reboot with the
only manual step being *you launching Codex*. Elevation is needed exactly once.

- **Lane A — unelevated, every logon:** a per-user logon Scheduled Task runs
  `scripts\host-launcher.ps1`, which supervises the Node host (USB/IP server on
  `127.0.0.1:3240` + AKP03E bridge) and restarts it on crash.
- **Lane B — elevated, once:** `scripts\setup-usbip-persistence.ps1` attaches the
  virtual device and writes it into the usbip-win2 driver *stash* so the
  `usbip2_ude` driver re-attaches it on every boot by itself.

## One-time setup (in this order)

1. Install deps (respects pnpm / `minimumReleaseAge`):
   ```
   pnpm install --frozen-lockfile
   ```
2. **UNELEVATED** — register the logon task (falls back to a `shell:startup`
   shortcut if policy blocks task registration):
   ```
   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\install-autostart.ps1
   ```
3. Get the host listening now (either log off/on, or run the launcher directly):
   ```
   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\host-launcher.ps1
   ```
4. **ELEVATED (the only admin step, once)** — attach + stash:
   ```
   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\setup-usbip-persistence.ps1
   ```
   It waits for `127.0.0.1:3240`, runs `usbip attach -r 127.0.0.1 -b 1-1`,
   `usbip port --stash`, and verifies with `usbip list --stashed`. Add `-Tune`
   to also lower the post-boot reconnect delay (opt-in; see Notes).

## Every boot after that (automatic)

1. `usbip2_ude` driver loads early, reads the stash, and background-retries the
   attach of `127.0.0.1:3240` busid `1-1`.
2. You log in → the logon task starts `host-launcher.ps1` → the host server
   listens on 3240 and waits for the AKP03E (plug it in any time).
3. The next driver retry connects; Windows enumerates
   `\\?\HID#VID_303A&PID_8360`. Open Codex → it sees the *Codex Micro* and the
   deck lights up.

## Verify

```
"C:\Program Files\USBip\usbip.exe" list --stashed     # expect 127.0.0.1 busid 1-1
type %LOCALAPPDATA%\codexdeck\logs\host.log
```

## Teardown

- Remove autostart + stop the host (unelevated):
  ```
  powershell -NoProfile -ExecutionPolicy Bypass -File scripts\uninstall-autostart.ps1
  ```
- Clear reboot persistence (**elevated**):
  ```
  & "C:\Program Files\USBip\usbip.exe" attach --stop-all
  & "C:\Program Files\USBip\usbip.exe" detach -a
  & "C:\Program Files\USBip\usbip.exe" port --stash   # re-snapshot empty = clears the stash
  ```

## Notes

- The host runs as TypeScript via `node --import tsx src\host.ts` with
  `cwd=apps\host` (tsx is a workspace devDependency; there is no build output —
  tsconfig is `noEmit`). Do not hardcode the versioned `.pnpm\tsx@x` path.
- The server binds `127.0.0.1` only and exits cleanly on `EADDRINUSE`, so a
  double-start or the Windows Firewall never stalls an unattended boot.
- `port --stash` snapshots whatever is attached *now* — always attach first,
  then stash. Stashing with nothing attached is how you clear it.
- The default reattach policy retries in the background (first retry ~30s, giving
  up after ~20 attempts spanning hours), so a logon-started server is caught with
  no dark window worth tuning. `-Tune` writes `ReattachFirstDelay=2` /
  `ReattachMaxAttempts=100000` under `...\Services\usbip2_ude\Parameters`, but
  those key names/units are per the usbip-win2 wiki and were **not** verified on
  this build — if wrong they are ignored and the (working) defaults apply, which
  is why tuning is opt-in.
