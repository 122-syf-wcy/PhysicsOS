/* === Shared lesson state: all three visual directions use the same model === */
(() => {
  'use strict'
  const config = JSON.parse(document.getElementById('lessonConfig').textContent)
  const stage = document.getElementById('deckStage')
  const viewport = document.querySelector('.deck-viewport')
  const slides = [...document.querySelectorAll('.slide')]
  const byId = id => document.getElementById(id)
  const state = { slide: 0, frequency: 400, amplitude: 0.7, sampleMs: 0, revealed: false }
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)')
  const capture = new URL(location.href).searchParams.get('capture') === '1'
  const dialogs = [...document.querySelectorAll('dialog')]
  const svg = byId('wavePlot')
  const svgNS = 'http://www.w3.org/2000/svg'
  const geometry = config.variant === 'b'
    ? { width: 1680, height: 292, left: 94, right: 1640, top: 50, bottom: 210 }
    : { width: 1120, height: 460, left: 94, right: 1080, top: 58, bottom: 354 }
  const timeWindowMs = 10
  let audioContext = null
  let voice = null
  let audioTicket = 0
  let audioPending = false
  let scanFrame = null
  let scanStart = 0
  let scanInitial = 0
  let cursorLine
  let cursorDot
  let cursorHit

  if (capture) document.body.classList.add('capture')

  const sampleValue = timeMs => state.amplitude * Math.sin(2 * Math.PI * state.frequency * timeMs / 1000)
  const xOf = timeMs => geometry.left + (geometry.right - geometry.left) * timeMs / timeWindowMs
  const yOf = value => (geometry.top + geometry.bottom) / 2 - value * (geometry.bottom - geometry.top) / 2
  const signed = value => Math.abs(value) < 0.005 ? '0.00' : `${value > 0 ? '+' : '−'}${Math.abs(value).toFixed(2)}`

  /* === Uniform scaling, not responsive reflow === */
  function resizeStage() {
    const width = viewport.clientWidth
    const height = viewport.clientHeight
    const scale = Math.min(width / 1920, height / 1080)
    stage.style.transform = `translate(${(width - 1920 * scale) / 2}px, ${(height - 1080 * scale) / 2}px) scale(${scale})`
    stage.dataset.scale = String(scale)
  }
  window.addEventListener('resize', resizeStage)
  window.visualViewport?.addEventListener('resize', resizeStage)

  /* === Waveform: fixed axes, one series, keyboard and pointer readout === */
  function svgElement(tag, attributes = {}, text) {
    const element = document.createElementNS(svgNS, tag)
    for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, String(value))
    if (text !== undefined) element.textContent = text
    return element
  }

  function drawPlot() {
    svg.replaceChildren()
    svg.setAttribute('viewBox', `0 0 ${geometry.width} ${geometry.height}`)
    svg.dataset.frequency = String(state.frequency)
    svg.dataset.cycles = String(state.frequency * timeWindowMs / 1000)
    svg.setAttribute('aria-label', `${state.frequency} Hz，10毫秒内${state.frequency / 100}个周期。相对振幅0.7。`)
    for (const value of [-1, 0, 1]) {
      svg.append(svgElement('line', { x1: geometry.left, x2: geometry.right, y1: yOf(value), y2: yOf(value), class: value === 0 ? 'plot-axis' : 'plot-grid' }))
      svg.append(svgElement('text', { x: geometry.left - 24, y: yOf(value) + 11, 'text-anchor': 'end', class: 'plot-label' }, value === -1 ? '−1' : String(value)))
    }
    for (const time of [0, 2.5, 5, 7.5, 10]) {
      svg.append(svgElement('line', { x1: xOf(time), x2: xOf(time), y1: geometry.top, y2: geometry.bottom, class: 'plot-grid' }))
      svg.append(svgElement('text', { x: xOf(time), y: geometry.bottom + 43, class: 'plot-label', 'text-anchor': time === 0 ? 'start' : time === 10 ? 'end' : 'middle' }, String(time)))
    }
    svg.append(svgElement('text', { x: geometry.left, y: 29, class: 'plot-label' }, '相对位移'))
    svg.append(svgElement('text', { x: geometry.right, y: geometry.height - 9, class: 'plot-label', 'text-anchor': 'end' }, '时间 / ms'))
    let path = ''
    for (let i = 0; i <= 800; i += 1) {
      const time = timeWindowMs * i / 800
      path += `${i === 0 ? 'M' : 'L'}${xOf(time).toFixed(3)},${yOf(sampleValue(time)).toFixed(3)} `
    }
    svg.append(svgElement('path', { d: path, class: 'plot-line' }))
    cursorLine = svgElement('line', { y1: geometry.top, y2: geometry.bottom, class: 'plot-cursor' })
    cursorDot = svgElement('circle', { r: 8, class: 'plot-dot' })
    cursorHit = svgElement('rect', {
      x: geometry.left, y: geometry.top, width: geometry.right - geometry.left, height: geometry.bottom - geometry.top,
      class: 'plot-hit', tabindex: 0, role: 'slider', 'aria-label': '波形取样时间',
      'aria-valuemin': 0, 'aria-valuemax': 10, 'aria-valuenow': state.sampleMs,
      'aria-describedby': 'plotTooltip',
    })
    svg.append(cursorLine, cursorDot, cursorHit)
    cursorHit.addEventListener('pointermove', event => {
      if (scanFrame !== null) stopScan()
      const matrix = svg.getScreenCTM()
      if (!matrix) return
      const point = svg.createSVGPoint()
      point.x = event.clientX
      point.y = event.clientY
      const position = point.matrixTransform(matrix.inverse())
      setSample((position.x - geometry.left) / (geometry.right - geometry.left) * timeWindowMs)
    })
    cursorHit.addEventListener('keydown', event => {
      const offsets = { ArrowLeft: -0.1, ArrowRight: 0.1, ArrowDown: -0.1, ArrowUp: 0.1 }
      if (!(event.key in offsets) && event.key !== 'Home' && event.key !== 'End') return
      event.preventDefault()
      event.stopPropagation()
      stopScan()
      setSample(event.key === 'Home' ? 0 : event.key === 'End' ? 10 : state.sampleMs + offsets[event.key])
    })
    updateCursor()
  }

  function setSample(value) {
    state.sampleMs = Math.round(Math.max(0, Math.min(10, value)) * 10) / 10
    updateCursor()
  }
  function updateCursor() {
    const value = sampleValue(state.sampleMs)
    cursorLine.setAttribute('x1', xOf(state.sampleMs))
    cursorLine.setAttribute('x2', xOf(state.sampleMs))
    cursorDot.setAttribute('cx', xOf(state.sampleMs))
    cursorDot.setAttribute('cy', yOf(value))
    cursorHit.setAttribute('aria-valuenow', state.sampleMs.toFixed(1))
    cursorHit.setAttribute('aria-valuetext', `${state.sampleMs.toFixed(1)}毫秒，相对位移${signed(value)}`)
    byId('plotTooltip').textContent = `取样 ${state.sampleMs.toFixed(1)} ms　相对位移 ${signed(value)}`
  }

  function renderDataTable() {
    byId('tableCaption').textContent = `${state.frequency} Hz · 相对振幅0.7 · 每0.1 ms取样`
    const rows = document.createDocumentFragment()
    for (let i = 0; i <= 100; i += 1) {
      const time = i / 10
      const row = document.createElement('tr')
      for (const value of [time.toFixed(1), signed(sampleValue(time))]) {
        const cell = document.createElement('td')
        cell.textContent = value
        row.append(cell)
      }
      rows.append(row)
    }
    byId('tableBody').replaceChildren(rows)
  }

  function setFrequency(value) {
    const candidate = Number(value)
    if (!Number.isFinite(candidate)) return
    stopSound('频率已改变，请重新试听。')
    state.frequency = Math.max(200, Math.min(800, Math.round(candidate / 50) * 50))
    byId('frequency').value = String(state.frequency)
    byId('frequencyOutput').textContent = String(state.frequency)
    byId('cycleCount').textContent = `10 ms 内：${state.frequency / 100} 个周期`
    document.querySelectorAll('[data-frequency]').forEach(button => {
      button.setAttribute('aria-pressed', String(Number(button.dataset.frequency) === state.frequency))
    })
    drawPlot()
  }

  /* === Optional readout scan: explicitly 500× slower than model time === */
  function stopScan() {
    if (scanFrame !== null) cancelAnimationFrame(scanFrame)
    scanFrame = null
    byId('scanToggle').setAttribute('aria-pressed', 'false')
    byId('scanToggle').textContent = '播放读图游标'
  }
  function scanTick(now) {
    const elapsed = (now - scanStart) / 5000 * timeWindowMs
    setSample((scanInitial + elapsed) % timeWindowMs)
    scanFrame = requestAnimationFrame(scanTick)
  }
  byId('scanToggle').addEventListener('click', () => {
    if (scanFrame !== null) return stopScan()
    if (reducedMotion.matches) return
    scanStart = performance.now()
    scanInitial = state.sampleMs
    byId('scanToggle').setAttribute('aria-pressed', 'true')
    byId('scanToggle').textContent = '暂停读图游标'
    scanFrame = requestAnimationFrame(scanTick)
  })
  function applyMotionPreference() {
    if (reducedMotion.matches) stopScan()
    byId('scanToggle').disabled = reducedMotion.matches
    byId('scanDescription').textContent = reducedMotion.matches
      ? '已减少动态，可用方向键逐点读图'
      : '5秒扫描10毫秒，500倍慢放'
  }
  reducedMotion.addEventListener('change', applyMotionPreference)

  /* === User-triggered audio with cancellation across async resume === */
  function updateAudioButtons() {
    byId('playSound').disabled = audioPending || voice !== null
    byId('stopSound').disabled = !audioPending && voice === null
    byId('playSound').textContent = audioPending ? '准备声音' : voice ? '试听中' : '试听纯音'
  }
  function stopSound(message) {
    audioTicket += 1
    audioPending = false
    const current = voice
    voice = null
    if (current) {
      try { current.oscillator.stop() } catch { /* The scheduled stop may already have fired. */ }
      current.oscillator.disconnect()
      current.gain.disconnect()
    }
    updateAudioButtons()
    if (message) byId('audioStatus').textContent = message
  }
  async function playSound() {
    stopSound()
    const ticket = audioTicket
    const AudioContextClass = window.AudioContext || window.webkitAudioContext
    if (!AudioContextClass) {
      byId('audioStatus').textContent = '当前浏览器不支持合成音，图形仍可使用。'
      return
    }
    audioPending = true
    updateAudioButtons()
    try {
      audioContext ??= new AudioContextClass()
      if (audioContext.state !== 'running') await audioContext.resume()
      if (ticket !== audioTicket || state.slide !== 2 || document.hidden || dialogs.some(dialog => dialog.open)) return
      const oscillator = audioContext.createOscillator()
      const gain = audioContext.createGain()
      const now = audioContext.currentTime
      oscillator.type = 'sine'
      oscillator.frequency.value = state.frequency
      gain.gain.setValueAtTime(0, now)
      gain.gain.linearRampToValueAtTime(0.035, now + 0.04)
      gain.gain.setValueAtTime(0.035, now + 0.70)
      gain.gain.linearRampToValueAtTime(0, now + 0.80)
      oscillator.connect(gain)
      gain.connect(audioContext.destination)
      const current = { oscillator, gain }
      voice = current
      oscillator.onended = () => {
        oscillator.disconnect()
        gain.disconnect()
        if (voice !== current) return
        voice = null
        byId('audioStatus').textContent = '试听结束。可改变频率后再比较。'
        updateAudioButtons()
      }
      oscillator.start(now)
      oscillator.stop(now + 0.82)
      byId('audioStatus').textContent = `正在播放 ${state.frequency} Hz 合成纯音。`
    } catch {
      if (ticket === audioTicket) stopSound('声音未能启动，可继续观察波形。')
    } finally {
      if (ticket === audioTicket) {
        audioPending = false
        updateAudioButtons()
      }
    }
  }

  /* === Teacher-paced navigation and conclusion reveal === */
  function showSlide(index, updateHash = true) {
    const number = Math.max(0, Math.min(slides.length - 1, index))
    if (number !== state.slide) {
      stopSound(voice || audioPending ? '试听已停止。' : undefined)
      stopScan()
    }
    state.slide = number
    slides.forEach((slide, position) => {
      const active = position === number
      slide.classList.toggle('active', active)
      slide.inert = !active
      slide.setAttribute('aria-hidden', String(!active))
    })
    document.querySelectorAll('[data-slide]').forEach(button => {
      if (Number(button.dataset.slide) === number) button.setAttribute('aria-current', 'step')
      else button.removeAttribute('aria-current')
    })
    byId('previousSlide').disabled = number === 0
    byId('nextSlide').textContent = number === slides.length - 1 ? '回到封面' : '下一页 →'
    byId('pageCount').textContent = `${String(number + 1).padStart(2, '0')} / 03`
    byId('notesTitle').textContent = config.notes[number].title
    byId('notesText').textContent = config.notes[number].text
    stage.dataset.slide = String(number + 1)
    if (updateHash && !capture) {
      try { history.replaceState(null, '', `#slide-${number + 1}`) } catch { /* File viewers may disallow history updates. */ }
    }
  }
  byId('revealConclusion').addEventListener('click', () => {
    state.revealed = !state.revealed
    byId('conclusion').hidden = !state.revealed
    byId('prediction').hidden = state.revealed
    byId('revealConclusion').setAttribute('aria-expanded', String(state.revealed))
    byId('revealConclusion').textContent = state.revealed ? '隐藏关系 ↙' : '揭示关系 ↗'
  })
  byId('frequency').addEventListener('input', event => setFrequency(event.target.value))
  document.querySelectorAll('[data-frequency]').forEach(button => button.addEventListener('click', () => setFrequency(button.dataset.frequency)))
  byId('playSound').addEventListener('click', () => void playSound())
  byId('stopSound').addEventListener('click', () => stopSound('试听已停止。'))
  byId('resetExperiment').addEventListener('click', () => {
    stopScan()
    state.sampleMs = 0
    setFrequency(400)
    byId('audioStatus').textContent = '已复位。试听前请调低设备音量。'
  })
  byId('previousSlide').addEventListener('click', () => showSlide(state.slide - 1))
  byId('nextSlide').addEventListener('click', () => showSlide(state.slide === 2 ? 0 : state.slide + 1))
  document.querySelectorAll('[data-slide]').forEach(button => button.addEventListener('click', () => showSlide(Number(button.dataset.slide))))

  function openDialog(dialog) {
    stopSound('试听已停止。')
    stopScan()
    dialog.showModal()
  }
  byId('notesOpen').addEventListener('click', () => openDialog(byId('notesDialog')))
  byId('sourcesOpen').addEventListener('click', () => openDialog(byId('sourcesDialog')))
  byId('dataOpen').addEventListener('click', () => {
    renderDataTable()
    openDialog(byId('dataDialog'))
  })
  document.querySelectorAll('[data-close-dialog]').forEach(button => button.addEventListener('click', () => button.closest('dialog').close()))
  for (const dialog of dialogs) {
    dialog.addEventListener('click', event => {
      if (event.target !== dialog) return
      const rect = dialog.getBoundingClientRect()
      if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) dialog.close()
    })
  }
  async function toggleFullscreen() {
    try {
      if (document.fullscreenElement) await document.exitFullscreen()
      else await document.documentElement.requestFullscreen()
    } catch { byId('fullscreenToggle').textContent = '浏览器未允许全屏' }
  }
  byId('fullscreenToggle').addEventListener('click', () => void toggleFullscreen())
  document.addEventListener('fullscreenchange', () => {
    byId('fullscreenToggle').textContent = document.fullscreenElement ? '退出全屏' : '全屏'
    requestAnimationFrame(resizeStage)
  })
  document.addEventListener('keydown', event => {
    if (event.altKey || event.ctrlKey || event.metaKey || dialogs.some(dialog => dialog.open)) return
    if (event.target instanceof Element && event.target.closest('input,textarea,select,[contenteditable="true"],[role="slider"]')) return
    if (event.key === ' ' && event.target instanceof Element && event.target.closest('button,a')) return
    if (['ArrowRight', 'PageDown', ' '].includes(event.key)) { event.preventDefault(); showSlide(state.slide + 1) }
    if (['ArrowLeft', 'PageUp'].includes(event.key)) { event.preventDefault(); showSlide(state.slide - 1) }
    if (event.key === 'Home') { event.preventDefault(); showSlide(0) }
    if (event.key === 'End') { event.preventDefault(); showSlide(2) }
    if (event.key.toLowerCase() === 'f') { event.preventDefault(); void toggleFullscreen() }
  })
  let touchStart = null
  viewport.addEventListener('pointerdown', event => {
    if (event.pointerType !== 'touch' || event.target.closest('button,a,input,[role="slider"]')) return
    touchStart = { x: event.clientX, y: event.clientY }
  })
  viewport.addEventListener('pointerup', event => {
    if (!touchStart) return
    const dx = event.clientX - touchStart.x
    const dy = event.clientY - touchStart.y
    touchStart = null
    if (Math.abs(dx) > 60 && Math.abs(dx) > 1.4 * Math.abs(dy)) showSlide(state.slide + (dx < 0 ? 1 : -1))
  })
  viewport.addEventListener('pointercancel', () => { touchStart = null })
  let wheelAmount = 0
  let lastWheel = 0
  let lastWheelSlide = 0
  viewport.addEventListener('wheel', event => {
    if (event.ctrlKey || event.target.closest('button,a,input,[role="slider"]') || dialogs.some(dialog => dialog.open)) return
    event.preventDefault()
    const now = performance.now()
    if (now - lastWheel > 220) wheelAmount = 0
    wheelAmount += event.deltaY
    lastWheel = now
    if (Math.abs(wheelAmount) >= 140 && now - lastWheelSlide > 700) {
      showSlide(state.slide + Math.sign(wheelAmount))
      wheelAmount = 0
      lastWheelSlide = now
    }
  }, { passive: false })
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { stopSound('试听已停止。'); stopScan() }
  })
  window.addEventListener('pagehide', () => { stopSound(); stopScan() })

  /* === Fail visibly if the intended embedded Chinese fonts cannot load === */
  async function checkFonts() {
    try {
      await Promise.all([
        document.fonts.load('500 44px "PhysicsOS Preview Sans"', '声音的特性 400 Hz'),
        document.fonts.load('700 84px "PhysicsOS Preview Serif"', '音调频率'),
      ])
      const ready = document.fonts.check('500 44px "PhysicsOS Preview Sans"', '声音') && document.fonts.check('700 84px "PhysicsOS Preview Serif"', '音调')
      document.body.dataset.fontsReady = String(ready)
      byId('fontWarning').hidden = ready
    } catch {
      document.body.dataset.fontsReady = 'false'
      byId('fontWarning').hidden = false
    }
  }

  const requested = Number(location.hash.match(/^#slide-([1-3])$/)?.[1] ?? 1) - 1
  drawPlot()
  applyMotionPreference()
  showSlide(requested, false)
  resizeStage()
  void checkFonts()
})()
