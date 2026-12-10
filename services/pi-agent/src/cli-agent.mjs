import { fork } from "node:child_process"
import { EventEmitter } from "node:events"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { tmpdir } from "node:os"
import { fileURLToPath } from "node:url"
import { setTimeout as delay } from "node:timers/promises"
import { Fault } from "./protocol.mjs"

const extension = fileURLToPath(new URL("./cli-extension.mjs", import.meta.url))
const MAX_RPC_LINE = 4 * 1024 * 1024
const failed = () => new Fault("PI_CLI_FAILED")

async function boot(signal) {
  signal.throwIfAborted()
  const cli = join(dirname(fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent"))), "bundle/cli.js")
  const dir = await mkdtemp(join(tmpdir(), "physicsos-pi-"))
  let child
  try {
    await writeFile(join(dir, "settings.json"), JSON.stringify({ retry: { enabled: false },
      compaction: { enabled: false } }), { mode: 0o600 })
    signal.throwIfAborted()
    child = fork(cli, ["--mode", "rpc", "--no-session", "--agent-dir", dir, "--offline", "--no-approve",
      "--no-extensions", "--no-mcp", "--no-skills", "--no-prompt-templates", "--no-themes", "--no-context-files",
      "--no-builtin-tools", "--extension", extension, "--provider", "physicsos", "--model", "turn"], {
      cwd: dir, env: { HOME: dir, PATH: "/usr/bin:/bin", TMPDIR: dir }, execArgv: [],
      stdio: ["pipe", "pipe", "ignore", "ipc"],
    })
  } catch (error) {
    await rm(dir, { recursive: true, force: true })
    throw error
  }
  const events = new EventEmitter()
  let disposed, dead = false, buffer = ""
  const exited = new Promise(resolve => child.once("close", resolve))
  function stop() {
    if (!disposed) disposed = (async () => {
      child.stdin.end()
      await Promise.race([exited, delay(300, undefined, { ref: false })])
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL")
      await exited
      await rm(dir, { recursive: true, force: true })
    })()
    return disposed
  }
  function fail() {
    if (dead) return
    dead = true
    events.emit("failed", failed())
    void stop().catch(() => {})
  }
  child.once("close", fail)
  child.once("error", fail)
  child.stdin.on("error", fail)
  child.on("message", message => events.emit("ipc", message))
  child.stdout.setEncoding("utf8").on("data", chunk => {
    buffer += chunk
    let end
    while ((end = buffer.indexOf("\n")) >= 0) {
      if (end > MAX_RPC_LINE) return fail()
      let event
      try { event = JSON.parse(buffer.slice(0, end)) } catch { return fail() }
      buffer = buffer.slice(end + 1)
      events.emit("rpc", event)
    }
    if (buffer.length > MAX_RPC_LINE) fail()
  })
  const rpc = value => child.stdin.write(JSON.stringify(value) + "\n")
  const send = value => child.connected ? child.send(value, error => { if (error) fail() }) : fail()
  const startup = AbortSignal.any([signal, AbortSignal.timeout(25000)])
  const ready = Promise.withResolvers()
  const abort = () => ready.reject(signal.aborted ? signal.reason : new Fault("PI_CLI_STARTUP_TIMEOUT"))
  const check = event => {
    if (event.type !== "response" || event.id !== "ready") return
    if (event.success && event.data?.model?.provider === "physicsos") ready.resolve()
    else ready.reject(failed())
  }
  try {
    events.once("failed", ready.reject)
    events.on("rpc", check)
    startup.addEventListener("abort", abort, { once: true })
    if (startup.aborted) abort()
    else rpc({ id: "ready", type: "get_state" })
    await ready.promise
    return { events, send, rpc, stop, get dead() { return dead }, pid: child.pid }
  } catch (error) {
    await stop()
    throw error
  } finally {
    startup.removeEventListener("abort", abort)
    events.off("failed", ready.reject)
    events.off("rpc", check)
  }
}

// The pool only contains processes that have never received a prompt or tool configuration.
export function createCliPool(warmSize = 0) {
  const ready = new Set()
  const starting = new Set()
  const shutdown = new AbortController()
  let retry
  function fill() {
    if (shutdown.signal.aborted || retry) return
    while (ready.size + starting.size < warmSize) {
      const slot = boot(shutdown.signal)
      starting.add(slot)
      slot.then(async worker => {
        if (shutdown.signal.aborted) return worker.stop()
        if (worker.dead) {
          await worker.stop()
          return fill()
        }
        ready.add(worker)
        worker.events.once("failed", () => {
          if (ready.delete(worker)) void worker.stop().then(fill).catch(() => {})
        })
      }, () => {
        if (!shutdown.signal.aborted && !retry) {
          retry = setTimeout(() => { retry = undefined; fill() }, 1000)
          retry.unref()
        }
      }).finally(() => { starting.delete(slot); fill() }).catch(() => {})
    }
  }
  fill()
  return {
    async waitReady() {
      if (ready.size || !warmSize) return
      await Promise.any(starting)
    },
    async acquire(signal) {
      signal.throwIfAborted()
      if (shutdown.signal.aborted) throw failed()
      const [worker] = ready
      if (worker) {
        ready.delete(worker)
        fill()
        return worker
      }
      return boot(AbortSignal.any([signal, shutdown.signal]))
    },
    async close() {
      shutdown.abort(failed())
      clearTimeout(retry)
      const workers = [...ready]
      ready.clear()
      await Promise.allSettled([...starting, ...workers.map(worker => worker.stop())])
    },
  }
}

export function createCliAgent(spec, signal, pool) {
  return {
    state: { messages: [] },
    abort() {}, // The turn signal owns cancellation for both the child and Python callbacks.
    async prompt() {
      const worker = await pool.acquire(signal)
      const { events, send, rpc, stop } = worker
      const lifetime = new AbortController()
      const cancelled = AbortSignal.any([signal, lifetime.signal])
      const { promise, resolve, reject } = Promise.withResolvers()
      const abort = () => reject(cancelled.reason)
      cancelled.addEventListener("abort", abort, { once: true })
      events.once("failed", reject)
      const { model, tools } = spec.initialState
      let configured = false, callback = false, lastMessage, prompted = false
      events.on("ipc", async message => {
        if (cancelled.aborted) return
        if (message.type === "configured" && !configured) {
          configured = true
          rpc({ id: "turn", type: "prompt", message: "physicsos-teaching-turn" })
          return
        }
        if (!configured || callback || !Number.isSafeInteger(message.id)) return reject(failed())
        callback = true
        try {
          let value
          if (message.type === "model") {
            await spec.prepareRequest?.(cancelled)
            cancelled.throwIfAborted()
            for await (const event of spec.streamFn(model, { messages: message.messages }, { signal: cancelled })) {
              if (event.type === "done" || event.type === "error") value = event
            }
            if (!value) throw failed()
          } else if (message.type === "tool") {
            const tool = tools.find(tool => tool.name === message.name)
            if (!tool) throw new Fault("PI_TOOL_CALL_REJECTED")
            value = await tool.execute(message.toolCallId, message.args, cancelled)
          } else throw failed()
          if (!cancelled.aborted) send({ id: message.id, value })
        } catch {
          if (!cancelled.aborted) send({ id: message.id, failed: true })
        } finally {
          callback = false
        }
      })
      events.on("rpc", event => {
        if (event.type === "response" && event.id === "turn") {
          if (!event.success || event.data?.disposition !== "started") reject(failed())
          else prompted = true
        }
        if (event.type === "message_end") lastMessage = event.message
        if (event.type === "agent_settled") {
          if (event.aborted || !prompted) reject(failed())
          else resolve(lastMessage)
        }
      })
      try {
        if (cancelled.aborted) abort()
        else send({ type: "configure", tools: tools.map(({ execute, ...tool }) => tool) })
        this.state.messages = [await promise]
      } finally {
        cancelled.removeEventListener("abort", abort)
        lifetime.abort()
        await stop()
      }
    },
  }
}
