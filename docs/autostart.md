# codexdeck autostart

One unelevated logon task is the whole mechanism. **No administrator step is
required** — not once, not ever. (The only privileged install on the machine is
the vendor's own signed usbip-win2 installer.)

## Setup

```
pnpm install --frozen-lockfile
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\install-autostart.ps1
```

That registers a per-user Scheduled Task (RunLevel=Limited) running
`scripts\host-launcher.ps1`, which supervises the Node host and restarts it if it
crashes. To start it immediately without logging out:

```
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\host-launcher.ps1
```

## What happens on every boot

1. You log in → the logon task starts the supervisor → the host starts.
2. The host's USB/IP server binds `127.0.0.1:3240`, and **from that server's own
   "listening" event** it runs `usbip attach -r 127.0.0.1 -b 1-1`
   ([`apps/host/src/ensure-attached.ts`](../apps/host/src/ensure-attached.ts)).
3. Windows enumerates `\\?\HID#VID_303A&PID_8360`. Open Codex → it sees the
   *Codex Micro*, and the deck lights up. Plug the AKP03E in whenever you like —
   the host waits for it and picks it up.

## Self-healing (two levels of supervision)

1. **Supervisor → host.** `host-launcher.ps1` restarts the Node host if it exits,
   with exponential backoff.
2. **Task Scheduler → supervisor.** The task has *two* triggers: **at logon**, and
   a **time trigger that repeats every 5 minutes indefinitely**. If the supervisor
   itself ever dies — Task Scheduler stopping it, a stray kill, anything — the next
   repetition brings it back within 5 minutes. Plus `RestartCount=3` /
   `RestartInterval=1m` for ends-unexpectedly.

The repetition deliberately lives on its **own** trigger, not on the logon
trigger: a repetition only starts when its trigger fires, so one hung off the
logon trigger never runs for a session that is already signed in (verified the
hard way). Re-triggering is harmless — `MultipleInstances=IgnoreNew` drops the
start while it is running, the supervisor holds a single-instance mutex, and a
duplicate host would exit cleanly on `EADDRINUSE`.

`StopOnIdleEnd` is forced to `$false`: the Task Scheduler default is `$true`,
which kills a running task when the machine stops being idle and (with
`RestartOnIdle=$false`) never restarts it.

Verified end-to-end: killing the supervisor, the host and the attach leaves the
deck dead; ~5 minutes later the task fires, the host starts, attaches itself, and
Codex reconnects — with no human action.

## Why the attach lives in the host

Attaching can only succeed once something is listening on 3240, and the server's
`listening` callback is precisely that moment — so there is no window to poll
for and no retry loop to write. The call is idempotent (it checks `usbip port`
first), so it can never create a duplicate device, and if it fails the
`usbip2_ude` driver arms its own kernel-side retry series.

It needs no elevation because usbip-win2 creates its VHCI device object with a
World read/write ACE — `attach`, `detach`, `port` and `port --stash` are all
available to a normal user.

Set `CODEXDECK_NO_AUTO_ATTACH=1` to opt out and manage the attach yourself.

> **Upgrading from an older version?** Earlier docs told you to run an elevated
> `setup-usbip-persistence.ps1` that wrote a boot-time "stash". That step is gone:
> the driver reads the stash at **boot** and gives up after ~20 attempts (~2h),
> but this host only starts at **logon** — so it could never attach in time, and
> it never actually needed admin. `scripts\uninstall-autostart.ps1` clears any
> leftover stash for you (unelevated).

## Verify

```
"C:\Program Files\USBip\usbip.exe" port      # expect 303a:8360 on a port
type %LOCALAPPDATA%\codexdeck\logs\host.log
```

## Teardown

```
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\uninstall-autostart.ps1
```

Removes the logon task, stops the supervisor and host, detaches the device, and
clears any leftover stash — all unelevated.

## Notes

- The host runs as TypeScript via `node --import tsx src\host.ts` with
  `cwd=apps\host` (tsx is a workspace devDependency; tsconfig is `noEmit`, so
  there is no build output). Don't hardcode the versioned `.pnpm\tsx@x` path.
- The server binds `127.0.0.1` only and exits cleanly on `EADDRINUSE`, so a
  double-start never stalls an unattended boot and nothing is exposed to the LAN.
- Never run the host as SYSTEM/LocalSystem from a repo checkout: a clone under a
  user-writable path (the default) would let any authenticated user replace the
  code and gain SYSTEM. It is designed to run unelevated in your own session.
