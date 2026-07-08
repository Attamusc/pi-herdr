# pi-herdr

Pi extension that reports agent state to [herdr](https://herdr.dev).

Herdr shows which agent panes are blocked, working, done, or idle in its sidebar. `pi-herdr` pushes semantic state from pi's lifecycle events so herdr's sidebar reflects what pi is actually doing — not what herdr guesses from screen scraping.

## State Mapping

| pi state | herdr `state` | herdr `custom_status` |
|---|---|---|
| `idle` | `idle` | (empty) |
| `working` (e.g. "bash") | `working` | `"bash"` / `"2 tools"` |
| `waiting-on-subagent` | `blocked` | `"waiting on N subagents"` |
| `needs-attention` (finished) | `idle` → shown as **done** | (empty) |

`state` is semantic — it drives herdr's waits, notifications, and workspace rollups. `custom_status` is visual, capped at 32 characters.

> **On "done":** herdr's `pane.report_agent` only accepts `idle`, `working`, `blocked`, `unknown` — it **rejects** `done`. `done` is not a reportable state; it is herdr's *presentation* of a pane that transitioned working→idle while unfocused (blue = "finished, unseen"), which reverts to `idle` (green = "seen") once you focus the pane. So on completion pi-herdr reports `idle` and lets herdr surface the done/seen distinction.

## Install

Add to your pi `settings.json`:

```json
{
  "extensions": [
    "/path/to/pi-herdr"
  ]
}
```

pi-herdr activates only when `HERDR_SOCKET_PATH` and `HERDR_PANE_ID` are present in the environment. Both are injected automatically by herdr into managed pane processes. If either is missing (e.g. running pi in a plain terminal, tmux, or cmux), pi-herdr is a complete no-op — no errors, no warnings, no side effects.

## How It Works

On each pi lifecycle event, pi-herdr sends a `pane.report_agent` JSON-RPC call over herdr's Unix socket:

```json
{
  "id": "req-1",
  "method": "pane.report_agent",
  "params": {
    "pane_id": "w1:p1",
    "source": "pi-herdr",
    "agent": "pi",
    "state": "working",
    "custom_status": "bash"
  }
}
```

Connection is per-call (no persistent socket). Errors are logged to stderr and swallowed — state reporting is best-effort and never blocks the agent.

## SG1 Status — `done` State Clearing (Fallback NOT Active)

On completion pi-herdr reports `state: idle`. herdr presents an unfocused pane that transitioned working→idle as **done** (blue, "finished, unseen") and reverts it to `idle` (green, "seen") when you return attention to the pane — herdr transitions the *presentation* `done → idle` on pane focus.

**The 10-second attention timer and `onTerminalInput` keystroke-clear are NOT implemented.** Herdr's native focus detection is the mechanism (per SPIKE.md SG1 finding: D7 stands). Note: `done` is a herdr-derived presentation, not a state pi-herdr reports — `pane.report_agent` rejects `done` (accepts only idle/working/blocked/unknown), so reporting `idle` is what triggers the done-then-seen behaviour.

**Caveat:** Focus detection is at the herdr-client level — returning to the herdr TUI — not OS window focus. If you are looking at a done pane inside herdr but the herdr terminal window is itself unfocused, the state may not clear until you bring herdr to the foreground. This is an accepted loss (D13 posture).

## Accepted Losses (D13)

These features were considered and explicitly dropped:

| Feature | Decision | Rationale |
|---|---|---|
| Progress bar / numeric progress | Not implemented | Decorative; the pane is the log. Adding a progress bar in herdr's sidebar would require a separate RPC that herdr doesn't expose and would carry false precision. |
| Sidebar log feed | Not implemented | The pane itself is the log feed. Duplicating it in the herdr sidebar (like pi-cmux does with cmux's sidebar) would be redundant and herdr has no `log` equivalent in its socket API. |
| `notify` RPC on `done` | Not implemented | Herdr already emits its own notifications when a pane transitions to `done`. A separate pi-level `notify` call would double-notify and was rejected as a leaky abstraction (grill D13). |
| `herdr integration install pi` | Not used | pi-herdr is the authoritative integration. Running `herdr integration install pi` would install a second, redundant pi integration that conflicts with pi-herdr's own state reports. |

## Test Plan

These smoke checks are re-runnable after any change.

### 1. No-op outside herdr

```bash
# Launch pi in a plain terminal (no herdr)
pi

# Verify: no [pi-herdr] errors in stderr, extension loads silently
```

### 2. No-op with only one env var

```bash
HERDR_SOCKET_PATH=/tmp/fake.sock pi   # missing HERDR_PANE_ID → no-op
HERDR_PANE_ID=w1:p1 pi               # missing HERDR_SOCKET_PATH → no-op
```

### 3. State transitions in herdr

Start herdr, open a pi pane inside it, then verify the sidebar shows:

1. **idle** (green) immediately after pi starts
2. **working** (yellow) when pi begins a tool call — custom_status shows the tool name
3. **working: "2 tools"** when two tools are running concurrently
4. **blocked** (red) when pi spawns a subagent — custom_status shows "waiting on N subagents"
5. **done** (blue) when pi finishes and waits for input
6. **idle** (green) after you look at the pane (herdr clears done → idle on focus)

```bash
# From another terminal, verify the socket call is accepted:
echo '{"id":"t1","method":"pane.report_agent","params":{"pane_id":"<YOUR_PANE_ID>","source":"pi-herdr","agent":"pi","state":"working","custom_status":"bash"}}' \
  | nc -U "$HERDR_SOCKET_PATH"
```

### 4. Auto-exit subagents skip reporting

```bash
PI_SUBAGENT_AUTO_EXIT=1 HERDR_SOCKET_PATH=/tmp/fake.sock HERDR_PANE_ID=w1:p1 pi
# Verify: pi-herdr sends nothing (extension returns early)
```

### 5. Connection failure is graceful

```bash
HERDR_SOCKET_PATH=/tmp/nonexistent.sock HERDR_PANE_ID=w1:p1 pi
# Verify: one ENOENT error logged to stderr, then silent
```

## Coexistence with pi-cmux

pi-herdr and pi-cmux use disjoint env vars (`HERDR_SOCKET_PATH` vs `CMUX_SOCKET_PATH`). A herdr pane sets `HERDR_SOCKET_PATH`; pi-herdr activates. A cmux workspace sets `CMUX_SOCKET_PATH`; pi-cmux activates. Neither fires in the other's environment.

## License

MIT
