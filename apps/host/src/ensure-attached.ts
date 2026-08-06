import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { promisify } from "node:util";

const run = promisify(execFile);
const ts = () => new Date().toISOString().slice(11, 23);
const hlog = (...a: unknown[]) => console.log(ts(), "[host]", ...a);
const herr = (...a: unknown[]) => console.error(ts(), "[host]", ...a);

// Attaching the fabricated device to the usbip-win2 VHCI is what makes Windows
// enumerate \\?\HID#VID_303A&PID_8360 — the path Codex requires. This is done
// HERE, from the server's own "listening" event, because that event IS the
// precondition for a successful attach: there is no window in which we are
// attachable but not yet listening, so no polling or retry loop is needed.
//
// It deliberately does NOT need elevation: usbip-win2 creates its VHCI device
// object with a World read/write ACE, so attach/detach/port all work as a normal
// user. (The one-time "elevated stash" this replaces could never help a host
// that starts at logon: the driver reads the stash at BOOT and gives up after
// ~20 attempts / ~2h, long before anyone logs in.)
//
// If the attach fails (e.g. the VHCI driver isn't installed yet), the kernel
// driver arms its own retry series — we don't duplicate that here.

const USBIP_EXE = process.env.CODEXDECK_USBIP ?? "C:\\Program Files\\USBip\\usbip.exe";
const BUSID = "1-1";
const REMOTE = "127.0.0.1";
const DEVICE_RE = /303a:8360/i;
const TIMEOUT_MS = 10_000;

/**
 * Ensure the virtual Codex Micro is attached to the local VHCI. Idempotent: if
 * the device is already attached (a previous run, or the driver's own stashed
 * re-attach) this is a no-op, so it can never produce a duplicate device.
 *
 * Never throws — a failure here must not take down the USB/IP server.
 */
export async function ensureAttached(): Promise<void> {
  if (process.env.CODEXDECK_NO_AUTO_ATTACH === "1") return;

  if (!existsSync(USBIP_EXE)) {
    hlog(`usbip.exe not found at ${USBIP_EXE} — skipping auto-attach ` +
      `(install usbip-win2, or attach manually: usbip attach -r ${REMOTE} -b ${BUSID})`);
    return;
  }

  try {
    const { stdout } = await run(USBIP_EXE, ["port"], { timeout: TIMEOUT_MS, windowsHide: true });
    if (DEVICE_RE.test(stdout)) {
      hlog("virtual Codex Micro already attached");
      return;
    }
  } catch (e) {
    // `usbip port` failing (driver missing/unreachable) is not fatal — try the
    // attach anyway and let its own error reporting speak.
    hlog(`could not query usbip ports: ${(e as Error).message}`);
  }

  try {
    const { stdout, stderr } = await run(USBIP_EXE, ["attach", "-r", REMOTE, "-b", BUSID], {
      timeout: TIMEOUT_MS,
      windowsHide: true,
    });
    hlog(`attached virtual Codex Micro: ${(stdout || stderr).trim()}`);
  } catch (e) {
    herr(`auto-attach failed: ${(e as Error).message.trim()} — ` +
        `the VHCI driver will retry on its own; or run: usbip attach -r ${REMOTE} -b ${BUSID}`,
    );
  }
}
