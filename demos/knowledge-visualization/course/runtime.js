/* === Full C-style lesson controller; no network or student identity storage === */
const config = JSON.parse(document.getElementById('course-config').textContent)
const byId = id => document.getElementById(id)
const stage = byId('deckStage')
const viewport = document.querySelector('.deck-viewport')
const pages = [...document.querySelectorAll('.slide')]
const dialogs = [...document.querySelectorAll('dialog')]
const motion = matchMedia('(prefers-reduced-motion: reduce)')
const state = {
  page: 0,
  motion: !matchMedia('(prefers-reduced-motion: reduce)').matches,
  models: structuredClone(config.defaults),
  answers: {},
  observations: [{ length: '较长', speed: '', pitch: '' }, { length: '适中', speed: '', pitch: '' }, { length: '较短', speed: '', pitch: '' }],
  records: [],
  summary: 0,
}
const plots = new Map()
let audioContext = null
let voice = null
let audioTicket = 0
let audioPending = false
let audioButton = null
let scan = null
let scanFrame = null

for (const image of document.querySelectorAll('img[data-asset]')) image.src = config.assets[image.dataset.asset]
if (new URL(location.href).searchParams.get('capture') === '1') document.body.classList.add('capture')

/* Motion only enhances visible content. Cancelling always restores the authored layout. */
const motionAnimations = new Map()
const visitedPages = new Set()
let lastReadout = null
function motionEnabled() {
  return state.motion && !motion.matches && !document.hidden && !document.body.classList.contains('capture')
}
function cancelMotion(scope) {
  for (const [target, animation] of motionAnimations) {
    if (!scope || target === scope || scope.contains(target)) {
      motionAnimations.delete(target)
      animation.cancel()
    }
  }
}
function animateElement(target, keyframes, timing = {}) {
  if (!target || !motionEnabled() || !target.animate || target.closest('.slide:not(.active)')) return
  cancelMotion(target)
  const animation = target.animate(keyframes, { duration: 320, easing: 'cubic-bezier(.22,.68,0,1)', fill: 'backwards', ...timing })
  motionAnimations.set(target, animation)
  const cleanup = () => { if (motionAnimations.get(target) === animation) motionAnimations.delete(target) }
  animation.oncancel = cleanup
  animation.onfinish = () => { cleanup(); animation.cancel() }
}
function revealMotion(target) {
  animateElement(target, [{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'translateY(0)' }], { duration: 250 })
}
function enterPage(page) {
  if (visitedPages.has(page)) return
  visitedPages.add(page)
  if (!motionEnabled()) return
  const title = page.querySelector('.cover-heading,.chapter-copy,.slide-title')
  animateElement(title, [{ opacity: 0, transform: 'translateY(14px)' }, { opacity: 1, transform: 'translateY(0)' }], { duration: 400 })
  const regions = [...page.querySelectorAll('[data-region]')].filter(region =>
    region !== title && !title?.contains(region) && !region.parentElement.closest('[data-region]')
  )
  regions.slice(0, 5).forEach((region, index) => {
    animateElement(region, [{ opacity: 0, transform: 'translateY(10px)' }, { opacity: 1, transform: 'translateY(0)' }], { delay: 65 + index * 45, duration: 320 })
  })
  if (page.matches('.cover,.chapter')) {
    animateElement(page.querySelector('.mountain-scene'), [{ opacity: .75 }, { opacity: 1 }], { duration: 580 })
    animateElement(page.querySelector('.cover-mascot'), [{ opacity: 0 }, { opacity: 1 }], { delay: 120, duration: 400 })
  }
}

function sizeStage() {
  const width = viewport.clientWidth
  const height = viewport.clientHeight
  const factor = Math.min(width / 1920, height / 1080)
  stage.style.transform = `translate(${(width - 1920 * factor) / 2}px, ${(height - 1080 * factor) / 2}px) scale(${factor})`
  stage.dataset.scale = factor
}
window.addEventListener('resize', sizeStage)
window.visualViewport?.addEventListener('resize', sizeStage)

/* === A graph's model, curve, hover readout and data table are one source of truth === */
class LessonPlot {
  constructor(root) {
    this.root = root
    this.base = JSON.parse(root.dataset.spec)
    this.spec = structuredClone(this.base)
    this.time = 0
    this.refresh()
  }
  refresh() {
    this.spec = structuredClone(this.base)
    const model = this.root.dataset.model
    if (model === 'pitch' || model === 'amplitude') this.spec.series = [{ ...state.models[model], label: this.base.series[0].label }]
    if (model === 'timbre') this.spec.series = [
      { ...state.models.timbre, kind: 'pure', label: 'A · 纯音' },
      { ...state.models.timbre, kind: 'compound', label: 'B · 复合音' },
    ]
    this.g = plotGeometry(this.spec)
    this.root.dataset.currentFrequency = this.spec.series[0].frequency
    this.root.dataset.currentAmplitude = this.spec.series[0].amplitude
    if (!this.svg) {
      this.root.querySelector('.plot-canvas').innerHTML = graphSVG(this.spec)
      this.svg = this.root.querySelector('svg')
      this.hit = this.svg.querySelector('.plot-hit')
      this.scanWash = document.createElementNS('http://www.w3.org/2000/svg', 'rect')
      this.scanWash.setAttribute('class', 'scan-wash')
      this.scanWash.setAttribute('x', this.g.left)
      this.scanWash.setAttribute('y', this.g.top)
      this.scanWash.setAttribute('width', 0)
      this.scanWash.setAttribute('height', this.g.bottom - this.g.top)
      this.scanWash.setAttribute('aria-hidden', 'true')
      this.svg.insertBefore(this.scanWash, this.svg.querySelector('.wave'))
      this.hit.addEventListener('pointermove', event => {
        stopScan()
        const matrix = this.svg.getScreenCTM()
        if (!matrix) return
        const point = this.svg.createSVGPoint()
        point.x = event.clientX
        point.y = event.clientY
        const local = point.matrixTransform(matrix.inverse())
        this.setTime((local.x - this.g.left) / (this.g.right - this.g.left) * WINDOW_MS)
      })
      this.hit.addEventListener('keydown', event => {
        const increments = { ArrowLeft: -0.1, ArrowRight: 0.1, ArrowDown: -0.1, ArrowUp: 0.1 }
        if (!(event.key in increments) && event.key !== 'Home' && event.key !== 'End') return
        event.preventDefault()
        event.stopPropagation()
        stopScan()
        this.setTime(event.key === 'Home' ? 0 : event.key === 'End' ? WINDOW_MS : this.time + increments[event.key])
      })
    } else {
      this.spec.series.forEach((series, index) => this.svg.querySelector(`.wave-${index}`).setAttribute('d', curvePath(series, this.g)))
    }
    this.setTime(this.time)
  }
  setTime(value, smooth = false) {
    const bounded = Math.max(0, Math.min(WINDOW_MS, value))
    this.time = smooth ? bounded : Math.round(bounded * 10) / 10
    const x = plotCoordinates(this.time, 0, this.g).x
    const line = this.svg.querySelector('.cursor-line')
    line.setAttribute('x1', x)
    line.setAttribute('x2', x)
    const values = this.spec.series.map((model, index) => {
      const value = waveValue(this.time, model)
      const dot = this.svg.querySelector(`.dot-${index}`)
      dot.setAttribute('cx', x)
      dot.setAttribute('cy', plotCoordinates(this.time, value, this.g).y)
      return `${this.spec.series.length > 1 ? `${String.fromCharCode(65 + index)} ` : ''}${signedValue(value)}`
    })
    this.root.dataset.cursorTime = this.time.toFixed(4)
    this.scanWash.setAttribute('width', this.root.dataset.scanning === 'true' ? x - this.g.left : 0)
    const text = `${this.time.toFixed(smooth ? 2 : 1)} ms · ${this.spec.series.length === 1 ? '相对位移 ' : ''}${values.join(' / ')}`
    this.root.querySelector('.plot-tooltip').textContent = text
    this.hit.setAttribute('aria-valuenow', this.time.toFixed(2))
    this.hit.setAttribute('aria-valuetext', text)
  }
}
for (const root of document.querySelectorAll('[data-plot-id]')) plots.set(root.dataset.plotId, new LessonPlot(root))

function stopScan(completed = false) {
  if (scanFrame !== null) cancelAnimationFrame(scanFrame)
  scanFrame = null
  if (scan) {
    scan.button.setAttribute('aria-pressed', 'false')
    scan.button.textContent = completed ? '重播读图游标' : '慢放读图游标'
    scan.plot.root.dataset.scanning = 'false'
    scan.plot.setTime(completed ? WINDOW_MS : scan.plot.time)
  }
  scan = null
}
function scanTick(now) {
  if (!scan) return
  const position = scan.initial + (now - scan.started) / 5000 * WINDOW_MS
  if (position >= WINDOW_MS) { stopScan(true); return }
  scan.plot.setTime(position, true)
  scanFrame = requestAnimationFrame(scanTick)
}
function toggleScan(button) {
  if (scan?.button === button) return stopScan()
  stopScan()
  if (!motionEnabled()) return
  const plot = plots.get(button.closest('[data-plot-id]').dataset.plotId)
  if (plot.time >= WINDOW_MS) plot.setTime(0)
  scan = { plot, button, initial: plot.time, started: performance.now() }
  plot.root.dataset.scanning = 'true'
  button.setAttribute('aria-pressed', 'true')
  button.textContent = '暂停读图游标'
  scanFrame = requestAnimationFrame(scanTick)
}
function applyMotion() {
  const enabled = motionEnabled()
  if (!enabled) { stopScan(); cancelMotion() }
  document.body.dataset.motion = enabled ? 'on' : 'off'
  document.querySelectorAll('[data-action="scan"]').forEach(button => { button.disabled = !enabled })
  document.querySelectorAll('.plot-scan>span').forEach(span => { span.textContent = enabled ? '5秒扫描10毫秒，500倍慢放' : '动画已关闭，可用方向键逐点读图' })
  document.querySelectorAll('[data-action="motion-toggle"]').forEach(button => {
    button.disabled = motion.matches
    button.setAttribute('aria-pressed', String(enabled))
    button.textContent = motion.matches ? '减少动态' : enabled ? '动画开' : '动画关'
    button.title = motion.matches ? '遵循系统减少动态设置' : '切换课堂动画（M）'
  })
}
motion.addEventListener('change', applyMotion)

function updateParameter(id, value) {
  const normalized = normalizedExperiment(id, value)
  if (normalized === null) return
  stopAudio('参数已改变，请重新试听。')
  stopScan()
  if (id === 'pitch') state.models.pitch.frequency = normalized
  else state.models.amplitude.amplitude = normalized
  const controls = document.querySelector(`[data-experiment="${id}"]`)
  controls.querySelector('input').value = normalized
  controls.querySelector('output').textContent = id === 'pitch' ? String(normalized) : normalized.toFixed(1)
  controls.querySelector('.experiment-readout').textContent = id === 'pitch' ? `10 ms 内：${cyclesInWindow(normalized)} 个周期` : '频率固定：400 Hz'
  controls.querySelectorAll('[data-action="preset"]').forEach(button => button.setAttribute('aria-pressed', String(Number(button.dataset.value) === normalized)))
  for (const plot of plots.values()) if (plot.root.dataset.model === id) plot.refresh()
  if (lastReadout) cancelMotion(lastReadout)
  lastReadout = controls.querySelector('output')
  animateElement(lastReadout, [{ opacity: .55 }, { opacity: 1 }], { duration: 160 })
}

/* === Audio: same Fourier coefficients as the figure, explicit cancellation === */
function audioStatus(button, text) {
  const node = button?.closest('.slide')?.querySelector('.audio-status')
  if (node) node.textContent = text
}
function syncAudioButtons() {
  document.querySelectorAll('[data-action="play"]').forEach(button => {
    const active = button === audioButton && (audioPending || voice !== null)
    button.disabled = active
    button.setAttribute('aria-pressed', String(active))
  })
  document.querySelectorAll('[data-action="stop-audio"]').forEach(button => { button.disabled = !voice && !audioPending })
  document.querySelectorAll('.audio-status').forEach(status => {
    status.dataset.playing = String(Boolean(voice) && status.closest('.slide') === audioButton?.closest('.slide'))
  })
}
function stopAudio(message) {
  audioTicket += 1
  audioPending = false
  const current = voice
  voice = null
  if (current) {
    try { current.oscillator.stop() } catch { /* A scheduled stop may already have happened. */ }
    current.oscillator.disconnect()
    current.gain.disconnect()
  }
  if (message && audioButton) audioStatus(audioButton, message)
  audioButton = null
  syncAudioButtons()
}
async function playAudio(button) {
  stopAudio('已切换试听。')
  const ticket = audioTicket
  const page = state.page
  const id = button.dataset.model
  if (!Object.hasOwn(state.models, id)) return
  const model = { ...state.models[id] }
  if (id === 'timbre') model.kind = button.dataset.kind === 'pure' ? 'pure' : 'compound'
  audioButton = button
  audioPending = true
  syncAudioButtons()
  const AudioClass = window.AudioContext || window.webkitAudioContext
  if (!AudioClass) {
    stopAudio('当前浏览器不支持合成音，仍可观察图形。')
    return
  }
  try {
    audioContext ??= new AudioClass()
    if (audioContext.state !== 'running') await audioContext.resume()
    if (ticket !== audioTicket || state.page !== page || document.hidden || dialogs.some(dialog => dialog.open)) return
    const oscillator = audioContext.createOscillator()
    const gain = audioContext.createGain()
    oscillator.frequency.value = model.frequency
    if (model.kind === 'compound') {
      const imaginary = new Float32Array(harmonicCoefficients(model.kind))
      const real = new Float32Array(imaginary.length)
      oscillator.setPeriodicWave(audioContext.createPeriodicWave(real, imaginary, { disableNormalization: true }))
    } else oscillator.type = 'sine'
    const now = audioContext.currentTime
    const level = 0.035 * model.amplitude
    gain.gain.setValueAtTime(0, now)
    gain.gain.linearRampToValueAtTime(level, now + 0.04)
    gain.gain.setValueAtTime(level, now + 0.75)
    gain.gain.linearRampToValueAtTime(0, now + 0.84)
    oscillator.connect(gain)
    gain.connect(audioContext.destination)
    const current = { oscillator, gain }
    voice = current
    oscillator.onended = () => {
      oscillator.disconnect()
      gain.disconnect()
      if (voice !== current) return
      voice = null
      audioStatus(button, '试听结束。')
      audioButton = null
      syncAudioButtons()
    }
    oscillator.start(now)
    oscillator.stop(now + 0.86)
    audioStatus(button, `${model.frequency} Hz ${model.kind === 'pure' ? '合成纯音' : '复合合成音'}，不是乐器录音。`)
  } catch {
    if (ticket === audioTicket) stopAudio('声音未能启动，可继续观察波形。')
  } finally {
    if (ticket === audioTicket) { audioPending = false; syncAudioButtons() }
  }
}

/* === Records: real observations stay distinct from simulated parameters === */
function recordModel(button) {
  const id = button.dataset.model
  const model = state.models[id]
  if (!model) return
  const status = button.closest('.slide').querySelector('.record-status')
  const duplicate = state.records.some(record => record.modelId === id && record.frequency === model.frequency && record.amplitude === model.amplitude && record.kind === model.kind)
  if (duplicate) { status.textContent = '条件相同，已有本组模型记录。'; return }
  if (state.records.length >= 12) { status.textContent = '已记录12组，请先查看或导出。'; return }
  state.records.push({ modelId: id, ...model, timeWindowMs: WINDOW_MS, cycles: cyclesInWindow(model.frequency), dataKind: 'simulated' })
  status.textContent = `已记录 ${state.records.filter(record => record.modelId === id).length} 组模型参数。`
}
function cell(tag, text) {
  const element = document.createElement(tag)
  element.textContent = String(text)
  return element
}
function recordsView() {
  const observations = byId('observationRows')
  observations.replaceChildren()
  for (const row of state.observations) {
    const tr = document.createElement('tr')
    tr.append(cell('th', row.length), cell('td', row.speed || '未填写'), cell('td', row.pitch || '未填写'))
    observations.append(tr)
  }
  const body = byId('modelRows')
  body.replaceChildren()
  for (const row of state.records) {
    const tr = document.createElement('tr')
    tr.append(cell('td', row.modelId === 'pitch' ? '频率探究' : '振幅探究'), cell('td', row.frequency), cell('td', row.amplitude.toFixed(1)), cell('td', row.cycles))
    body.append(tr)
  }
  byId('noModels').hidden = state.records.length > 0
}
function exportRecords() {
  const data = { courseId: config.lesson.id, exportedAt: new Date().toISOString(), observations: state.observations, simulatedRecords: state.records, choices: state.answers }
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = '声音的特性-本次课堂记录.json'
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 2000)
}
function dataView(root) {
  const plot = plots.get(root.dataset.plotId)
  const header = byId('numericHead')
  header.replaceChildren(cell('th', '时间 / ms'))
  for (const series of plot.spec.series) header.append(cell('th', `${series.label} / 相对位移`))
  const body = byId('numericBody')
  body.replaceChildren()
  for (let index = 0; index <= 100; index += 1) {
    const time = index / 10
    const row = document.createElement('tr')
    row.append(cell('td', time.toFixed(1)))
    for (const series of plot.spec.series) row.append(cell('td', signedValue(waveValue(time, series))))
    body.append(row)
  }
  byId('numericCaption').textContent = `10 ms时间窗 · 每0.1 ms取样 · ${plot.spec.series.map(s => `${s.label} ${s.frequency} Hz`).join(' / ')} · 教学模型，非实测`
}

/* === Presentation controls and dialogs never alter the fixed stage layout === */
function timestamp(seconds) { return `${Math.floor(seconds / 60).toString().padStart(2, '0')}:${(seconds % 60).toString().padStart(2, '0')}` }
function showPage(index, updateHash = true) {
  const next = Math.max(0, Math.min(pages.length - 1, index))
  if (next !== state.page) {
    stopAudio(voice || audioPending ? '翻页后已停止试听。' : undefined)
    stopScan()
    cancelMotion()
  }
  state.page = next
  pages.forEach((page, i) => {
    const active = i === next
    page.classList.toggle('active', active)
    page.inert = !active
    page.setAttribute('aria-hidden', String(!active))
  })
  const slide = config.slides[next]
  const start = config.slides.slice(0, next).reduce((total, item) => total + item.seconds, 0)
  stage.dataset.slide = String(next + 1)
  stage.dataset.slideId = slide.id
  byId('pageCount').textContent = `${String(next + 1).padStart(2, '0')} / ${pages.length}`
  byId('previous').disabled = next === 0
  const nextLabel = next === pages.length - 1 ? '返回封面' : '下一页'
  byId('next').querySelector('.nav-label').textContent = nextLabel
  byId('next').setAttribute('aria-label', nextLabel)
  byId('currentPhase').textContent = `${slide.phase} · ${slide.title}`
  byId('notesTitle').textContent = `${String(next + 1).padStart(2, '0')} · ${slide.title}`
  byId('notesText').textContent = slide.notes
  byId('notesTime').textContent = slide.seconds ? `建议进度 ${timestamp(start)}–${timestamp(start + slide.seconds)}，本页${Math.floor(slide.seconds / 60)}分${slide.seconds % 60 ? `${slide.seconds % 60}秒` : ''}。全课44分钟。` : '课后资料页，不额外计入44分钟。'
  byId('notesSource').textContent = slide.source === 'S1' ? `依据：教材印刷页 ${slide.pages}，第三方镜像已读取。` : slide.source === 'S2' ? '依据：贵州2025物理第3题公开预览，采用题意改写。' : '依据：本课模型与资料说明。'
  document.querySelectorAll('[data-action="jump"]').forEach(button => {
    if (Number(button.dataset.page) === next) button.setAttribute('aria-current', 'step')
    else button.removeAttribute('aria-current')
  })
  if (document.body.dataset.assetsReady === 'true') enterPage(pages[next])
  if (updateHash && !document.body.classList.contains('capture')) {
    try { history.replaceState(null, '', `#slide-${next + 1}`) } catch { /* Some local viewers restrict history. */ }
  }
}
function openDialog(id) {
  stopAudio(voice || audioPending ? '已停止试听。' : undefined)
  stopScan()
  cancelMotion()
  byId(id).showModal()
}
async function fullscreen() {
  try {
    if (document.fullscreenElement) await document.exitFullscreen()
    else await document.documentElement.requestFullscreen()
  } catch { byId('fullscreen').textContent = '全屏不可用' }
}
function toggleReveal(button) {
  const answer = byId(button.dataset.target)
  if (!answer) return
  const opening = answer.hidden
  answer.hidden = !opening
  const prompt = button.closest('.reveal-row').querySelector('.reveal-prompt')
  prompt.hidden = opening
  button.setAttribute('aria-expanded', String(opening))
  button.textContent = opening ? '隐藏结论 ↙' : '揭示结论 ↗'
  if (opening) revealMotion(answer)
  else cancelMotion(answer)
}
function choose(button) {
  const group = button.closest('[data-question]')
  const answer = Number(button.dataset.option)
  state.answers[group.dataset.question] = answer
  group.querySelectorAll('[data-option]').forEach(option => option.setAttribute('aria-pressed', String(option === button)))
  const correct = answer === Number(group.dataset.correct)
  const feedback = group.querySelector('.choice-feedback')
  feedback.dataset.result = correct ? 'correct' : 'wrong'
  feedback.textContent = `${correct ? '✓ 判断正确。' : '✕ 再想一想。'}${group.dataset.explanation}`
  revealMotion(feedback)
  const questions = [...document.querySelectorAll('.quiz [data-question]')]
  const answered = questions.filter(question => Object.hasOwn(state.answers, question.dataset.question)).length
  const score = questions.filter(question => state.answers[question.dataset.question] === Number(question.dataset.correct)).length
  byId('quiz-result').textContent = `已答 ${answered} / ${questions.length}　答对 ${score} / ${questions.length}`
}

/* Explicit, scoped actions keep source titles out of application logic. */
document.addEventListener('click', event => {
  const button = event.target.closest('button[data-action]')
  if (!button || button.disabled) return
  switch (button.dataset.action) {
    case 'next': showPage(state.page === pages.length - 1 ? 0 : state.page + 1); break
    case 'previous': showPage(state.page - 1); break
    case 'jump': showPage(Number(button.dataset.page)); button.closest('dialog')?.close(); break
    case 'outline': openDialog('outlineDialog'); break
    case 'notes': openDialog('notesDialog'); break
    case 'records': recordsView(); openDialog('recordsDialog'); break
    case 'sources': {
      openDialog('sourcesDialog')
      const source = byId(`source-${button.dataset.source || 'S1'}`)
      source?.scrollIntoView({ block: 'start' })
      break
    }
    case 'close': button.closest('dialog').close(); break
    case 'fullscreen': void fullscreen(); break
    case 'motion-toggle': state.motion = !state.motion; applyMotion(); break
    case 'play': void playAudio(button); break
    case 'stop-audio': stopAudio('试听已停止。'); break
    case 'preset': updateParameter(button.dataset.model, button.dataset.value); break
    case 'reset-model': {
      stopScan()
      const id = button.dataset.model
      const defaults = config.defaults[id]
      updateParameter(id, id === 'pitch' ? defaults.frequency : defaults.amplitude)
      for (const plot of plots.values()) if (plot.root.dataset.model === id) plot.setTime(0)
      break
    }
    case 'scan': toggleScan(button); break
    case 'plot-data': dataView(button.closest('[data-plot-id]')); openDialog('dataDialog'); break
    case 'record-model': recordModel(button); break
    case 'export-records': exportRecords(); break
    case 'reveal': toggleReveal(button); break
    case 'reveal-cell': {
      const answer = button.parentElement.querySelector('.cell-answer')
      answer.hidden = !answer.hidden
      button.setAttribute('aria-expanded', String(!answer.hidden))
      if (!answer.hidden) revealMotion(answer)
      else cancelMotion(answer)
      break
    }
    case 'choose': choose(button); break
    case 'classify': {
      const frequency = Number(button.dataset.frequency)
      const names = { infra: '次声波', audible: '通常可听频率范围', ultra: '超声波', none: '非周期性声振动频率' }
      byId('range-feedback').textContent = `${frequency.toLocaleString('en-US')} Hz：${names[hearingCategory(frequency)]}。不播放此信号。`
      break
    }
    case 'summary-next': {
      state.summary = (state.summary + 1) % 4
      document.querySelectorAll('[data-summary-step]').forEach(answer => {
        const hidden = Number(answer.dataset.summaryStep) > state.summary
        const wasHidden = answer.classList.contains('concealed')
        answer.classList.toggle('concealed', hidden)
        answer.setAttribute('aria-hidden', String(hidden))
        if (wasHidden && !hidden) revealMotion(answer)
        else if (hidden) cancelMotion(answer)
      })
      button.textContent = state.summary === 3 ? '重新隐藏依据' : '揭示下一行依据'
      break
    }
    case 'check-exit': {
      const selectors = [...document.querySelectorAll('[data-exit]')]
      const answered = selectors.filter(select => select.value !== '').length
      const correct = selectors.filter(select => select.value === select.dataset.exit).length
      byId('exit-feedback').textContent = answered < 3 ? '请先完成三个对应。' : `已完成3项，正确${correct}项。${correct === 3 ? '高低、强弱与特色已经分清。' : '再对照三个概念检查。'}`
      break
    }
  }
})
document.addEventListener('input', event => {
  if (event.target.matches('[data-parameter]')) updateParameter(event.target.dataset.parameter, event.target.value)
})
document.addEventListener('change', event => {
  if (!event.target.matches('[data-observation]')) return
  const [index, field] = event.target.dataset.observation.split('-')
  const allowed = field === 'speed' ? ['', '较慢', '居中', '较快', '不明显'] : ['', '较低', '居中', '较高', '听不清']
  if (Number(index) <= 2 && ['speed', 'pitch'].includes(field) && allowed.includes(event.target.value)) state.observations[Number(index)][field] = event.target.value
})
for (const dialog of dialogs) dialog.addEventListener('click', event => {
  if (event.target !== dialog) return
  const rect = dialog.getBoundingClientRect()
  if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) dialog.close()
})
document.addEventListener('fullscreenchange', () => { byId('fullscreen').textContent = document.fullscreenElement ? '退出全屏' : '全屏'; requestAnimationFrame(sizeStage) })
document.addEventListener('keydown', event => {
  if (event.altKey || event.ctrlKey || event.metaKey || dialogs.some(dialog => dialog.open)) return
  if (event.target.closest('input,select,textarea,[role="slider"],[contenteditable=true]')) return
  if (event.key === ' ' && event.target.closest('button,a')) return
  if (['ArrowRight', 'PageDown', ' '].includes(event.key)) { event.preventDefault(); showPage(state.page + 1) }
  if (['ArrowLeft', 'PageUp'].includes(event.key)) { event.preventDefault(); showPage(state.page - 1) }
  if (event.key === 'Home') { event.preventDefault(); showPage(0) }
  if (event.key === 'End') { event.preventDefault(); showPage(pages.length - 1) }
  if (event.key.toLowerCase() === 'f') { event.preventDefault(); void fullscreen() }
  if (event.key.toLowerCase() === 'n') { event.preventDefault(); openDialog('notesDialog') }
  if (event.key.toLowerCase() === 'o') { event.preventDefault(); openDialog('outlineDialog') }
  if (event.key.toLowerCase() === 'm') { event.preventDefault(); if (!motion.matches) { state.motion = !state.motion; applyMotion() } }
})
let touch = null
viewport.addEventListener('pointerdown', event => {
  if (event.pointerType === 'touch' && !event.target.closest('button,a,input,select,[role=slider]')) touch = { x: event.clientX, y: event.clientY }
})
viewport.addEventListener('pointerup', event => {
  if (!touch) return
  const dx = event.clientX - touch.x
  const dy = event.clientY - touch.y
  touch = null
  if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.4) showPage(state.page + (dx < 0 ? 1 : -1))
})
viewport.addEventListener('pointercancel', () => { touch = null })
let wheelSum = 0
let lastWheel = 0
let lastTurn = 0
viewport.addEventListener('wheel', event => {
  if (event.ctrlKey || event.target.closest('button,a,input,select,[role=slider]')) return
  event.preventDefault()
  const now = performance.now()
  if (now - lastWheel > 220) wheelSum = 0
  wheelSum += event.deltaY
  lastWheel = now
  if (Math.abs(wheelSum) >= 140 && now - lastTurn > 700) { showPage(state.page + Math.sign(wheelSum)); wheelSum = 0; lastTurn = now }
}, { passive: false })
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { stopAudio('页面隐藏后已停止试听。'); stopScan(); cancelMotion() }
  applyMotion()
})
window.addEventListener('pagehide', () => { stopAudio(); stopScan(); cancelMotion() })

async function readyAssets() {
  try {
    const background = new Image()
    background.src = config.assets.landscape
    await Promise.all([
      document.fonts.load('500 42px "PhysicsOS Course Sans"', '音调频率振幅音色'),
      document.fonts.load('700 78px "PhysicsOS Course Serif"', '声音的特性'),
      background.decode(),
      ...[...document.images].map(image => image.decode()),
    ])
    document.body.dataset.assetsReady = 'true'
    if (!dialogs.some(dialog => dialog.open)) enterPage(pages[state.page])
  } catch {
    byId('fontWarning').hidden = false
    document.body.dataset.assetsReady = 'false'
  }
}
const match = location.hash.match(/^#slide-(\d+)$/)
showPage(match ? Number(match[1]) - 1 : 0, false)
sizeStage()
applyMotion()
void readyAssets()
