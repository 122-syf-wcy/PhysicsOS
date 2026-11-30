export const variants = [
  {
    id: 'a',
    name: '纸上声学',
    description: '暖纸、深绿与宋黑搭配。大字与留白组织讲解。',
    family: '编辑式课堂',
    recommended: true,
    art: 'mascot',
    accent: '#2e4a2a',
    paper: '#efe7d4',
  },
  {
    id: 'b',
    name: '科学蓝图',
    description: '黑体、严格对齐与蓝色重点。全幅图形优先。',
    family: '理科海报',
    recommended: false,
    art: 'tuning-fork',
    accent: '#234bca',
    paper: '#fcfcfa',
  },
  {
    id: 'c',
    name: '山水之间',
    description: '山地水彩引入，知识页回到干净纸面。',
    family: '贵州人文课堂',
    recommended: false,
    art: 'landscape',
    accent: '#203e51',
    paper: '#faf5e9',
  },
]

export const notes = [
  {
    title: '声音的特性',
    text: '用这一页引入本课的三个概念：音调描述高低，响度描述强弱，音色用于辨别声音特色。当前只有三页风格样张；完整课程内容和课时不在这三页中展开。',
  },
  {
    title: '频率与音调',
    text: '先问学生“声音高”和“声音响”是否相同，再解释频率是每秒完成振动的次数，单位为赫兹。400 Hz 表示每秒振动400次。让学生预测频率增大后的音调，再手动揭示结论。',
  },
  {
    title: '同一频率状态驱动图与声音',
    text: '时间窗固定10毫秒，相对振幅固定0.7。200、400、800 Hz分别对应2、4、8个完整周期。图是同一振动量随时间的模型曲线，不是空气质点在空间中的行进路线。试听是正弦合成纯音，不是非遗录音；固定增益不代表不同频率的人耳听感响度完全相同。读图游标用5秒扫描10毫秒，表示500倍慢放，不改变试听频率。',
  },
]

export const sources = [
  {
    title: '课程内容',
    text: '沿用本课采用的人教版八年级上册“声音的特性”的基础概念。具体教学用书以学校版本为准，本样张不标称贵州省统一标准课件。',
    links: [
      ['人民教育出版社教材介绍', 'https://www.pep.com.cn/xw/zt/hd/12/xjcjs/cz/202409/t20240925_1995627.html'],
    ],
  },
  {
    title: 'PhysicsOS 角色与文化来源',
    text: '角色为项目现有生成式设计资产，服饰灵感来自贵州苗绣与苗族银饰锻制技艺的当代组合设计。不是侗族人物、特定村寨服饰复原或官方非遗联名；上游形象权利链仍以项目既有档案为准，不另行推定商业授权。',
    links: [
      ['中国非物质文化遗产网：雷山苗绣', 'https://www.ihchina.cn/art/detail/id/13989.html'],
      ['中国非物质文化遗产网：苗族银饰锻制技艺', 'https://www.ihchina.cn/art/detail/id/14331.html'],
    ],
  },
  {
    title: '本地图片与音频',
    text: '山地背景与音叉图片是此前为本课生成的原创情境插图，不是实拍、具体景点记录或实验测量。正弦音由浏览器生成，无麦克风采集，不含传统歌曲或真实乐器录音。',
    links: [],
  },
  {
    title: '设计参考',
    text: '参考 frontend-slides 的固定画布与预览工作流。A借鉴Editorial Forest，B借鉴Swiss Modern，C使用本课已有原创山地插图定制。中文字体与教学字号另外适配，不把原版英文截图充作本课内容。',
    links: [
      ['GitHub：frontend-slides', 'https://github.com/zarazhangrui/frontend-slides'],
    ],
  },
]

export function escapeHTML(value) {
  return String(value).replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character])
}

function masthead(label, page) {
  return `<header class="masthead"><span class="wordmark">Physics<span>OS</span></span><span class="masthead-topic">${label}</span><span class="folio">${page}</span></header>`
}

function footnote(text) {
  return `<footer class="slide-footer"><span>八年级物理 · 声现象</span><span>${text}</span></footer>`
}

export function slideMarkup(variant, media) {
  const coverArt = variant.id === 'a'
    ? `<div class="cover-color-field" aria-hidden="true"></div><img class="cover-mascot" src="${media.mascot}" alt="PhysicsOS课程角色，苗绣与银饰灵感的当代设计">`
    : variant.id === 'b'
      ? `<figure class="cover-photo"><img src="${media['tuning-fork']}" alt="音叉与轻质小球的原创课堂情境插图"><figcaption>音叉振动 · 情境插图</figcaption></figure>`
      : `<img class="cover-landscape" src="${media.landscape}" alt="原创贵州山地意象水彩，不指向具体景点"><div class="cover-art-wash" aria-hidden="true"></div><img class="cover-mascot" src="${media.mascot}" alt="PhysicsOS课程角色，苗绣与银饰灵感的当代设计">`
  const knowledgeDecoration = variant.id === 'c'
    ? `<div class="knowledge-landscape" aria-hidden="true"><img src="${media.landscape}" alt=""></div>`
    : ''

  return `
    <section class="slide cover active" aria-labelledby="cover-title">
      ${coverArt}
      ${masthead('物理可视化课堂', '01')}
      <div class="cover-heading">
        <p class="eyebrow">第二章　声现象</p>
        <h1 id="cover-title" data-teaching>声音的特性</h1>
        <p class="cover-subtitle" data-teaching>观察振动，解释声音的高低。</p>
      </div>
      <div class="chapter-mark" aria-hidden="true">02</div>
      <ul class="cover-topics" aria-label="本课主题"><li>音调</li><li>响度</li><li>音色</li></ul>
      ${footnote(variant.id === 'b' ? '人教版课节参考' : '角色与文化来源见资料说明')}
    </section>

    <section class="slide knowledge" aria-labelledby="knowledge-title" aria-hidden="true" inert>
      ${knowledgeDecoration}
      ${masthead('认识音调', '02')}
      <h2 class="knowledge-title" id="knowledge-title" data-teaching>音调，是声音的高低。</h2>
      <p class="knowledge-intro" data-teaching>声音的强弱称为响度，二者不同。</p>
      <section class="definition" aria-label="频率的定义">
        <p class="term-label">决定音调的量</p>
        <h3 class="term" data-teaching>频率</h3>
        <p class="definition-text" data-teaching>发声体每秒完成<br>振动的次数。</p>
      </section>
      <section class="frequency-example" aria-label="频率举例">
        <p class="unit-label">单位：赫兹（Hz）</p>
        <p class="frequency-value"><strong>400</strong><span>Hz</span></p>
        <p class="frequency-meaning" data-teaching>每秒振动 400 次</p>
      </section>
      <div class="conclusion-row">
        <button type="button" id="revealConclusion" class="slide-button reveal-button" aria-expanded="false" aria-controls="conclusion">揭示关系 <span aria-hidden="true">↗</span></button>
        <p id="conclusion" class="conclusion" aria-live="polite" hidden data-teaching>频率越高，音调越高。</p>
        <p id="prediction" class="prediction" data-teaching>频率更高，音调会怎样变化？</p>
      </div>
      ${footnote('先预测，再说明判断依据')}
    </section>

    <section class="slide laboratory" aria-labelledby="lab-title" aria-hidden="true" inert>
      ${masthead('互动观察', '03')}
      <h2 class="lab-title" id="lab-title" data-teaching>只改变频率，会听到什么？</h2>
      <p class="lab-intro" data-teaching>振幅保持不变，图线和试听使用同一频率。</p>
      <figure class="chart-area">
        <figcaption>振动的位移—时间示意图</figcaption>
        <svg id="wavePlot" viewBox="0 0 1120 460" role="group" aria-label="位移随时间变化的模型图"></svg>
        <div class="chart-bottom"><output id="plotTooltip" role="tooltip">取样 0.0 ms　相对位移 0.00</output><button type="button" class="text-button" id="dataOpen">查看数据</button></div>
        <div class="scan-controls"><button type="button" class="text-button" id="scanToggle" aria-pressed="false">播放读图游标</button><span id="scanDescription">5秒扫描10毫秒，500倍慢放</span></div>
      </figure>
      <section class="lab-controls" aria-label="实验参数">
        <label for="frequency" class="frequency-label">频率</label>
        <div class="live-frequency"><output id="frequencyOutput" for="frequency">400</output><span>Hz</span></div>
        <input id="frequency" type="range" min="200" max="800" step="50" value="400" aria-describedby="cycleCount">
        <div class="frequency-presets" role="group" aria-label="频率预设"><button type="button" data-frequency="200" aria-pressed="false">200</button><button type="button" data-frequency="400" aria-pressed="true">400</button><button type="button" data-frequency="800" aria-pressed="false">800 Hz</button></div>
        <p id="cycleCount" class="cycle-count">10 ms 内：4 个周期</p>
        <div class="sound-controls"><button type="button" id="playSound" class="slide-button primary">试听纯音</button><button type="button" id="stopSound" class="slide-button" disabled>停止</button><button type="button" id="resetExperiment" class="text-button">复位</button></div>
        <p id="audioStatus" class="audio-status" role="status">试听前请调低设备音量。</p>
      </section>
      ${footnote('合成纯音与模型曲线，非实测数据')}
    </section>`
}
