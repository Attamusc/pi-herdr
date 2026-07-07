import { connect } from "node:net"

interface SocketRequestOptions {
  socketPath: string
  payload: string
  timeoutMs: number
}

interface SocketResult {
  response: string
  error?: undefined
}

interface SocketError {
  response?: undefined
  error: { code: string; message: string }
}

type SocketOutcome = SocketResult | SocketError

/**
 * Send a single request over a Unix socket and return the first response line.
 *
 * Opens a new connection per call (connect-per-call). This is simpler than
 * persistent connections and fast enough for infrequent state reports (~1-2ms).
 * Never rejects — all errors are returned as SocketError.
 */
function socketRequest(options: SocketRequestOptions): Promise<SocketOutcome> {
  return new Promise((resolve) => {
    let data = ""
    let settled = false

    const settle = (outcome: SocketOutcome) => {
      if (settled) return
      settled = true
      resolve(outcome)
    }

    let socket: ReturnType<typeof connect>
    try {
      socket = connect({ path: options.socketPath })
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err))
      const code =
        typeof err === "object" && err !== null && "code" in err
          ? String((err as { code: unknown }).code)
          : "UNKNOWN"
      settle({ error: { code, message: error.message } })
      return
    }

    socket.setTimeout(options.timeoutMs)

    socket.on("connect", () => {
      socket.write(options.payload)
      socket.end()
    })

    socket.on("data", (chunk) => {
      data += chunk.toString()
    })

    socket.on("end", () => {
      settle({ response: data })
    })

    socket.on("close", () => {
      settle({ response: data })
    })

    socket.on("timeout", () => {
      socket.destroy()
      settle({
        error: {
          code: "ETIMEDOUT",
          message: `Socket request timed out after ${options.timeoutMs}ms`,
        },
      })
    })

    socket.on("error", (err) => {
      const code =
        typeof err === "object" && err !== null && "code" in err
          ? String((err as { code: unknown }).code)
          : "UNKNOWN"
      socket.destroy()
      settle({ error: { code, message: err.message } })
    })
  })
}

export type HerdrAgentState = "idle" | "working" | "blocked" | "done"

export interface ReportAgentOptions {
  state: HerdrAgentState
  customStatus?: string
}

const DEFAULT_TIMEOUT_MS = 5000

export class HerdrClient {
  private requestCounter = 0
  private reportedConnectionFailure = false

  constructor(
    private readonly socketPath: string,
    private readonly paneId: string,
    private readonly timeoutMs = DEFAULT_TIMEOUT_MS,
  ) {}

  /**
   * Report agent state to herdr via pane.report_agent JSON-RPC.
   * Errors are logged to stderr and swallowed — state reporting is best-effort.
   */
  async reportAgent(opts: ReportAgentOptions): Promise<void> {
    const id = `req-${++this.requestCounter}`
    const params: Record<string, unknown> = {
      pane_id: this.paneId,
      source: "pi-herdr",
      agent: "pi",
      state: opts.state,
    }
    if (opts.customStatus) {
      params.custom_status = opts.customStatus
    }

    const payload = JSON.stringify({ id, method: "pane.report_agent", params }) + "\n"

    const outcome = await socketRequest({
      socketPath: this.socketPath,
      payload,
      timeoutMs: this.timeoutMs,
    })

    if (outcome.error) {
      this.handleError(outcome.error, "pane.report_agent")
    }
  }

  private handleError(error: { code: string; message: string }, label: string): void {
    if (error.code === "ECONNREFUSED" || error.code === "ENOENT") {
      if (this.reportedConnectionFailure) return
      this.reportedConnectionFailure = true
    }
    console.error(`[pi-herdr] ${label} failed: ${error.code} ${error.message}`)
  }
}
