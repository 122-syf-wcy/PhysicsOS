import { readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { lesson, slides, sources, experimentDefaults, escapeHTML as e, timeLabel } from './lesson.mjs'
import { renderSlides } from './layout.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '../../..')
const text = relative => readFile(resolve(here, relative), 'utf8')
const [css, runtime, model, stageCSS, skillLicense, sansLicense, serifLicense, assetManifest] = await Promise.all([
  text('course.css'), text('runtime.js'), text('model.mjs'),
  readFile(resolve(root, 'design-refs/skills/frontend-slides/viewport-base.css'), 'utf8'),
  readFile(resolve(root, 'design-refs/skills/frontend-slides/LICENSE'), 'utf8'),
  text('fonts/OFL-NotoSansSC.txt'), text('fonts/OFL-NotoSerifSC.txt'), text('asset-manifest.json'),
])
const assets = JSON.parse(assetManifest)
if (!assets.images.some(image => image.id === 'logo' && image.mime === 'image/png')) {
  throw new Error('The official logo is missing from the asset manifest. Run course/prepare-assets.py before rebuilding.')
}
const fontCSS =(await Promise.all(['Sans', 'Serif'].map(async kind => {
  const bytes = await readFile(resolve(here, `fonts/course-${kind.toLowerCase()}.woff2`))
  return `@font-face{font-family:'PhysicsOS Course ${kind}';font-style:normal;font-weight:${kind === 'Sans' ? '100' : '200'} 900;font-display:block;src:url(data:font/woff2;base64,${bytes.toString('base64')}) format('woff2')}`
}))).join('\n')
const pictures = Object.fromEntries(await Promise.all(assets.images.map(async image => [image.id, `data:${image.mime || 'image/webp'};base64,${(await readFile(resolve(here, image.file))).toString('base64')}`])))
const serialize = value => JSON.stringify(value).replace(/</g, '\\u003c')

function modal(id, title, body, titleId = `${id}Title`) {
  return `<dialog id="${id}" aria-labelledby="${titleId}"><header class="dialog-header"><h2 id="${titleId}">${title}</h2><button type="button" data-action="close">关闭</button></header><div class="dialog-body">${body}</div></dialog>`
}
const sourceBody = sources.map(source => `<section class="source-entry" id="source-${source.id}"><h3>${source.id} · ${e(source.title)}</h3><p>${e(source.evidence)}</p><p>${e(source.scope)}</p><p><a href="${e(source.url)}" target="_blank" rel="noopener noreferrer">打开来源</a></p>${source.sha256 ? `<small>已读取文件的SHA-256：<code>${source.sha256}</code></small>` : ''}</section>`).join('')
const licenses = `<h3>字体与代码许可</h3><p>字体来自Google Fonts仓库中Noto Sans SC / Noto Serif SC的固定版本，已制作覆盖本课文字的WOFF2子集并更名为PhysicsOS Course Sans / Serif，保留原版权与OFL许可。图片为项目原创生成素材或既有角色；角色上游授权仍以项目档案为准。</p>${assets.fonts.map(font => `<p>${e(font.original)}：${e(font.copyright)}</p>`).join('')}<details><summary>Noto Sans SC · OFL 1.1</summary><pre>${e(sansLicense)}</pre></details><details><summary>Noto Serif SC · OFL 1.1</summary><pre>${e(serifLicense)}</pre></details><details><summary>frontend-slides固定舞台CSS · MIT</summary><pre>${e(skillLicense)}</pre></details>`
const dialogs = [
  modal('outlineDialog', '课程目录', `<p class="outline-summary">31页，建议教学安排44分钟。最后一页为课后资料。点击标题跳转，N打开讲者备注，O打开目录，M切换动画。</p><nav class="outline-list">${slides.map((slide, index) => `<button type="button" data-action="jump" data-page="${index}"><span>${String(index + 1).padStart(2, '0')}</span><span>${e(slide.title)}</span><span class="duration">${timeLabel(slide.seconds)}</span></button>`).join('')}</nav>`),
  modal('notesDialog', '讲者备注', '<p class="teacher-time" id="notesTime"></p><p id="notesText"></p><p id="notesSource"></p><p><small>这里显示的是教学建议时间，不是已经发生的授课时间。刷新文件会清空本次互动状态，必要时先导出记录。</small></p>', 'notesTitle'),
  modal('sourcesDialog', '课程依据与许可', `<p>字体、图片、程序和教学模型全部内嵌。运行课件不访问外部服务；只有主动点击来源链接才会联网。引用不代表获得第三方素材的任意商业授权。</p>${sourceBody}${licenses}`),
  modal('recordsDialog', '本次课堂记录', '<h3>实物观察记录</h3><p>由教师主动填写，没有观察的项目保持未填写。</p><table class="records-table"><thead><tr><th>钢尺伸出部分</th><th>看到的振动</th><th>听到的音调</th></tr></thead><tbody id="observationRows"></tbody></table><h3>模型参数记录</h3><p>以下来自课件模型，不是课堂实测数据。</p><table class="records-table"><thead><tr><th>实验</th><th>频率 / Hz</th><th>相对振幅</th><th>10 ms内周期数</th></tr></thead><tbody id="modelRows"></tbody></table><p class="empty-records" id="noModels">尚未记录模型参数。</p><div class="record-tools"><button type="button" data-action="export-records">导出本次记录 JSON</button></div><p class="record-message">记录仅在本次页面会话中保留，不上传、不收集姓名或账号。复位参数不会删除已有记录。</p>'),
  modal('dataDialog', '波形模型数据', '<p id="numericCaption"></p><table class="numeric-table"><thead><tr id="numericHead"></tr></thead><tbody id="numericBody"></tbody></table>'),
].join('\n')

const html = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><meta name="description" content="声音的特性，山水之间版。31页完整本地HTML课件，建议44分钟，含离线中文字体、互动模型、课堂记录与教师讲稿。"><title>声音的特性 · 山水之间 · 完整课堂</title>
<!-- Generated from course/lesson.mjs, layout.mjs, model.mjs, course.css and runtime.js. -->
<style>${fontCSS}\n${stageCSS}\n:root{--landscape:url('${pictures.landscape}')}\n${css}</style></head>
<body><div class="chrome"><span class="chrome-brand"><img data-asset="logo" width="28" height="28" alt=""><span>PhysicsOS</span></span><span class="course-meta">声音的特性 · 山水之间 / 44分钟</span><button type="button" data-action="outline">目录</button><button type="button" data-action="notes">备注</button><button type="button" data-action="records">记录</button><button type="button" data-action="sources">资料</button><button type="button" class="motion-toggle" data-action="motion-toggle" aria-pressed="true" title="切换课堂动画（M）">动画开</button><button type="button" data-action="fullscreen" id="fullscreen">全屏</button></div>
<div class="deck-viewport"><main class="deck-stage" id="deckStage" aria-label="声音的特性完整课件">${renderSlides()}</main></div>
<nav class="deck-controls" aria-label="课件导航"><button type="button" class="nav-button" id="previous" data-action="previous" aria-label="上一页"><span class="nav-arrow" aria-hidden="true">←</span><span class="nav-label">上一页</span></button><span class="page-count" id="pageCount" aria-live="polite">01 / 31</span><button type="button" class="nav-button" id="next" data-action="next" aria-label="下一页"><span class="nav-label">下一页</span><span class="nav-arrow" aria-hidden="true">→</span></button><button type="button" class="nav-button" data-action="outline">目录</button><button type="button" class="nav-button motion-toggle" data-action="motion-toggle" aria-pressed="true" title="切换课堂动画（M）">动画开</button><span class="controls-label" id="currentPhase"></span></nav>
<p class="font-warning" id="fontWarning" role="alert" hidden>内嵌字体或图片未能完整加载，请用现代浏览器重新打开。</p>
${dialogs}
<script type="application/json" id="course-config">${serialize({ lesson, slides, defaults: experimentDefaults, assets: pictures })}</script>
<script type="module">${model}\n${runtime}</script>
</body></html>`

const output = resolve(here, '../sound-properties-guizhou-c.html')
await writeFile(output, html, 'utf8')

let elapsed = 0
const guideRows = slides.map((slide, index) => {
  const start = elapsed
  elapsed += slide.seconds
  const stamp = seconds => `${Math.floor(seconds / 60).toString().padStart(2, '0')}:${(seconds % 60).toString().padStart(2, '0')}`
  return `<article><div class="guide-head"><h2><a href="../sound-properties-guizhou-c.html#slide-${index + 1}">${String(index + 1).padStart(2, '0')} ${e(slide.title)}</a></h2><span>${slide.seconds ? `${stamp(start)}–${stamp(elapsed)} · ${timeLabel(slide.seconds)}` : '课后资料'}</span></div><p>${e(slide.notes)}</p><small>${slide.source}${slide.pages ? ` · 教材印刷页${slide.pages}` : ''}</small></article>`
}).join('')
const guideCSS = `*{box-sizing:border-box}body{font-family:'PhysicsOS Course Sans',sans-serif;font-synthesis:none;color:#213747;background:#faf5e9;margin:0}main{max-width:1100px;padding:50px 30px;margin:auto}.guide-brand{display:flex;align-items:center;gap:12px;margin-bottom:24px;font-size:21px}.guide-brand img{object-fit:contain}h1{font-family:'PhysicsOS Course Serif',serif;font-size:42px;margin:0 0 15px}p{font-size:17px;line-height:1.85}article{border-top:1px solid #bac8bd;padding:22px 0}.guide-head{display:flex;justify-content:space-between;align-items:baseline;gap:20px}h2{font-size:22px;margin:0}.guide-head span,small{font-size:13px;color:#52685d}a{color:inherit;text-underline-offset:4px}pre{white-space:pre-wrap;font-size:12px;line-height:1.7;overflow-wrap:anywhere}.source-entry{margin-top:30px}.source-entry code{overflow-wrap:anywhere}details{margin-top:16px}@media(max-width:640px){main{padding:30px 20px}h1{font-size:34px}.guide-head{display:block}.guide-head>span{display:block;margin-top:8px}}@media print{body{background:#fff}main{max-width:none;padding:0}article{break-inside:avoid}.sources{break-before:page}.guide-head{display:block}}`
const guide = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>声音的特性 · 教师讲稿与来源</title><style>${fontCSS}${guideCSS}</style></head><body><main><div class="guide-brand"><img src="${pictures.logo}" alt="PhysicsOS官网logo" width="38" height="38"><strong>PhysicsOS</strong></div><h1>声音的特性 · 教师讲稿</h1><p>31页，建议44分钟。采用C「山水之间」视觉方向。实际授课可在40–45分钟内调整；下列时间是设计安排，不是课堂发生记录。</p><p><a href="../sound-properties-guizhou-c.html">打开完整课件</a>。钢尺、音叉与乒乓球可做实物实验；器材缺席时应明确是图示讨论。所有试听是合成音，先调低设备音量。</p>${guideRows}<section class="sources"><h1>内容与权利来源</h1>${sourceBody}${licenses}</section></main></body></html>`
await writeFile(resolve(here, 'teacher-guide.html'), guide, 'utf8')
await writeFile(resolve(here, 'lesson-manifest.json'), `${JSON.stringify({ lesson, slides: slides.map(({ notes, ...slide }) => slide), sources, pageCount: slides.length, seconds: elapsed, builtAt: new Date().toISOString(), html: { file: '../sound-properties-guizhou-c.html', bytes: Buffer.byteLength(html), sha256: createHash('sha256').update(html).digest('hex') } }, null, 2)}\n`, 'utf8')
console.log(`Built ${slides.length} pages / ${elapsed / 60} minutes / ${(Buffer.byteLength(html) / 1024 / 1024).toFixed(2)} MB, plus teacher guide.`)
