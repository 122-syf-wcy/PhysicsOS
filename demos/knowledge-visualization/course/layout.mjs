import { escapeHTML as e, lesson, slides } from './lesson.mjs'
import { graphSVG } from './model.mjs'

const image = (asset, alt, className = '') => `<img data-asset="${asset}" alt="${e(alt)}" class="${className}" loading="eager">`
const scene = () => '<div class="mountain-scene" aria-hidden="true"></div>'
const button = (action, text, extra = '') => `<button type="button" class="lesson-button" data-action="${action}" ${extra}>${text}</button>`

export function reveal(id, answer, prompt = '先预测，再揭示结论') {
  return `<div class="reveal-row" data-region><button type="button" class="lesson-button" data-action="reveal" data-target="answer-${id}" aria-expanded="false">揭示结论 ↗</button><p class="reveal-prompt">${e(prompt)}</p><p class="revealed-answer" id="answer-${id}" hidden>${e(answer)}</p></div>`
}

export function plot(id, title, series, { model = '', annotation = '', compact = false, scan = false } = {}) {
  const spec = { series, annotation, compact }
  return `<figure class="plot ${compact ? 'compact-plot' : ''}" data-plot-id="${id}" data-model="${model}" data-spec="${e(JSON.stringify(spec))}"><figcaption>${e(title)}</figcaption>${series.length > 1 ? `<div class="plot-legend">${series.map((s, i) => `<span><i class="key-${i}"></i>${e(s.label)}</span>`).join('')}</div>` : ''}<div class="plot-canvas">${graphSVG(spec)}</div><div class="plot-readout"><output role="tooltip" class="plot-tooltip">0.0 ms · 相对位移 0.000</output><button type="button" class="text-button" data-action="plot-data">数据表</button></div>${scan ? '<div class="plot-scan"><button type="button" class="text-button" data-action="scan" aria-pressed="false">慢放读图游标</button><span>5秒扫描10毫秒，500倍慢放</span></div>' : ''}</figure>`
}

function choices(slide, id = slide.id, options = slide.options, correct = slide.correct, explanation = slide.explanation) {
  return `<div class="choice-group" data-question="${id}" data-correct="${correct}" data-explanation="${e(explanation)}"><div class="choice-options" style="--choice-count:${options.length}">${options.map((label, index) => `<button type="button" data-action="choose" data-option="${index}" aria-pressed="false"><span>${String.fromCharCode(65 + index)}</span>${e(label)}</button>`).join('')}</div><p class="choice-feedback" role="status"></p></div>`
}

function imageQuestion(slide) {
  return `<div class="image-story" data-region><figure>${image(slide.asset, '原创课堂情境插图，不是实测记录')}<figcaption>原创情境插图 · 不用于读取测量数值</figcaption></figure><div class="story-copy"><p>${e(slide.text)}</p><strong>${e(slide.question)}</strong></div></div>${reveal(slide.id, slide.reveal)}`
}

function experiment(slide) {
  const pitch = slide.experiment === 'pitch'
  const model = { frequency: 400, amplitude: pitch ? 0.7 : 0.4, kind: 'pure', label: '模型信号' }
  return `<p class="slide-intro" data-region>${e(slide.subtitle)}</p><div class="experiment-controls" data-region data-experiment="${slide.experiment}"><label for="parameter-${slide.experiment}">${pitch ? '频率' : '相对振幅'}</label><div class="parameter-value"><output id="output-${slide.experiment}">${pitch ? '400' : '0.4'}</output><span>${pitch ? 'Hz' : '相对量'}</span></div><input id="parameter-${slide.experiment}" type="range" data-parameter="${slide.experiment}" min="${pitch ? 200 : 0.2}" max="${pitch ? 800 : 0.8}" step="${pitch ? 50 : 0.1}" value="${pitch ? 400 : 0.4}"><div class="presets" role="group" aria-label="${pitch ? '频率' : '振幅'}预设">${(pitch ? [200, 400, 800] : [0.2, 0.5, 0.8]).map(value => `<button type="button" data-action="preset" data-model="${slide.experiment}" data-value="${value}" aria-pressed="${value === (pitch ? 400 : 0.4)}">${value}</button>`).join('')}</div><p class="experiment-readout" data-experiment-readout>${pitch ? '10 ms 内：4 个周期' : '频率固定：400 Hz'}</p><div class="audio-actions"><button type="button" class="lesson-button primary" data-action="play" data-model="${slide.experiment}">试听</button><button type="button" class="lesson-button" data-action="stop-audio" disabled>停止</button><button type="button" class="text-button" data-action="reset-model" data-model="${slide.experiment}">复位</button><button type="button" class="text-button" data-action="record-model" data-model="${slide.experiment}">记录</button></div><p class="audio-status" role="status">请先调低设备音量。</p><p class="record-status" role="status">模型参数保存至课堂记录。</p></div><div class="experiment-chart" data-region>${plot(`plot-${slide.experiment}`, pitch ? '振动的位移—时间示意图' : '同一频率下的振幅变化', [model], { model: slide.experiment, scan: true })}</div>`
}

function body(slide) {
  switch (slide.type) {
    case 'cover':
      return `${scene()}${image('greeting', 'PhysicsOS课程角色：苗绣与银饰灵感的当代设计', 'cover-mascot')}<div class="cover-heading" data-region><p class="eyebrow">第二章　声现象</p><h1>${lesson.title}</h1><p class="cover-subtitle">${lesson.subtitle}</p></div><ul class="cover-topics" data-region><li>音调</li><li>响度</li><li>音色</li></ul>`
    case 'question-intro':
      return `<div class="question-intro-copy" data-region><p class="context-label">贵州物理题目情境 · 题意改写</p><p class="context-text">${e(slide.text)}</p><strong class="big-question">${e(slide.question)}</strong><p class="pending-note">先保留猜想，课后段再回来判断。</p></div>${image('thinking', 'PhysicsOS思考角色，不代表题目中的侗族人物', 'question-mascot')}`
    case 'goals':
      return `<div class="goal-list" data-region>${slide.items.map(([term, description], index) => `<article><span class="goal-number">0${index + 1}</span><h3>${term}</h3><p>${description}</p></article>`).join('')}</div><p class="wide-note" data-region>观察现象，然后用物理概念解释。</p>`
    case 'image-question': return imageQuestion(slide)
    case 'chapter':
      return `${scene()}<div class="chapter-copy" data-region><p class="chapter-number">${slide.chapter}</p><h2>${slide.title}</h2><p>${slide.kicker}</p></div>`
    case 'method':
      return `<div class="method-picture" data-region>${image(slide.asset, '原创实验装置示意')}<p class="caption">装置示意；真实观察以课堂实验为准。</p></div><ol class="method-steps" data-region>${slide.steps.map(([label, text], index) => `<li><span>0${index + 1}</span><div><h3>${label}</h3><p>${text}</p></div></li>`).join('')}</ol>`
    case 'observation':
      return `<p class="slide-intro" data-region>有观察才填写，没有观察的项目保持空白。</p><div class="observation-table" data-region><table><thead><tr><th>伸出桌面的部分</th><th>看到的振动</th><th>听到的音调</th></tr></thead><tbody>${['较长', '适中', '较短'].map((length, index) => `<tr><th scope="row">${length}</th><td><select aria-label="${length}时的振动快慢" data-observation="${index}-speed"><option value="">待观察</option><option>较慢</option><option>居中</option><option>较快</option><option>不明显</option></select></td><td><select aria-label="${length}时的音调高低" data-observation="${index}-pitch"><option value="">待观察</option><option>较低</option><option>居中</option><option>较高</option><option>听不清</option></select></td></tr>`).join('')}</tbody></table></div>${reveal(slide.id, '伸出部分较短时，通常振动较快、音调较高。', '先完成实际观察，再对照归纳')}`
    case 'definition':
      return `<div class="knowledge-landscape" aria-hidden="true"></div><p class="definition-intro" data-region>声音的强弱称为响度，二者不同。</p><section class="definition-term" data-region><p class="term-label">${slide.label}</p><h3>${slide.term}</h3><p>${slide.definition}</p></section><section class="definition-example" data-region><p class="term-label">单位：赫兹（Hz）</p><div><strong>${slide.example}</strong><span>${slide.unit}</span></div><p>${slide.meaning}</p></section>${reveal(slide.id, slide.reveal, '频率更高，音调会怎样变化？')}`
    case 'wave-reading':
      return `<div class="plot-explainer" data-region><p class="key-term">时间</p><p>横轴不是距离。</p><p>相邻两个波峰之间，<br>对应一个周期。</p><p class="small-note">10 ms = 0.010 s</p></div><div class="explainer-chart" data-region>${plot('period-example', '固定10毫秒时间窗', [{ frequency: 200, amplitude: 0.6, kind: 'pure', label: '示意振动' }], { annotation: 'period' })}</div>`
    case 'experiment': return experiment(slide)
    case 'range':
      return `<p class="slide-intro" data-region>多数人的可听频率范围约为 20–20 000 Hz，个体存在差异。</p><div class="hearing-bands" data-region><article><p>低于20 Hz</p><h3>次声波</h3></article><article><p>约20–20 000 Hz</p><h3>通常可听范围</h3></article><article><p>高于20 000 Hz</p><h3>超声波</h3></article></div><div class="range-check" data-region><p>先判断，再点看分类：</p><div>${[10, 400, 30000].map(value => button('classify', `${value.toLocaleString('en-US')} Hz`, `data-frequency="${value}"`)).join('')}</div><output id="range-feedback" role="status">本页不播放声音，不用于听力测试。</output></div><p class="wide-note" data-region>分类框不表示频率跨度比例；听不到时，不要盲目加大音量。</p>`
    case 'choice':
    case 'exam':
      return `<p class="choice-question" data-region>${e(slide.question)}</p><div class="choice-block" data-region>${choices(slide)}</div>${slide.type === 'exam' ? '<p class="exam-citation" data-region>题意参考贵州2025物理第3题公开预览；解析由本课知识推导。</p>' : ''}`
    case 'amplitude-definition':
      return `<div class="plot-explainer" data-region><p class="key-term">振幅 A</p><p>平衡位置到一侧<br>最大偏离位置。</p><p class="small-note">不要把峰峰值2A<br>误当成振幅。</p></div><div class="explainer-chart" data-region>${plot('amplitude-definition', '振幅的几何含义 · 相对位移', [{ frequency: 200, amplitude: 0.65, kind: 'pure', label: '示意振动' }], { annotation: 'amplitude' })}</div>`
    case 'distance':
      return `<div class="distance-picture" data-region>${image('distance', '同一音箱与不同位置听者的原创情境图')}<p class="caption">比较两次静止位置，不表示移动中听音。</p></div><div class="distance-copy" data-region><p>其它条件相同，<br>离声源更远，<br>听到的响度通常更小。</p><strong>音调一定变低吗？</strong>${reveal('distance-local', '不一定。声源频率并未因此降低。', '先说说你的判断')}</div>`
    case 'language':
      return `<div class="language-examples" data-region>${slide.examples.map(([text, description, answer], index) => `<article><span>0${index + 1}</span><h3>${text}</h3><p>${description}</p><button type="button" class="lesson-button" data-action="reveal-cell" aria-expanded="false">判断特性</button><strong class="cell-answer" hidden>${answer}</strong></article>`).join('')}</div><p class="wide-note" data-region>先读完整语境，再确定物理含义。</p>`
    case 'timbre-lab':
      return `<p class="slide-intro" data-region>A、B的基频都是400 Hz；它们不是实际乐器录音。</p><div class="timbre-chart" data-region>${plot('timbre-comparison', 'A与B的波形比较', [{ frequency: 400, amplitude: 0.62, kind: 'pure', label: 'A · 纯音' }, { frequency: 400, amplitude: 0.62, kind: 'compound', label: 'B · 复合音' }], { model: 'timbre' })}</div><div class="timbre-listen" data-region><h3>听听有什么不同</h3><div class="audio-actions">${button('play', '试听 A', 'data-model="timbre" data-kind="pure"')}${button('play', '试听 B', 'data-model="timbre" data-kind="compound"')}<button class="lesson-button" type="button" data-action="stop-audio" disabled>停止</button></div><p class="audio-status" role="status">请先调低设备音量。</p><p class="small-note">模型相对有效值已归一化，<br>不保证听感响度完全相同。</p></div>`
    case 'instrument-transfer':
      return `<div class="instrument-art" data-region>${image(slide.asset, '小提琴与长笛原创静物插图')}</div><div class="instrument-cases" data-region>${slide.cases.map(([condition, answer]) => `<article><p>${condition}</p><button class="text-button" type="button" data-action="reveal-cell" aria-expanded="false">解释变化</button><strong class="cell-answer" hidden>${answer}</strong></article>`).join('')}</div>`
    case 'summary':
      return `<div class="summary-table" data-region><table><thead><tr><th>特性</th><th>描述什么</th><th>判断依据</th></tr></thead><tbody>${[['音调', '声音的高低', '振动频率'], ['响度', '声音的强弱', '振幅，以及听者与声源的距离等'], ['音色', '声音的特色', '发声体的材料、结构等']].map(([term, sense, factor], index) => `<tr><th>${term}</th><td>${sense}</td><td><span class="summary-answer concealed" data-summary-step="${index + 1}" aria-hidden="true">${factor}</span></td></tr>`).join('')}</tbody></table></div><div class="summary-actions" data-region>${button('summary-next', '揭示下一行依据')}<p>先口述，再核对。</p></div>`
    case 'compare-waves':
      return `<p class="slide-intro" data-region>三图横、纵轴尺度相同，都是10 ms时间窗。</p><div class="wave-comparison" data-region>${[{ frequency: 200, amplitude: 0.35 }, { frequency: 400, amplitude: 0.35 }, { frequency: 200, amplitude: 0.7 }].map((model, index) => plot(`compare-${index}`, ['A', 'B', 'C'][index], [{ ...model, kind: 'pure', label: ['A', 'B', 'C'][index] }], { compact: true })).join('')}</div>${reveal(slide.id, 'A与B比较频率；A与C比较振幅。', '先找保持不变的条件')}`
    case 'calculation':
      return `<p class="calculation-question" data-region>${e(slide.question)}</p><div class="calculation-steps" data-region><div><span>振动次数</span><strong>800 <small>次</small></strong></div><span class="divide-sign">÷</span><div><span>所用时间</span><strong>2 <small>s</small></strong></div><span class="divide-sign">=</span><div><span>频率</span><strong>?</strong></div></div>${reveal(slide.id, slide.reveal, '写出单位，并说明如何得到结果')}`
    case 'quiz':
      return `<div class="quiz-list" data-region>${slide.questions.map((question, index) => `<article><h3>${index + 1}. ${question.text}</h3>${choices(slide, `quiz-${question.id}`, question.options, question.correct, question.explanation)}</article>`).join('')}</div><p class="quiz-result" id="quiz-result" role="status" data-region>已答 0 / 2　答对 0 / 2</p>`
    case 'exit':
      return `<div class="exit-list" data-region>${[['pitch', '声音的高低'], ['loudness', '声音的强弱'], ['timbre', '声音的特色']].map(([key, label]) => `<label><span>${label}</span><select data-exit="${key}" aria-label="${label}对应的特性"><option value="">选择一个特性</option><option value="pitch">音调</option><option value="loudness">响度</option><option value="timbre">音色</option></select></label>`).join('')}</div><div class="exit-actions" data-region>${button('check-exit', '检查对应')}<output id="exit-feedback" role="status">先独立完成，再检查。</output></div>`
    case 'homework':
      return `<ol class="homework-list" data-region>${slide.tasks.map(task => `<li>${task}</li>`).join('')}</ol>${image('complete', 'PhysicsOS课程角色，完成提示', 'closing-mascot')}<p class="homework-note" data-region>高低看音调，强弱看响度，特色看音色。</p>`
    case 'credits':
      return `<div class="credit-list" data-region><article><h3>教材正文</h3><p>人教版八年级上册，本节印刷页37–43。<br>已实际阅读第三方教材镜像。</p></article><article><h3>贵州情境</h3><p>2025年物理第3题的公开预览。<br>本课使用题意改写，不复刻试卷。</p></article><article><h3>图像与程序</h3><p>图片为原创教学插图和项目既有角色。<br>模型、音频、字体和程序全部本地运行。</p></article></div><div class="credit-actions" data-region>${button('sources', '查看完整来源与许可')}${button('export-records', '导出本次记录')}</div>`
    default: throw new Error(`Unknown slide type: ${slide.type}`)
  }
}

export function renderSlides() {
  return slides.map((slide, index) => {
    const sourceLabel = slide.source === 'S1' ? `教材 p.${slide.pages}` : slide.source === 'S2' ? '贵州题目 · 题意改写' : '模型与资料'
    return `<section class="slide ${slide.type} ${index === 0 ? 'active' : ''}" data-slide-id="${slide.id}" aria-label="${e(slide.title)}" ${index ? 'aria-hidden="true" inert' : ''}><header class="masthead"><span class="brand-lockup"><img data-asset="logo" class="course-logo" width="54" height="54" alt="" aria-hidden="true"><span class="wordmark">Physics<span>OS</span></span></span><span class="phase-label">${slide.phase === '资料' ? '课程资料' : `${slide.phase} · 声现象`}</span><span class="folio">${String(index + 1).padStart(2, '0')}</span></header>${!['cover', 'chapter'].includes(slide.type) ? `<h2 class="slide-title" data-region>${e(slide.title)}</h2>` : ''}${body(slide)}<footer class="slide-footer"><span>八年级物理 · ${lesson.title}</span><button type="button" class="source-link" data-action="sources" data-source="${slide.source}">${sourceLabel}</button></footer></section>`
  }).join('\n')
}
