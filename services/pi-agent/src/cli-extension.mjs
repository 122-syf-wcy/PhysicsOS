import { createAssistantMessageEventStream } from "@earendil-works/pi-ai/utils/event-stream"

// Only the trusted parent can send on this IPC channel; no tickets or credentials enter the CLI.
export default async function physicsos(pi) {
  let next = 0
  const pending = new Map()
  let configured = false
  process.on("message", ({ type, id, value, failed, tools }) => {
    if (type === "configure" && !configured) {
      configured = true
      for (const tool of tools) {
        pi.registerTool({ ...tool, executionMode: "sequential",
          execute: (toolCallId, args) => call("tool", { toolCallId, name: tool.name, args }) })
      }
      pi.setActiveTools(tools.map(tool => tool.name))
      process.send({ type: "configured" })
      return
    }
    const request = pending.get(id)
    if (!request) return
    pending.delete(id)
    if (failed) request.reject(new Error("PhysicsOS callback failed"))
    else request.resolve(value)
  })
  process.once("disconnect", () => process.exit(1))

  function call(type, data) {
    const id = ++next
    const { promise, resolve, reject } = Promise.withResolvers()
    pending.set(id, { resolve, reject })
    process.send({ type, id, ...data }, error => {
      if (error && pending.delete(id)) reject(error)
    })
    return promise
  }

  pi.registerProvider("physicsos", {
    baseUrl: "http://127.0.0.1",
    apiKey: "physicsos-local-bridge",
    api: "physicsos-python",
    models: [{ id: "turn", name: "PhysicsOS", input: ["text"], reasoning: false,
      contextWindow: 4000000, maxTokens: 16384, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }],
    streamSimple(cliModel, context, options) {
      const events = createAssistantMessageEventStream()
      const messages = context.messages.filter(m => m.role === "assistant" || m.role === "toolResult").map(m =>
        m.role === "assistant" ? { role: m.role, stopReason: m.stopReason }
          : { role: m.role, toolCallId: m.toolCallId, toolName: m.toolName, isError: m.isError })
      void call("model", { messages }).then(event => {
        events.push(event)
        events.end()
      }).catch(() => {
        const reason = options?.signal?.aborted ? "aborted" : "error"
        events.push({ type: "error", reason, error: { role: "assistant", content: [], api: cliModel.api,
          model: cliModel.id, provider: cliModel.provider, timestamp: Date.now(), stopReason: reason,
          errorMessage: "PhysicsOS callback failed", usage: { input: 0, output: 0, cacheRead: 0,
            cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } } })
        events.end()
      })
      return events
    },
  })

}
