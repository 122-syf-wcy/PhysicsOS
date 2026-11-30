import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { dirname, resolve } from 'node:path'
import { build as bundle } from 'esbuild'
import { decks, minutes, seriesTitle, stages } from './decks.mjs'
import { circuitChart, circuitArt, lensArt, waterArt, thermalArt } from './art.mjs'
import { buoyancyRows, circuitRows, dataRows, escapeHtml as esc, labMarkup, lensRows, thermalRows } from './lab-markup.mjs'
import { circuit, circuitAt, defaultScreen, depths, focalLength, heat, heatEnd, heatingAt, immersionAt, imagingAt, meltEnd, meltStart, objectDistances, water } from './model.mjs'
import { stageSize } from './hosted-player.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const repository = resolve(here, '../../..')
const hosted = process.argv.includes('--hosted')
const output = resolve(here, hosted ? 'hosted' : 'release')
const mascots = {
  wave: 'apps/web/public/physicsos/mascot/guizhou/v1/mascot-wave-320.png',
  think: 'apps/web/public/physicsos/mascot/guizhou/v1/mascot-think-320.png',
  explain: 'apps/web/public/physicsos/mascot/guizhou/v1/mascot-explain-320.png',
  complete: 'apps/web/public/physicsos/mascot/guizhou/v1/mascot-complete-320.png',
}
const officialLogo = 'apps/web/public/physicsos/brand/physicsos-mark-128.png'
let embeddedAssets = {}
const stable = value => JSON.stringify(value).replaceAll('<', '\\u003c').replaceAll('>', '\\u003e').replaceAll('&', '\\u0026')
const noteButton = `<button class="chrome-btn optional" type="button" data-action="notes" aria-expanded="false" aria-controls="teacher-notes">讲者提示</button>`
const brand = () => `<img class="brand-mark" src="${embeddedAssets.logo ?? ''}" width="32" height="32" alt=""/>`
const mascot = (pose, className = 'mentor-image', alt = '小物理老师') => `<img class="${className}" src="${embeddedAssets[pose] ?? ''}" alt="${esc(alt)}" loading="eager"/>`

function art(deck) {
  if (deck.id === 'crystal-melting') return thermalArt()
  if (deck.id === 'convex-lens') return lensArt()
  if (deck.id === 'buoyancy') return waterArt(2.5)
  return circuitArt('series')
}
function footer(deck, index) {
  return `<div class="slide-meta"><span class="slide-brand"><img src="${embeddedAssets.logo ?? ''}" alt=""/><strong>PHYSICSOS · ${esc(deck.domain)}</strong>　${esc(deck.unit)}</span><span class="page-number">${String(index + 1).padStart(2, '0')} / 09</span></div>`
}
function wrapSlide(deck, index, title, lead, body, eyebrow = stages[index]?.[2] ?? 'STUDY') {
  const id = `${deck.id}-${stages[index][0]}`
  const notes = hosted ? '' : `<details class="slide-notes-fallback"><summary>本页讲者提示</summary><p>${esc(deck.notes[index])}</p></details>`
  return `<section id="${id}" class="slide" data-slide-id="${id}" data-stage="${stages[index][0]}" aria-label="第 ${index + 1} 页：${esc(stages[index][1])}"><div class="slide-content"><div class="slide-topline"><div class="eyebrow">${esc(deck.field)} · ${esc(eyebrow)}</div><span class="chapter-chip">${esc(deck.unit)}</span></div>${title ? `<h2 class="slide-heading">${esc(title)}</h2>` : ''}${lead ? `<p class="slide-lead">${esc(lead)}</p>` : ''}${body}</div>${notes}${footer(deck, index)}</section>`
}
function cover(deck) {
  const body = `<div class="cover-layout cover-composition"><div class="cover-copy"><div class="series-kicker">${esc(seriesTitle)}　/　${esc(deck.no)} · ${esc(deck.domain)}</div><h1 class="cover-title">${deck.title.map(line => `<span>${esc(line)}</span>`).join('')}</h1><p class="cover-lead">${esc(deck.lead)}</p><div class="skill-tags">${deck.skills.map(t => `<span class="skill-tag">${esc(t)}</span>`).join('')}</div></div><div class="cover-character">${mascot('wave','cover-character-image','课件向导：小物理老师')}<span>小物理老师</span></div></div>`
  return wrapSlide(deck, 0, '', '', body, 'PHYSICS YOU CAN SEE')
}
function prediction(deck) {
  const p = deck.prediction
  const options = p.options.map((option, i) => `<button type="button" class="option" data-quiz-option data-value="${i}" aria-pressed="false"><span class="option-letter">${String.fromCharCode(65+i)}</span><span>${esc(option)}</span></button>`).join('')
  const body = `<div class="layout-two wide-right"><article class="card question-card" data-quiz-answer="${p.correct}"><div class="mentor-callout">${mascot('think','mentor-inline','小物理老师：先预测再验证')}<span>先猜一猜，实验后我们一起核对证据。</span></div><div class="question-label">先想一想 · 不查答案</div><h3 class="question-text">${esc(p.prompt)}</h3><div class="option-list">${options}</div><div class="range-row" style="margin-top:12px"><button class="reveal-btn" type="button" data-action="quiz-reveal">查看推理</button><span class="prompt-hint" data-quiz-status aria-live="polite">选一个，再用证据解释你的选择。</span></div><div class="feedback" data-quiz-feedback hidden>${esc(p.feedback)}</div></article><figure class="card apparatus-card"><div class="card-title">本课要检验的目标</div><div class="setup-grid">${deck.targets.map((target,i)=>`<div class="setup-item"><div class="setup-label">目标 0${i+1}</div><div class="setup-text">${esc(target)}</div></div>`).join('')}</div><div class="diagram-panel">${art(deck)}</div></figure></div>`
  return wrapSlide(deck, 1, p.title, '先独立判断，暂时不要求每个人都猜对。', body)
}
function setup(deck) {
  const items = deck.setup.items.map(([label, text]) => `<div class="setup-item"><div class="setup-label">${esc(label)}</div><div class="setup-text">${esc(text)}</div></div>`).join('')
  const body = `<div class="layout-two wide-left"><article class="card"><div class="card-title">先把量说清楚</div><p class="card-lead">${esc(deck.setup.lead)}</p><div class="setup-grid">${items}</div></article><figure class="card apparatus-card"><figcaption class="card-title">实验装置 / 物理过程示意</figcaption><div class="diagram-panel">${art(deck)}</div><div class="experiment-hint">示意图为本课原创矢量绘制；符号与参数见旁边说明。</div></figure></div>`
  return wrapSlide(deck, 2, deck.setup.title, '', body)
}
function method(deck) {
  const items = deck.method.steps.map(([title, text], i) => `<div class="step-row"><span class="step-index">${i + 1}</span><div><div class="step-title">${esc(title)}</div><div class="step-copy">${esc(text)}</div></div></div>`).join('')
  const body = `<div class="method-layout"><div class="step-list">${items}<div class="safety-note">${esc(deck.method.takeaway)}</div></div><figure class="card apparatus-card"><figcaption class="card-title">${esc(deck.topic)} · 关键操作示意</figcaption><div class="diagram-panel">${art(deck)}</div><p class="experiment-hint">单次只改变一个条件；记录单位和比较条件。</p></figure></div>`
  return wrapSlide(deck, 3, deck.method.title, deck.method.lead, body)
}
function lab(deck) {
  return wrapSlide(deck, 4, deck.lab.title, deck.lab.lead, labMarkup(deck.id))
}
function answer(deck) {
  const table = deck.id === 'crystal-melting' ? dataRows(['时间','温度','液态比例','吸收热量'], thermalRows())
    : deck.id === 'convex-lens' ? dataRows(['物距 u（cm）','像距 v','性质','大小','光屏可接'],lensRows())
    : deck.id === 'buoyancy' ? dataRows(['状态','深度 h','排液体积','浮力','拉力'],buoyancyRows())
    : `<div class="chart-legend"><span class="legend-item"><span class="legend-mark blue-pattern"></span>串联</span><span class="legend-item"><span class="legend-mark orange-pattern"></span>并联</span></div>${circuitChart()}<details class="chart-data"><summary>展开全部模型读数</summary>${dataRows(['测点','串联 I','并联 I'],circuitRows())}</details>`
  const left = deck.id === 'series-parallel'
    ? `<article class="card chart-card"><div class="chart-top"><div><h3 class="chart-title">同一组电阻，接法改变了总电流</h3><div class="chart-subtitle">三处读数；横轴同为电流 I（A）</div></div></div>${table}</article>`
    : `<article class="card chart-card"><h3 class="chart-title">把关键读数列在一起</h3><p class="chart-subtitle">物理量有单位；数据都是引擎用例对应的理想模型值。</p>${table}</article>`
  const body = `<div class="answer-layout">${left}<article class="card explain-card"><div class="formula-label">${esc(deck.evidence.formula)}</div><div class="formula">${esc(deck.evidence.answer)}</div><div class="mentor-callout evidence-mentor">${mascot('explain','mentor-inline','小物理老师讲解模型证据')}<span>把观察写成解释：指出条件，引用数值，再说明原因。</span></div><div class="answer-heading">把观察写成解释</div><p class="answer-title">${esc(deck.evidence.title)}</p><p class="answer-text">${esc(deck.evidence.reason)}</p><div class="experiment-hint">${deck.id === 'crystal-melting' ? '平台前半段新增热量：50 W × (418 − 84) s = 16.7 kJ。' : deck.id === 'buoyancy' ? '阿基米德原理：F浮 = ρ液 g V排；全浸时 1 000 × 9.8 × 0.0001 = 0.98 N。' : deck.id === 'convex-lens' ? '薄透镜公式：1/f = 1/u + 1/v；物距为 5 cm 时 v = −10 cm，负号表示像在物侧。' : '欧姆定律：并联支路电压同为 6 V；I₁ = 6/10 = 0.60 A，I₂ = 6/20 = 0.30 A。'}</div></article></div>`
  return wrapSlide(deck, 5, deck.evidence.title, deck.evidence.lead, body)
}
function boundary(deck) {
  const rows=deck.boundary.cases.map(([claim,rebuttal],i)=>`<article class="misconception"><div class="misconception-number">CHECK 0${i+1}</div><div class="misconception-claim">${esc(claim)}</div><div class="misconception-rebuttal">${esc(rebuttal)}</div></article>`).join('')
  const body=`<div class="misconception-list">${rows}</div><div class="limit-note"><strong>模型边界</strong>　${esc(deck.boundary.limit)}</div>`
  return wrapSlide(deck,6,deck.boundary.title,deck.boundary.lead,body)
}
function transfer(deck) {
  const questions=deck.transfer.questions.map((q,i)=>`<div class="transfer-question"><span class="question-label">${i===0?'想一想 A':'再想一步 B'}</span><br/>${esc(q)}</div>`).join('')
  const body=`<div class="transfer-layout"><article class="transfer-prompt"><div class="question-label">换一个条件 · 其余不动</div><p class="question-text">${esc(deck.transfer.prompt)}</p><button class="reveal-btn" type="button" data-action="transfer-reveal" aria-expanded="false">揭晓推理</button><div class="transfer-answer" data-transfer-answer hidden>${esc(deck.transfer.answer)}</div></article><div class="transfer-questions">${questions}<p class="experiment-hint">先说判断依据，再打开答案。答案按钮也可用 Tab 键聚焦。</p></div></div>`
  return wrapSlide(deck,7,deck.transfer.title,'',body)
}
function exit(deck) {
  const body=`<div class="exit-layout"><article class="exit-ticket"><div class="claim-label">今天带走的一句话</div><p class="exit-claim">${esc(deck.exit.claim)}</p><div class="claim-label">交卷前回答</div><p class="exit-question">${esc(deck.exit.question)}</p><div class="checklist">${deck.exit.checklist.map(item=>`<div class="check-row">${esc(item)}</div>`).join('')}</div></article><aside class="card reference-card"><div class="exit-mentor">${mascot('complete','mentor-inline','小物理老师：完成本课')}</div><div class="reference-title">实验入口与课程来源</div><div class="ref-link">${esc(deck.exit.experiment)}：${deck.exit.experimentIds.map(esc).join(' / ')}</div><p class="ref-link">${esc(deck.exit.reference)}</p><p class="ref-link">回归用例：<code>${esc(deck.exit.repoSource)}</code></p><div class="limit-note">图示为原创矢量教学示意，实验数值明确标注为理想模型，不冒充学生的课堂实测值。</div><div class="experiment-links"><span class="experiment-link">${esc(deck.domain)}</span><span class="experiment-link">${esc(deck.unit)}</span><span class="experiment-link">建议 ${minutes} 分钟</span></div></aside></div>`
  return wrapSlide(deck,8,'把证据写下来', '一人一张出口卡；让结论带上条件、数据与理由。', body)
}
function deckPayload(deck) {
  return {id:deck.id,title:deck.title.join(''),unit:deck.unit,slideIds:stages.map(([key])=>`${deck.id}-${key}`),slides:stages.map(([key,label])=>({id:`${deck.id}-${key}`,title:key==='cover'?deck.title.join(''):key==='predict'?deck.prediction.title:key==='setup'?deck.setup.title:key==='method'?deck.method.title:key==='lab'?deck.lab.title:key==='evidence'?deck.evidence.title:key==='boundary'?deck.boundary.title:key==='transfer'?deck.transfer.title:'把证据写下来',notes:deck.notes[stages.findIndex(s=>s[0]===key)]}))}
}
function directory(deck) {
  return stages.map(([key,label],i)=>{
    const id = `${deck.id}-${key}`, text = `${String(i+1).padStart(2,'0')}　${esc(label)}`
    return hosted ? `<li><button type="button" class="hosted-slide-link" data-goto="${id}">${text}</button></li>` : `<li><a href="#${id}" data-goto="${id}">${text}</a></li>`
  }).join('')
}
async function runtimeFor() {
  const result = await bundle({ entryPoints: [resolve(here, 'runtime.js')], bundle: true, minify: true, legalComments: 'eof', platform: 'browser', format: 'iife', target: ['es2020'], nodePaths: [resolve(repository, 'apps/web/node_modules')], sourcemap: false, write: false, metafile: true, define: { __INQUIRY_HOSTED__: String(hosted) } })
  if (Object.values(result.metafile.outputs).some(output => output.imports.length)) throw new Error('Courseware bundle must contain every runtime dependency.')
  return result.outputFiles[0].text
}

function renderSlides(deck) {
  return [cover(deck),prediction(deck),setup(deck),method(deck),lab(deck),answer(deck),boundary(deck),transfer(deck),exit(deck)].join('\n')
}

function pageShell(deck, css, runtime, licenses) {
  const payload = stable(deckPayload(deck))
  const slideMarkup = renderSlides(deck)
  const documentTitle = `${deck.title.join('')}｜${seriesTitle} · PhysicsOS`
  const closeTag = '<' + '/script>'
  return `<!doctype html>
<html lang="zh-CN" data-theme="light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="theme-color" content="#f8fbfa"><meta name="description" content="${esc(deck.lead)} 八、九年级物理可视化课堂，共九页，建议 ${minutes} 分钟。"><title>${esc(documentTitle)}</title><style>${css}</style></head>
<body><div class="app presentation" data-deck="${deck.id}"><header class="topbar"><a class="brand" href="index.html" aria-label="返回课程目录">${brand()}<span>PhysicsOS <span class="brand-note">/ ${seriesTitle}</span></span></a><div class="top-actions"><div class="progress-wrap" role="progressbar" aria-label="课件进度" aria-valuemin="1" aria-valuemax="9" aria-valuenow="1"><div class="progress"></div></div><span class="control-status" data-page-status aria-live="polite">01 / 09</span><button class="chrome-btn optional" type="button" data-action="directory" aria-expanded="false" aria-controls="slide-directory">目录</button>${noteButton}<button class="chrome-btn" type="button" data-action="theme" aria-pressed="false" aria-label="切换深浅主题">深色</button><button class="chrome-btn optional" type="button" data-action="patterns" aria-pressed="false" aria-label="开启图表纹理辅助">纹理</button><button class="chrome-btn optional" type="button" data-action="motion" aria-pressed="false" aria-label="暂停或恢复动画">动画</button><button class="chrome-btn optional" type="button" data-action="fullscreen" aria-label="全屏播放">全屏</button></div></header><div class="script-notice" data-script-notice role="status">交互课件正在启动。若按钮不可用，可继续按下方顺序阅读全部课页与讲者提示。</div><main class="stage-frame" aria-label="${esc(documentTitle)}"><div class="stage">${slideMarkup}</div></main><nav class="player-controls" aria-label="课件翻页"><div class="control-left"><button class="nav-btn" type="button" data-action="prev">← 上一页</button></div><div class="control-right"><button class="nav-btn" type="button" data-action="next">下一页 →</button></div></nav><div class="note-under-controls"><span>${esc(seriesTitle)}</span><span>建议 ${minutes} 分钟</span></div><aside class="directory-panel" id="slide-directory" hidden aria-label="课件目录"><div class="drawer-head"><h2>课件目录 · ${esc(deck.topic)}</h2><button type="button" class="drawer-close" data-action="directory-close">关闭</button></div><ol>${directory(deck)}</ol></aside><aside class="teacher-panel" id="teacher-notes" hidden aria-label="讲者提示"><div class="drawer-head"><h2>讲者提示</h2><button type="button" class="drawer-close" data-action="notes-close">关闭</button></div><ol data-notes-list></ol></aside><div class="live-tooltip" role="status" aria-live="polite" data-tooltip-box></div><script type="application/json" id="course-data">${payload}</script><script>${runtime.replace(/<\/script/gi,'<\\/script')}${closeTag}${licenses}</div><noscript><style>.script-notice{display:none!important}.slide{position:relative!important;display:flex!important;width:min(100%,1280px)!important;height:auto!important;min-height:0!important;aspect-ratio:16/9;break-after:page}.stage-frame{width:100%!important;height:auto!important;aspect-ratio:auto!important;overflow:visible!important}.stage{position:relative!important;width:100%!important;height:auto!important;transform:none!important;overflow:visible!important}.app{max-width:1280px;margin:auto}.slide-content{min-height:400px}.topbar .top-actions,.player-controls,.note-under-controls{display:none!important}</style><p class="script-notice">JavaScript 已关闭：九页课件按顺序显示，内容仍可阅读和打印。</p></noscript></body></html>`
}

function hostedPage(deck, css, script, licenses) {
  const title = esc(`${deck.title.join('')}｜${seriesTitle} · PhysicsOS`)
  return `<!doctype html>
<html lang="zh-CN" data-theme="light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><style>${css}</style></head>
<body><div class="app presentation hosted" data-deck="${deck.id}"><main class="stage-frame" aria-label="${title}"><div class="stage">${renderSlides(deck)}</div></main>
<aside class="directory-panel" id="slide-directory" hidden aria-label="课件目录"><div class="drawer-head"><h2>课件目录 · ${esc(deck.topic)}</h2><button type="button" class="drawer-close" data-action="directory-close">关闭</button></div><ol>${directory(deck)}</ol></aside>
<aside class="teacher-panel" id="teacher-notes" hidden aria-label="讲者提示"><div class="drawer-head"><h2>讲者提示</h2><button type="button" class="drawer-close" data-action="notes-close">关闭</button></div><ol data-notes-list></ol></aside>
<div class="live-tooltip" role="status" aria-live="polite" data-tooltip-box></div>
<template id="course-data">${stable(deckPayload(deck))}</template></div><script>${script}</script>${licenses}</body></html>`
}

async function writeHosted(css, runtime, licenses) {
  // Keep accessibility media queries, but exclude the offline mobile reflow and print layout.
  const hostedCss = css.replace(/@media\(max-width:\d+px\)|@media print/g, '@media not all') + '\n' + await readFile(resolve(here, 'hosted.css'), 'utf8')
  // Hash the exact executable text as received by the HTML parser (UTF-8, LF).
  const script = runtime.replace(/\r\n?/g, '\n').replace(/<\/script/gi, '<\\/script')
  const scriptHashes = [`sha256-${createHash('sha256').update(script).digest('base64')}`]
  const { chromium } = await import('@playwright/test')
  const browser = await chromium.launch({ headless: true })
  const manifest = { schemaVersion: 1, decks: [] }
  try {
    const page = await browser.newPage({ viewport: stageSize, deviceScaleFactor: 1, reducedMotion: 'reduce' })
    for (const deck of decks) {
      const file = `${deck.id}.html`, coverFile = `${deck.id}-cover.png`
      const path = resolve(output, file)
      const html = Buffer.from(hostedPage(deck, hostedCss, script, licenses), 'utf8')
      if (html.length >= 16*1024*1024) throw new Error(`${file} exceeds the native single-file 16 MiB raw limit.`)
      await writeFile(path, html)
      await page.goto(pathToFileURL(path).href)
      await page.locator('.slide.active[data-stage=cover] h1').waitFor()
      await page.evaluate(() => document.fonts.ready)
      const cover = await page.locator('.stage-frame').screenshot({ animations: 'disabled', scale: 'css' })
      if (cover.readUInt32BE(16) !== stageSize.width || cover.readUInt32BE(20) !== stageSize.height) throw new Error(`${coverFile} did not render at 1280×720.`)
      await writeFile(resolve(output, coverFile), cover)
      manifest.decks.push({ file, sha256: await sha256(html), bytes: html.length, slideIds: deckPayload(deck).slideIds, ...stageSize, scriptHashes, coverFile, coverSha256: await sha256(cover) })
      console.log(`${file}: ${html.length.toLocaleString()} bytes · ${manifest.decks.at(-1).sha256} · ${coverFile}`)
    }
  } finally { await browser.close() }
  await writeFile(resolve(output, 'approved-courseware.json'), JSON.stringify(manifest, null, 2) + '\n')
}

function guidePage(css, threeLicense) {
  const chapters=decks.map(deck=>{
    const rows=stages.map(([key,label,slug,duration],index)=>`<article class="guide-slide"><div class="guide-slide-head"><h3>${String(index+1).padStart(2,'0')} · ${esc(label)}</h3><span>${duration} 分钟</span></div><p>${esc(deck.notes[index])}</p></article>`).join('')
    const expected=deck.id==='crystal-melting'?'回归值：−20 °C → 0 °C（84–752 s 平台，668 s）→ 10 °C；418 s 时 50% 熔化。':deck.id==='convex-lens'?'回归值：u=30/20/15 cm 时实像 v=15/20/30 cm；u=f=10 cm 平行出射；u=5 cm 时虚像 v=−10 cm。':deck.id==='buoyancy'?'回归值：空气 2.646 N；半浸 2.156 N；全浸与更深均为 1.666 N，浮力 0.980 N。':'同一组 6 V、10 Ω、20 Ω：串联 0.20 A；并联 0.90 A = 0.60 A + 0.30 A。'
    return `<section class="guide-deck" id="guide-${deck.id}"><div class="guide-kicker">${esc(deck.no)} · ${esc(deck.domain)} · ${esc(deck.unit)}</div><h2>${esc(deck.title.join(''))}</h2><p class="guide-lead">${esc(deck.lead)}</p><h3>学习目标</h3><ul>${deck.targets.map(t=>`<li>${esc(t)}</li>`).join('')}</ul><div class="guide-key"><strong>课堂数值锚点</strong><br>${expected}<br><strong>课件来源：</strong>${esc(deck.exit.reference)}<br><strong>引擎回归用例：</strong><code>${esc(deck.exit.repoSource)}</code></div><h3>逐页讲者提示 <span class="guide-time">共 ${minutes} 分钟</span></h3><div class="guide-slides">${rows}</div><div class="guide-key"><strong>易错点：</strong>${deck.boundary.cases.map(([claim,rebuttal])=>`${esc(claim)} ${esc(rebuttal)}`).join('　')}<br><strong>迁移题参考：</strong>${esc(deck.transfer.answer)}<br><strong>出口卡参考：</strong>${esc(deck.exit.claim)} ${esc(deck.exit.checklist.join('；'))}</div></section>`
  }).join('')
  return `<!doctype html><html lang="zh-CN" data-theme="light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>教师讲稿｜${seriesTitle} · PhysicsOS</title><meta name="description" content="四课讲授节奏、逐页提示、课堂读数和易错点。"><style>${css}.guide-page{max-width:1140px;margin:auto;padding:30px 24px 70px}.guide-intro{padding:28px 0 30px;border-bottom:1px solid var(--line)}.guide-intro h1{font-family:InquirySerif,serif;font-size:clamp(36px,5vw,56px);line-height:1.2;margin:16px 0}.guide-intro p{color:var(--muted)}.guide-contents{display:flex;flex-wrap:wrap;gap:8px;margin:18px 0}.guide-contents a{color:var(--ink);background:var(--soft-blue);border-radius:999px;padding:7px 12px;text-decoration:none;font-size:13px}.guide-deck{padding:40px 0;border-bottom:1px solid var(--line);scroll-margin:20px}.guide-deck h2{font-family:InquirySerif,serif;font-size:clamp(30px,4vw,42px);margin:9px 0}.guide-deck h3{margin:25px 0 12px;font-size:18px}.guide-kicker{color:var(--teal);font-weight:770;font-size:12px;letter-spacing:.1em}.guide-lead{color:var(--muted);font-size:17px}.guide-key{padding:15px 18px;border-radius:12px;background:var(--soft-amber);font-size:14px;line-height:1.7}.guide-slides{display:grid;gap:9px}.guide-slide{padding:13px 16px;border:1px solid var(--line);background:var(--panel);border-radius:12px}.guide-slide-head{display:flex;justify-content:space-between;align-items:baseline;gap:12px}.guide-slide h3{font-size:15px;margin:0}.guide-slide-head span,.guide-time{font-size:12px;color:var(--teal);font-weight:720}.guide-slide p{margin:7px 0 0;color:var(--muted);font-size:14px;line-height:1.55}.guide-page li{margin:6px 0}.guide-top{display:flex;justify-content:space-between;align-items:center;gap:12px}@media(max-width:680px){.guide-page{padding:18px 13px 42px}.guide-intro h1{font-size:36px}.guide-deck{padding:28px 0}.guide-slide{padding:11px}.guide-slide p{font-size:13px}}@media print{.guide-page{max-width:none;padding:0}.guide-deck{break-before:page}.guide-slide,.guide-key{break-inside:avoid}.guide-contents{display:none}.guide-intro{padding:0 0 15px}}</style></head><body><main class="guide-page"><header class="guide-top"><a class="brand" href="index.html">${brand()}<span>PhysicsOS <span class="brand-note">/ ${seriesTitle}</span></span></a><span class="brand-note">教师版 · 讲授提示 / 模型读数</span></header><section class="guide-intro"><div class="eyebrow">TEACHER'S GUIDE · 4 LESSONS</div><h1>教师讲稿</h1><p>《${seriesTitle}》教师讲稿 · 八至九年级 · 每课建议 35 分钟。按课前核对、逐页提示、读数与易错点组织；题目答案可在学生预测后再打开。</p><div class="guide-contents">${decks.map(deck=>`<a href="#guide-${deck.id}">${esc(deck.no)}　${esc(deck.topic)}</a>`).join('')}</div></section>${chapters}<section class="guide-key"><strong>IP 与文化说明</strong><p>本课使用 PhysicsOS 既有角色“小物理老师”原图，人物是虚构教学向导，不充当真实实验数据或非遗人物。衣饰为贵州苗绣和苗族银饰锻制技艺的当代设计灵感表达，不代表特定村寨、仪式、传承人或官方合作。文化来源：<a href="https://www.ihchina.cn/art/detail/id/13989.html">雷山苗绣</a>、<a href="https://www.ihchina.cn/art/detail/id/14331.html">苗族银饰锻制技艺</a>。</p><p>本课所有 3D 几何用于装置与光线路径教学可视化；力学、电学和光学读数仍来自随附的确定性公式，不以粒子动画速度代表电子真实速度。镜片 3D 示意不是体积光学求解器。</p><details><summary>Three.js MIT 许可文本</summary><pre class="license-copy">${esc(threeLicense)}</pre></details></section><footer class="index-footer">阅读提示：所有列出的数值都属于理想模型或 PhysicsOS 引擎回归用例，不是假装的实测值。真实课堂请按学校实验室安全规定选用器材并以班级实测为准。<br><a href="index.html">返回课件目录 →</a></footer></main></body></html>`
}

function indexPage(css) {
  const cards=decks.map(d=>`<a class="deck-card" href="${d.id}.html"><div class="deck-card-top"><span>${esc(d.no)} · ${esc(d.domain)} / ${esc(d.unit)}</span><span>09 PAGES</span></div><h2>${esc(d.title.join(''))}</h2><p>${esc(d.lead)}</p><div class="deck-card-foot"><span>${d.skills.map(esc).join('　·　')}</span><strong>建议 ${minutes} 分钟　→</strong></div></a>`).join('\n')
  return `<!doctype html><html lang="zh-CN" data-theme="light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${seriesTitle}｜PhysicsOS 可视化物理课</title><meta name="description" content="初中物理四课一组：从温度曲线、透镜光线、浮力到电流。"><style>${css}</style></head><body><main class="index-page"><header class="topbar"><a class="brand" href="index.html">${brand()}<span>PhysicsOS</span></a><a class="index-header-link" href="teacher-guide.html">教师讲稿与来源 ↗</a></header><section class="index-title"><div><h1>${seriesTitle}</h1><p>PhysicsOS 互动课件 · 初中物理 · 四课各 9 页 · 建议每课 ${minutes} 分钟</p></div>${mascot('wave','index-character','课件向导：小物理老师')}</section><section class="deck-grid" aria-label="四份物理课件">${cards}</section><footer class="index-footer">先预测，只改一个条件，再用模型读数解释现象。<a href="teacher-guide.html">参考数据与素材说明</a></footer></main></body></html>`
}

function assertSource() {
  if (decks.length!==4 || stages.length!==9 || minutes!==35) throw new Error('Expected four consistent nine-slide lessons / 35 minutes.')
  const ids=new Set()
  for(const deck of decks){
    if(deck.notes.length!==9) throw new Error(`${deck.id}: all nine slides need teacher notes.`)
    if(ids.has(deck.id)) throw new Error(`Duplicate course ID: ${deck.id}`)
    ids.add(deck.id)
    if(deck.exit.experimentIds.length===0 || !deck.exit.repoSource) throw new Error(`${deck.id}: add a verified native experiment reference.`)
  }
  if(Math.abs(heatEnd-836)>1e-8 || Math.abs(heatingAt(418).melted-.5)>1e-8 || Math.abs(heatingAt(418).energy/1000-20.9)>1e-8) throw new Error('Thermal golden values drifted.')
  for(const u of objectDistances){
    const result=imagingAt(u,defaultScreen)
    if(u===10 && result.kind!=='parallel' || u===5 && (result.kind!=='virtual'||result.v!==-10) || u===30 && result.v!==15) throw new Error(`Lens golden values drifted at u=${u}.`)
  }
  const buoy=immersionAt(10)
  if(Math.abs(buoy.force-.98)>1e-8 || Math.abs(buoy.scale-1.666)>1e-8) throw new Error('Buoyancy golden values drifted.')
  const parallel=circuitAt('parallel')
  if(Math.abs(parallel.total-.9)>1e-8 || Math.abs(parallel.first-.6)>1e-8 || Math.abs(parallel.second-.3)>1e-8) throw new Error('Matched circuit comparison drifted.')
}

async function sha256(bytes){return createHash('sha256').update(bytes).digest('hex')}
async function main(){
  assertSource()
  await mkdir(output,{recursive:true})
  const assetMap={logo:officialLogo,...mascots}
  const assetRecords=[]
  for(const [name,relativePath] of Object.entries(assetMap)){
    const bytes=await readFile(resolve(repository,relativePath))
    const digest=await sha256(bytes)
    if(name==='logo'&&digest!=='ed17753fa0b9f7a6d00d2d3259502408302179ab061892e56f2c325104b54d2f') throw new Error('The official PhysicsOS logo changed; verify it before embedding.')
    embeddedAssets[name]=`data:image/png;base64,${bytes.toString('base64')}`
    assetRecords.push({id:name,source:relativePath,bytes:bytes.byteLength,sha256:digest,embedded:true})
  }
  const css=(await readFile(resolve(here,'course.css'),'utf8'))+'\n'+(await readFile(resolve(here,'lab.css'),'utf8'))
  const fontData={}
  for(const kind of ['sans','serif']){
    const bytes=await readFile(resolve(here,`fonts/inquiry-${kind}.woff2`))
    fontData[kind]=`url(data:font/woff2;base64,${bytes.toString('base64')}) format('woff2')`
  }
  const inlinedCss=css.replace('__SANS_FONT__',fontData.sans).replace('__SERIF_FONT__',fontData.serif)
  const runtime=await runtimeFor()
  const threeLicense=await readFile(resolve(repository,'demos/experiment-directions/vendor/THREE-LICENSE.txt'),'utf8')
  const fontLicenses=await Promise.all(['Sans','Serif'].map(kind=>readFile(resolve(here,`fonts/OFL-Noto${kind}SC.txt`),'utf8')))
  const licenses=`<template id="asset-licenses"><pre>${esc([threeLicense,...fontLicenses].join('\n\n'))}</pre></template>`
  if (hosted) return writeHosted(inlinedCss, runtime, licenses)
  const manifest={series:seriesTitle,stage:{width:1280,height:720},minutes,slideIds:{},assets:assetRecords,thirdParty:[{name:'Three.js',version:'0.180.0',license:'MIT',source:'demos/experiment-directions/vendor/THREE-LICENSE.txt'}],files:[],sourceData:{thermal:{iceMassKg:heat.mass,heaterW:heat.power,meltStartS:meltStart,meltEndS:meltEnd,at418:{tempC:heatingAt(418).temperature,meltedPercent:heatingAt(418).melted*100,heatKJ:heatingAt(418).energy/1000}},lens:{focalLengthCm:focalLength,objectDistancesCm:objectDistances,imageDistanceCm:objectDistances.map(u=>imagingAt(u).v)},buoyancy:{massKg:water.mass,volumeCm3:water.volumeCm3,readings:depths.map(d=>immersionAt(d).scale)},circuit:{voltage:circuit.source,resistanceOhms:[circuit.r1,circuit.r2],series:circuitAt('series'),parallel:circuitAt('parallel')}}}
  for(const deck of decks){
    const payload=deckPayload(deck)
    const html=pageShell(deck,inlinedCss,runtime,licenses)
    if(Buffer.byteLength(html)>=16*1024*1024) throw new Error(`${deck.id} exceeds the native single-file 16 MiB raw limit.`)
    const file=resolve(output,`${deck.id}.html`)
    const bytes=Buffer.from(html,'utf8')
    await writeFile(file,bytes)
    manifest.slideIds[deck.id]=payload.slideIds
    manifest.files.push({id:deck.id,title:deck.title.join(''),file:`release/${deck.id}.html`,bytes:bytes.byteLength,sha256:await sha256(bytes),slides:payload.slideIds.length,stage:'1280x720',scriptDisabledReadable:true,externalAssets:0,embeddedWebGL:true})
    console.log(`${deck.id}: ${bytes.byteLength.toLocaleString()} bytes · ${await sha256(bytes)} · ${payload.slideIds.length} slides`)
  }
  manifest.documents=[]
  for (const [name, html] of [['index.html', indexPage(inlinedCss)], ['teacher-guide.html', guidePage(inlinedCss,threeLicense)]]) {
    const contents = Buffer.from(html.replace('</body>', licenses + '</body>'), 'utf8')
    await writeFile(resolve(output,name),contents)
    manifest.documents.push({file:`release/${name}`,bytes:contents.length,sha256:await sha256(contents)})
  }
  await writeFile(resolve(output,'lesson-manifest.json'),JSON.stringify(manifest,null,2)+'\n')
  console.log('Wrote the offline directory, four independent 3D lessons, teacher guide, and source manifest.')
}
await main()
