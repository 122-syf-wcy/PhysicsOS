import { isDeepStrictEqual } from 'node:util'
import { Fault, hasFields, isId } from './protocol.mjs'

// The host owns durable receipts and replay. This tracks which host-confirmed
// actions the current Pi execution can use to make its next decision.
export function createActionRuntime({ signal, limits, capabilities, progress, checkActive }) {
  const seen = { model: new Set(), tool: new Set() }
  let batch = [], kind, next = 0, running = false, stopped = false

  function assertActive(actionSignal = signal) {
    signal.throwIfAborted()
    actionSignal.throwIfAborted()
    checkActive?.()
  }

  function offer(type, calls, after = []) {
    assertActive()
    const used = Object.hasOwn(seen, type) ? seen[type] : undefined
    if (stopped || running || !used || next !== batch.length || !Array.isArray(calls) || !calls.length
      || !isDeepStrictEqual(after, batch.map(({ call }) => call.id))) throw new Fault('PI_TOOL_CALL_REJECTED')
    if (used.size + calls.length > limits[type]) {
      throw new Fault(type === 'model' ? 'MODEL_LIMIT_EXCEEDED' : 'PI_TOOL_LIMIT_EXCEEDED')
    }
    const ids = new Set()
    const prior = results()
    const entries = calls.map(call => {
      if (!hasFields(call, 'id', 'name', 'arguments') || !isId(call.id) || used.has(call.id) || ids.has(call.id)) {
        throw new Fault('PI_TOOL_CALL_REJECTED')
      }
      const capability = capabilities[type].get(call.name)
      if (!capability || !capability.validate(call, prior)) throw new Fault('PI_TOOL_CALL_REJECTED')
      ids.add(call.id)
      return { call: structuredClone(call), capability, result: undefined }
    })
    // Never make the first member available until the whole batch is validated.
    for (const id of ids) used.add(id)
    batch = entries
    kind = type
    next = 0
  }

  async function execute(type, call, actionSignal = signal) {
    assertActive(actionSignal)
    const entry = batch[next]
    if (stopped || running || kind !== type || !entry || !isDeepStrictEqual(entry.call, call)) {
      throw new Fault('PI_TOOL_CALL_REJECTED')
    }
    running = true
    try {
      progress(type)
      assertActive(actionSignal)
      const value = await entry.capability.invoke(entry.call, actionSignal)
      assertActive(actionSignal)
      entry.result = entry.capability.accept ? entry.capability.accept(value, entry.call) : value
      next++
      return entry.result
    } catch (error) {
      stopped = true
      throw error
    } finally {
      running = false
    }
  }

  function results() {
    return batch.map(({ call, result }) => ({ id: call.id, name: call.name, result }))
  }

  function completed(type) {
    assertActive()
    if (stopped || kind !== type || next !== batch.length) throw new Fault('PI_TOOL_CALL_REJECTED')
    return results()
  }

  return { offer, execute, completed }
}
