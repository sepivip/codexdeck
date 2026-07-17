# codexdeck

Make an **Ajazz AKP03E** present itself to the **OpenAI Codex desktop app** as a real
**Codex Micro** macro pad — the 6 LCD keys become the agent keys and light with each Codex
task's live state; the knobs and buttons drive Codex actions (approve/reject, reasoning
depth, push-to-talk, submit). No vendor hardware required.

Windows-first. A retarget of the MIT project
[`mpociot/codex-micro-stream-deck-emulator`](https://github.com/mpociot/codex-micro-stream-deck-emulator)
(Elgato Stream Deck / macOS) to the AKP03E and Windows, reusing the AKP03E device stack from
`claudedeck`.

> **Status:** early / private. Design spec lives in
> [`docs/superpowers/specs/`](docs/superpowers/specs/).

> **Not affiliated with OpenAI, Work Louder, or Elgato.** "Codex", "Codex Micro", "Stream
> Deck", and "Work Louder" are trademarks of their owners. This is an independent
> interoperability project for people who own the hardware.

## Hardware

- **Ajazz AKP03E** (USB `0300:3002`, CRT protocol v3) — 6 LCD keys, 3 buttons, 3 knobs.
- Emulation target: **Codex Micro** (USB `0x303A:0x8360`).

## License

[MIT](LICENSE). See [`NOTICE`](NOTICE) for credits.
