// The product's own experiment runtimes (js/runtime.js is compiled from the product source by tools/compile-runtime.mjs),
// run inside the film page. Every frame is asked for from scratch: "this experiment, these parameter values, this instant".
import * as RT from './runtime.js'

export const templates = RT.templates
export const strings = RT.strings

const live = new Map()   // one runtime per shot key

/** The product snapshot of experiment `id` with the given parameters, choices, switches and clock time. */
export function snapshot(key, id, { params = {}, choices = {}, observables = {}, time = 0 } = {}) {
  let e = live.get(key)
  if (!e) { e = { rt: RT.createExperiment(id), params: {}, choices: {}, observables: {} }; live.set(key, e) }
  let reset = false
  for (const [k, v] of Object.entries(choices)) if (e.choices[k] !== v) { e.rt.setChoice(k, v); e.choices[k] = v; reset = true }
  if (reset) e.params = {}   // a preset may rewrite quantities: state them again
  for (const [k, v] of Object.entries(params)) if (e.params[k] !== v) { e.rt.editParameter(k, v); e.params[k] = v }
  for (const [k, v] of Object.entries(observables)) if (e.observables[k] !== v) { e.rt.setObservable(k, v); e.observables[k] = v }
  if ((e.rt.getPlaybackKind?.() ?? 'time') === 'time') e.rt.seek(time)
  const s = e.rt.getSnapshot()
  return { ...s, experimentId: id, revision: s.sceneRevision }
}

/** Forget a shot's runtime (the next request builds it afresh). */
export function drop(key) { const e = live.get(key); if (e) { e.rt.dispose?.(); live.delete(key) } }
