import type { HerdrClient } from "./herdr/client.js"

/** Tool names that indicate a subagent was spawned. */
export const SUBAGENT_TOOLS = new Set(["subagent", "subagent_resume"])

/**
 * Stale cutoff: subagents pending longer than this are assumed crashed/lost.
 * After expiry they no longer block the `done` transition.
 */
const SUBAGENT_STALE_MS = 10 * 60 * 1000

interface ActiveTool {
  tool: string
  startedAt: number
}

export class HerdrStateCoordinator {
  private isWorking = false
  private readonly activeTools = new Map<string, ActiveTool>()
  private toolCallCount = 0
  private subagentSpawnedThisLoop = false

  /** In-flight subagents: spawnId → timestamp */
  private readonly pendingSubagents = new Map<number, number>()
  private subagentSpawnSeq = 0

  constructor(private readonly herdr: HerdrClient) {}

  /** Called on session_start. Reports initial idle state. */
  async initialize(): Promise<void> {
    await this.herdr.reportAgent({ state: "idle" })
  }

  /** Called on agent_start. Transitions to working. */
  async handleAgentStart(): Promise<void> {
    this.isWorking = true
    this.activeTools.clear()
    this.toolCallCount = 0
    this.subagentSpawnedThisLoop = false
    await this.herdr.reportAgent({ state: "working" })
  }

  /** Called on tool_execution_start. Updates working state with tool label. */
  async handleToolStarted(toolName: string): Promise<void> {
    if (!this.isWorking) return

    const callID = `${toolName}-${++this.toolCallCount}`
    this.activeTools.set(callID, { tool: toolName, startedAt: Date.now() })

    if (SUBAGENT_TOOLS.has(toolName)) {
      this.subagentSpawnedThisLoop = true
      this.pendingSubagents.set(++this.subagentSpawnSeq, Date.now())
    }

    const customStatus = this.describeToolActivity()
    await this.herdr.reportAgent({ state: "working", customStatus })
  }

  /** Called on tool_execution_end. Updates working state. */
  async handleToolCompleted(toolName: string): Promise<void> {
    if (!this.isWorking) return

    for (const [callID, active] of this.activeTools) {
      if (active.tool === toolName) {
        this.activeTools.delete(callID)
        break
      }
    }

    const customStatus = this.describeToolActivity()
    await this.herdr.reportAgent({ state: "working", customStatus })
  }

  /** Called on agent_end. Transitions to blocked (subagent wait) or finished. */
  async handleAgentEnd(hasPendingMessages: boolean): Promise<void> {
    if (!this.isWorking) return

    const spawnedSubagent = this.subagentSpawnedThisLoop
    this.isWorking = false
    this.activeTools.clear()

    // Agent will resume immediately — stay working
    if (hasPendingMessages) {
      await this.herdr.reportAgent({ state: "working" })
      return
    }

    // Subagent just spawned this loop — wait for it
    if (spawnedSubagent) {
      await this.herdr.reportAgent({
        state: "blocked",
        customStatus: "waiting on subagent",
      })
      return
    }

    // Check for still-running subagents (from a previous loop)
    this.expireStaleSubagents()
    if (this.pendingSubagents.size > 0) {
      const n = this.pendingSubagents.size
      await this.herdr.reportAgent({
        state: "blocked",
        customStatus: `waiting on ${n} subagent${n > 1 ? "s" : ""}`,
      })
      return
    }

    // Agent truly finished — needs human input.
    //
    // herdr has no reportable `done` state: `pane.report_agent` only accepts
    // idle|working|blocked|unknown and rejects "done" outright. `done` is a
    // *derived presentation* — herdr shows a pane that went working→idle while
    // unfocused as "done" (blue, unseen), then "idle" (green) once you focus it
    // (SG1). So we report `idle`; herdr surfaces the done/seen distinction.
    await this.herdr.reportAgent({ state: "idle" })
  }

  /**
   * Called when a subagent result or ping message is received.
   * Decrements the pending subagent count.
   */
  handleSubagentCompleted(): void {
    const oldest = this.pendingSubagents.keys().next()
    if (!oldest.done) {
      this.pendingSubagents.delete(oldest.value)
    }
  }

  /** Called on session_shutdown. Reports idle and resets state. */
  async dispose(): Promise<void> {
    this.isWorking = false
    this.activeTools.clear()
    this.pendingSubagents.clear()
    await this.herdr.reportAgent({ state: "idle" })
  }

  /**
   * Pick the most relevant active tool to display as custom_status.
   * Returns e.g. "bash" for a single tool, "2 tools" for multiple,
   * or undefined if no tools are active.
   */
  private describeToolActivity(): string | undefined {
    if (this.activeTools.size === 0) return undefined
    if (this.activeTools.size === 1) {
      const [active] = this.activeTools.values()
      return active.tool
    }
    return `${this.activeTools.size} tools`
  }

  private expireStaleSubagents(): void {
    const cutoff = Date.now() - SUBAGENT_STALE_MS
    for (const [id, ts] of this.pendingSubagents) {
      if (ts < cutoff) {
        this.pendingSubagents.delete(id)
      }
    }
  }
}
