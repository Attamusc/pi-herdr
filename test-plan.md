# pi-herdr smoke checks

Re-runnable test plan for verifying pi-herdr behaviour after changes.

## 1. No-op outside herdr (plain terminal)

```bash
# In a plain shell (no herdr):
pi
# Expected: starts normally, no [pi-herdr] output in stderr
```

## 2. No-op with partial env

```bash
HERDR_SOCKET_PATH=/tmp/fake.sock pi       # HERDR_PANE_ID missing → no-op
HERDR_PANE_ID=w1:p1 pi                   # HERDR_SOCKET_PATH missing → no-op
```

Expected: pi starts without errors. `[pi-herdr]` never appears in output.

## 3. State transitions inside herdr

Run pi inside a herdr pane. Observe the sidebar:

| Action | Expected herdr state | Expected custom_status |
|--------|---------------------|----------------------|
| pi session starts | idle 🟢 | — |
| pi starts a tool call | working 🟡 | tool name (e.g. `bash`) |
| pi runs 2+ tools concurrently | working 🟡 | `2 tools` |
| pi spawns a subagent | blocked 🔴 | `waiting on subagent` |
| pi agent_end (no subagent) | done 🔵 | — |
| user returns to pane (herdr focus) | idle 🟢 | — (herdr clears done automatically) |

## 4. Raw socket call (verify JSON-RPC format)

While herdr is running, test that herdr accepts the payload directly:

```bash
echo '{"id":"smoke1","method":"pane.report_agent","params":{"pane_id":"'"$HERDR_PANE_ID"'","source":"pi-herdr","agent":"pi","state":"working","custom_status":"bash"}}' \
  | nc -U "$HERDR_SOCKET_PATH"
# Expected: {"id":"smoke1","result":{"type":"agent_reported",...}}
```

Then reset to idle:

```bash
echo '{"id":"smoke2","method":"pane.report_agent","params":{"pane_id":"'"$HERDR_PANE_ID"'","source":"pi-herdr","agent":"pi","state":"idle"}}' \
  | nc -U "$HERDR_SOCKET_PATH"
```

## 5. Auto-exit subagent skip

```bash
PI_SUBAGENT_AUTO_EXIT=1 HERDR_SOCKET_PATH=/tmp/fake.sock HERDR_PANE_ID=w1:p1 pi
# Expected: extension returns early, no socket calls made
```

## 6. Connection failure is graceful

```bash
HERDR_SOCKET_PATH=/tmp/no-such-socket.sock HERDR_PANE_ID=w1:p1 pi
# Trigger a tool call, then end the agent loop
# Expected: one `[pi-herdr] pane.report_agent failed: ENOENT ...` in stderr
#           subsequent calls are silent (reportedConnectionFailure guard)
```

## 7. Coexistence check (both extensions installed)

With pi-cmux installed in the same settings.json:
- Open a herdr pane running pi → only pi-herdr activates (HERDR_SOCKET_PATH set, CMUX_SOCKET_PATH absent)
- Open a cmux workspace running pi → only pi-cmux activates (CMUX_SOCKET_PATH set, HERDR_SOCKET_PATH absent)
- Open pi in a plain terminal → both no-op
