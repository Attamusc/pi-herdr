import type { ExtensionAPI } from "@mariozechner/pi-coding-agent"
import { HerdrClient } from "./herdr/client.js"
import { HerdrStateCoordinator } from "./coordinator.js"

function logHandlerError(handler: string, err: unknown): void {
  const message = err instanceof Error ? err.message : String(err)
  console.error(`[pi-herdr] ${handler} failed: ${message}`)
}

export default function (pi: ExtensionAPI) {
  const socketPath = process.env.HERDR_SOCKET_PATH
  const paneId = process.env.HERDR_PANE_ID

  // No-op when not running inside a herdr-managed pane
  if (!socketPath || !paneId) return

  // Auto-exit subagents are transient — skip state reporting for them
  if (process.env.PI_SUBAGENT_AUTO_EXIT === "1") return

  const herdr = new HerdrClient(socketPath, paneId)
  let coordinator: HerdrStateCoordinator | null = null

  pi.on("session_start", async (_event, ctx) => {
    if (!ctx.hasUI) return

    coordinator = new HerdrStateCoordinator(herdr)
    coordinator.initialize().catch(() => {
      coordinator = null
    })
  })

  pi.on("agent_start", async () => {
    if (!coordinator) return
    void coordinator.handleAgentStart().catch((err) => logHandlerError("agent_start", err))
  })

  pi.on("tool_execution_start", async (event) => {
    if (!coordinator) return
    void coordinator.handleToolStarted(event.toolName).catch((err) =>
      logHandlerError("tool_execution_start", err),
    )
  })

  pi.on("tool_execution_end", async (event) => {
    if (!coordinator) return
    void coordinator.handleToolCompleted(event.toolName).catch((err) =>
      logHandlerError("tool_execution_end", err),
    )
  })

  pi.on("agent_end", async (_event, ctx) => {
    if (!coordinator) return
    void coordinator
      .handleAgentEnd(ctx.hasPendingMessages())
      .catch((err) => logHandlerError("agent_end", err))
  })

  pi.on("message_start", async (event) => {
    if (!coordinator) return
    const msg = event.message
    if (
      "customType" in msg &&
      (msg.customType === "subagent_result" || msg.customType === "subagent_ping")
    ) {
      coordinator.handleSubagentCompleted()
    }
  })

  pi.on("session_shutdown", async () => {
    if (!coordinator) return
    void coordinator.dispose().catch((err) => logHandlerError("session_shutdown", err))
    coordinator = null
  })
}
