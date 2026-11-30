export const lesson = {
  id: 'sound-properties-guizhou-c',
  title: '声音的特性',
  subtitle: '观察振动，听懂声音的不同。',
  minutes: 44,
  edition: '人教版八年级上册 · 第二章第2节',
  design: 'C · 山水之间',
}

export const sources = [
  {
    id: 'S1',
    title: '人教版物理八年级上册 · 声音的特性',
    label: '教材正文',
    url: 'https://jymxkt.com/rht_soft_updata/jiaocai/%E7%89%A9%E7%90%86%E5%85%AB%E5%B9%B4%E7%BA%A7%E4%B8%8A%E5%86%8C-2024%E6%96%B0%E7%89%88%E6%9C%AC.pdf',
    evidence: '2026-11-16实际阅读教材镜像的封面、目录及本节正文。封面标注2024年审定，版权页未给出具体印次。印刷页37–43，对应PDF第44–50页。镜像不是出版社官方域名。',
    sha256: '466b19607c4089b1b235c14ce67b698b6b937af0f1fddb3eac2d611fc55d27eb',
    scope: '钢尺探究、频率和Hz、可听范围、振幅与响度、距离、音色、乐器与练习的知识依据。只转述知识，不复制教材页面、照片或原图。',
  },
  {
    id: 'S2',
    title: '2025年贵州省初中学业水平考试 · 理科综合物理第3题',
    label: '公开试题预览',
    url: 'https://max.book118.com/html/2025/0605/8021052103007074.shtm',
    evidence: '2026-11-16在浏览器正常阅读公开预览第1页，见“众低独高”题干及声速、音色、响度、音调四个选项。页面为第三方流通文档，不是考试主管部门官方发布。',
    scope: '课件改写题意，答案“音调”由教材知识推导；不声称已核验官方答案文件，不分发原卷。',
  },
  {
    id: 'S3',
    title: 'PhysicsOS 角色文化与使用说明',
    label: '项目既有资产',
    url: 'https://www.ihchina.cn/art/detail/id/13989.html',
    evidence: '沿用项目design-refs/guizhou-ip-2026-11-14/CULTURE-AND-USAGE.md。角色服饰灵感来自贵州苗绣与苗族银饰锻制技艺，为当代组合设计。',
    scope: '不代表侗族人物、特定村寨服饰、仪式复原、非遗传承人或官方联名。角色原始权利链继续以项目既有档案为准；文化页面本轮未重新取得，不增加名录级别或历史事实。',
  },
  {
    id: 'S4',
    title: '本课插图、数值模型与许可',
    label: '原创编排与教学模型',
    url: 'https://github.com/zarazhangrui/frontend-slides',
    evidence: '图片是为PhysicsOS生成的教学情境或既有角色，不是实拍、非遗记录或测量数据。声学曲线由明确参数计算，音频为浏览器合成。字体OFL和固定舞台代码MIT许可内嵌。',
    scope: '页面制作不等于获得第三方教材、试题、角色上游素材或非遗名称的任意商业许可。全部程序本地运行，无学生身份信息采集。',
  },
]

export const slides = [
  {
    id: 'cover', phase: '导入', seconds: 30, type: 'cover', title: '声音的特性', source: 'S1', pages: '37–43',
    notes: '本课预计44分钟，包括讲解、实物观察、互动与练习。用半分钟说明：今天研究的不是声音有没有，而是声音为什么不同。提醒先调低设备音量；所有试听均为合成音。',
  },
  {
    id: 'guizhou-question', phase: '导入', seconds: 90, type: 'question-intro', title: '“高”与“低”，指什么？', source: 'S2',
    text: '在侗族大歌的题目情境中，多人演唱低声部，少数人轮换领唱高声部。',
    question: '这里的“高”“低”，是在说声音更响吗？',
    notes: '这是贵州2025年物理第3题的题意改写，先只征集猜想，不公布答案。允许学生说“高音”“大声”等口语，板书待澄清的词。不要播放或模仿侗族大歌录音，也不要把本课合成音称为真实非遗声音。',
  },
  {
    id: 'goals', phase: '导入', seconds: 60, type: 'goals', title: '带着三个问题学习', source: 'S1', pages: '37–41',
    items: [['音调', '为什么有的声音高，有的低？'], ['响度', '为什么有的声音强，有的弱？'], ['音色', '为什么能辨别不同的声音？']],
    notes: '让学生先用自己的话描述高低、强弱和声音特色。说明本课每一部分都遵循“观察—比较—归纳—应用”，判断题必须同时说明依据。',
  },
  {
    id: 'vibration', phase: '导入', seconds: 60, type: 'image-question', title: '发声体正在振动', source: 'S1', pages: '37、40', asset: 'drum',
    text: '轻敲鼓面，观察鼓面上的少量米粒。',
    question: '小米粒的运动，帮助我们观察什么？',
    reveal: '它放大了鼓面振动的可观察效果。',
    notes: '用一分钟唤醒“声音由物体振动产生”的已有知识。可用少量米粒做课堂示意，音量保持适当。图片不是实验记录；若无器材，明确这是情境讨论，不声称刚完成了真实实验。不要把米粒跳跃高度当作本课的定量声压计。',
  },
  {
    id: 'pitch-chapter', phase: '音调', seconds: 15, type: 'chapter', title: '音调', kicker: '声音的高低', chapter: '01', source: 'S1', pages: '37–39',
    notes: '切换到第一个研究问题：声音的高低由什么决定？章节页只作过渡，不长时间停留。',
  },
  {
    id: 'ruler-prediction', phase: '音调', seconds: 90, type: 'image-question', title: '钢尺伸出长短，声音有何不同？', source: 'S1', pages: '37', asset: 'ruler',
    text: '用同一把钢尺，先伸出较长部分，再逐渐缩短。',
    question: '你预测：哪一种振动更快，音调更高？',
    reveal: '先记录预测，再用实际观察来检验。',
    notes: '对应教材第37页“想想做做”。先让学生预测，暂不替学生填写观察结果。钢尺应紧压在桌面，手指注意边缘；不用塑料软尺或尖锐破损尺替代。长度过长时可能难以听清，可继续缩短再比较。',
  },
  {
    id: 'ruler-method', phase: '音调', seconds: 90, type: 'method', title: '一次只改变一个主要条件', source: 'S1', pages: '37', asset: 'ruler',
    steps: [['保持', '同一把钢尺、相同的压紧方式。'], ['改变', '伸出桌面的长度。'], ['比较', '尽量使拨动幅度接近，观察快慢并听高低。']],
    notes: '分配操作与观察任务。重点说清控制变量：不是拿两把不同材质的尺直接比较，也不是一次大力拨动、一次轻拨。实际拨动幅度只能尽量接近，不声称手工控制已经精确相同。',
  },
  {
    id: 'ruler-record', phase: '音调', seconds: 150, type: 'observation', title: '把看到和听到的分开记录', source: 'S1', pages: '37–38',
    notes: '预留约两分半做真实观察和小组交流。先逐行选择看到的振动快慢与听到的音调，未观察的项目保持空白。记录表不会自动填入标准结果。教师最后揭示“同一把钢尺，伸出部分较短时通常振动较快、音调较高”的课堂归纳；若观察不明显，应检查压紧情况并重做。',
  },
  {
    id: 'frequency-definition', phase: '音调', seconds: 90, type: 'definition', title: '音调，是声音的高低。', source: 'S1', pages: '38',
    term: '频率', label: '描述振动快慢的量', definition: '振动次数与所用时间之比。', example: '400', unit: 'Hz', meaning: '每秒振动 400 次',
    reveal: '频率越高，音调越高。',
    notes: '对照教材第38页解释频率，不要把它说成声音传播的速度。Hz读作赫兹，1 Hz表示每秒完成一次振动。用400 Hz作本课示例，不是从插图测得的人声或尺频率。先提问，再揭示音调与频率的关系。',
  },
  {
    id: 'wave-reading', phase: '音调', seconds: 90, type: 'wave-reading', title: '读波形，先看横轴表示什么', source: 'S1', pages: '38–39',
    notes: '图中的横轴是时间，不是沿着教室行进的距离；纵轴是相对振动量。让学生找相邻两个同相位位置，例如两个相邻波峰，认出一个完整周期。比较疏密时必须保持时间窗相同。这里10 ms等于0.010 s，不要把毫秒直接当作秒参与频率计算。',
  },
  {
    id: 'pitch-lab', phase: '音调', seconds: 180, type: 'experiment', experiment: 'pitch', title: '只改变频率，会听到什么？', source: 'S1', pages: '38–39',
    subtitle: '振幅保持不变，图线和试听使用同一频率。',
    notes: '依次比较200、400、800 Hz。先预测固定10 ms内周期数，再调节并记录模型参数：应分别是2、4、8个周期。试听前调低设备音量。固定输出增益并不保证不同频率的主观响度完全相同，这里重点判断音调高低。读图游标用5秒扫描10 ms，是500倍慢放，不是声音在空气中的传播。',
  },
  {
    id: 'hearing-range', phase: '音调', seconds: 105, type: 'range', title: '振动存在，不代表一定听得到', source: 'S1', pages: '39',
    notes: '教材给出多数人能听到的频率范围约20–20 000 Hz。低于20 Hz称次声波，高于20 000 Hz称超声波。范围随人而异；这里不是听力测试，更不能加大音量去验证听不见的信号。分类示意不按频率跨度绘制比例，练习只作概念判断，不播放超声或次声。',
  },
  {
    id: 'pitch-check', phase: '音调', seconds: 90, type: 'choice', title: '“更高”还是“更响”？', source: 'S1', pages: '38–40',
    question: '只提高一个稳定声源的振动频率，主要改变声音的什么特性？',
    options: ['音调', '响度', '音色'], correct: 0,
    explanation: '音调描述声音高低，由振动频率决定。',
    notes: '要求学生不只选音调，还说出频率增大时音调升高。若学生用“更大声”解释，回到前页控制振幅的条件；不把试听设备频响导致的主观强弱差异误当作知识定义。',
  },
  {
    id: 'loudness-chapter', phase: '响度', seconds: 15, type: 'chapter', title: '响度', kicker: '声音的强弱', chapter: '02', source: 'S1', pages: '40',
    notes: '把研究问题从高低切换到强弱。提醒学生现在尽量保持同一声源和频率。',
  },
  {
    id: 'fork-method', phase: '响度', seconds: 90, type: 'method', title: '小球怎样帮助观察音叉？', source: 'S1', pages: '40', asset: 'fork',
    steps: [['轻敲', '让同一音叉发声，再轻触悬挂的小球。'], ['比较', '适当改变敲击力度，比较小球弹开的幅度。'], ['思考', '小球的运动，反映音叉振动幅度的变化。']],
    notes: '对应教材第40页音叉与乒乓球实验。使用橡皮锤，不用硬物猛击。小球是放大微小振动的观察手段，其运动还受接触情况影响，不能据此直接读出音叉振幅的毫米数或声音分贝。无器材时展示装置图并说明并未做真实测量。',
  },
  {
    id: 'amplitude-definition', phase: '响度', seconds: 90, type: 'amplitude-definition', title: '振幅，从平衡位置量起', source: 'S1', pages: '40',
    notes: '振幅描述振动的幅度，图中从平衡位置到一侧最大位移的距离记作A。强调不是从最低点量到最高点，峰峰值为2A。这个示意是相对位移，没有毫米或分贝标定；引导学生自己指出应该测量哪一段。',
  },
  {
    id: 'amplitude-lab', phase: '响度', seconds: 180, type: 'experiment', experiment: 'amplitude', title: '只改变振幅，会听到什么？', source: 'S1', pages: '40',
    subtitle: '频率固定400 Hz，改变同一模型的相对振幅。',
    notes: '依次比较相对振幅0.2、0.5、0.8，图线和合成音都按同一比例改变幅度。观察周期数不变、波形高度改变。课堂中听到的响度还受设备音量和听者位置影响，不把相对振幅换算成分贝。三个模型记录属于模拟数据，不混入钢尺实物观察记录。',
  },
  {
    id: 'distance', phase: '响度', seconds: 90, type: 'distance', title: '远近，也影响听到的响度', source: 'S1', pages: '40',
    notes: '让学生想象保持音箱与听者相对静止、换到更远的位置再听。在通常情形且其它条件相同时，离声源更远听到的响度更小。声源振动频率并未因此降低。本页是定性位置示意，不绘制未经测量的分贝或距离平方规律，也不讨论运动声源的多普勒效应。',
  },
  {
    id: 'language', phase: '响度', seconds: 90, type: 'language', title: '同一个“低”，先看语境', source: 'S1', pages: '43',
    examples: [['男低音', '描述声音的高低', '音调'], ['低声细语', '描述声音的强弱', '响度'], ['听声音辨认熟人', '辨别声音的特色', '音色']],
    notes: '借鉴教材第43页的语言辨析任务。不要给学生机械口诀“低一定是音调”。先完整读句子：男低音中的低指音调，低声细语通常指响度小。第三个例子转入音色，用熟悉情境建立新问题。',
  },
  {
    id: 'timbre-chapter', phase: '音色', seconds: 15, type: 'chapter', title: '音色', kicker: '声音的特色', chapter: '03', source: 'S1', pages: '40–41',
    notes: '抛出问题：不看见发声体，为什么还可以辨认它？',
  },
  {
    id: 'timbre-definition', phase: '音色', seconds: 75, type: 'image-question', title: '同样的音调，也有不同特色', source: 'S1', pages: '40–41', asset: 'instruments',
    text: '不同发声体的材料、结构不同，声音的音色也会不同。',
    question: '高低与强弱接近时，还能怎样辨别声音？',
    reveal: '依据音色，辨别不同的声音特色。',
    notes: '教材以同一音调的不同乐器波形作比较。这里的乐器图片仅为情境插图，不与接下来的合成音逐一配对。不要说“这条波形就是小提琴”或“这段音频就是长笛”。',
  },
  {
    id: 'timbre-lab', phase: '音色', seconds: 150, type: 'timbre-lab', title: '基频相同，波形仍可不同', source: 'S1', pages: '41',
    notes: 'A是400 Hz纯音，B是以400 Hz为基频的复合合成音，含二、三次谐波。两者的模型相对均方根值归一化，仅为了减少强弱差异对比较的干扰，不保证主观响度完全相同。学生不需要学习傅里叶公式；观察波形形状不同，并听辨特色即可。音频使用与图线相同的系数，不冒充任何真实乐器。',
  },
  {
    id: 'instrument-transfer', phase: '音色', seconds: 60, type: 'instrument-transfer', title: '把三个特性用回乐器情境', source: 'S1', pages: '41–42', asset: 'instruments',
    cases: [['其它条件相同，琴弦绷得更紧', '通常音调更高'], ['拨弦幅度变大', '通常响度更大'], ['不同乐器演奏相同音调', '仍可借音色辨别']],
    notes: '对应教材科学世界中的乐音与乐器。只作有条件的定性迁移，不用图片判断琴弦实际张力或乐器真实频率。强调三种特性可以同时存在，不是三个互斥的声源类别。',
  },
  {
    id: 'summary', phase: '迁移', seconds: 90, type: 'summary', title: '三种特性，三种判断依据', source: 'S1', pages: '38–41',
    notes: '先遮住判断依据列，让学生口述，再逐行揭示。音调看高低与频率，响度看强弱与振幅/距离，音色看声音特色与材料结构。不把真实复杂声源简化成只有一个因素。',
  },
  {
    id: 'guizhou-answer', phase: '迁移', seconds: 120, type: 'exam', title: '回到贵州题目中的“高”“低”', source: 'S2',
    question: '侗族大歌题目情境中的“低声部”“高声部”，主要对应声音的什么特性？',
    options: ['声速', '音色', '响度', '音调'], correct: 3,
    explanation: '答案：音调。“高”“低”描述音调；不是在比较声音传播快慢或强弱。',
    notes: '让学生完整说出：关键词为高声部与低声部，描述高低，对应音调。题意参考已实际阅读的贵州2025物理第3题公开预览，选项顺序一致，解释由本课知识推导；没有声称核验过官方答案文件。',
  },
  {
    id: 'compare-waves', phase: '迁移', seconds: 120, type: 'compare-waves', title: '哪两幅图适合比较同一因素？', source: 'S1', pages: '38–41',
    notes: '三个模型都使用10 ms时间窗及相同纵轴。A：200 Hz、振幅0.35；B：400 Hz、振幅0.35；C：200 Hz、振幅0.7。先让学生找控制条件：A与B用于比较频率，A与C用于比较振幅。图为原创教学模型，不是真实乐器测量图。',
  },
  {
    id: 'calculation', phase: '迁移', seconds: 90, type: 'calculation', title: '把“次数”变成“每秒次数”', source: 'S1', pages: '38、43',
    question: '某物体做稳定的周期性振动，2 s 内完成800次。它的频率是多少？',
    reveal: '800 ÷ 2 = 400 Hz',
    notes: '这是根据频率定义编写的原创练习，不标作贵州原题。写清f=N/t，单位是赫兹。400 Hz属于教材给出的多数人可听频率范围，但“在范围内”不等于无论距离、强弱与介质如何都必然听得到。',
  },
  {
    id: 'quiz', phase: '检核', seconds: 120, type: 'quiz', title: '独立判断，再说出依据', source: 'S1', pages: '38–43',
    questions: [
      { id: 'volume', text: '把同一音箱的音量调低，主要改变什么？', options: ['音调', '响度', '音色'], correct: 1, explanation: '声音的强弱改变，属于响度。' },
      { id: 'recognition', text: '不看画面，也能分辨熟悉的人声，主要依据什么？', options: ['音调', '响度', '音色'], correct: 2, explanation: '辨别声音特色，主要依据音色。' },
    ],
    notes: '给学生约一分钟独立判断，再讲评。界面分别显示已答和答对数量，不把错误作答当作未作答，也不上传任何记录。允许修改选择；讲评以理由为重点。',
  },
  {
    id: 'exit', phase: '检核', seconds: 60, type: 'exit', title: '一分钟，带走三个对应', source: 'S1', pages: '38–41',
    notes: '让学生口头或在纸上完成：高低—音调，强弱—响度，特色—音色。页面可由教师选择对应项并检查。此处不是学生考试系统，不采集身份、成绩或录音。',
  },
  {
    id: 'homework', phase: '收束', seconds: 45, type: 'homework', title: '让生活中的声音，成为观察对象', source: 'S1', pages: '43',
    tasks: ['找两种日常声音，描述它们的一种差别。', '写清你判断的是音调、响度还是音色。', '用观察到的现象说明理由，不需要录音。'],
    notes: '布置轻量的课后观察，不要求购买器材、收集个人声音或在网上上传录音。需要继续探究的学生可在教师指导下观察一种乐器，避免硬敲玻璃和大音量听音。',
  },
  {
    id: 'credits', phase: '资料', seconds: 0, type: 'credits', title: '课程依据与使用说明', source: 'S1', pages: '37–43',
    notes: '这是课后资料页，不额外计入44分钟。完整字体、代码许可、图片来源和模型说明可在右上角资料面板查看。引用不等于获得教材、试题或角色上游素材的任意商业许可。',
  },
]

export const experimentDefaults = {
  pitch: { frequency: 400, amplitude: 0.7, kind: 'pure' },
  amplitude: { frequency: 400, amplitude: 0.4, kind: 'pure' },
  timbre: { frequency: 400, amplitude: 0.62, kind: 'compound' },
}

export function escapeHTML(value) {
  return String(value).replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character])
}

export function timeLabel(seconds) {
  if (!seconds) return '课后查阅'
  const minutes = Math.floor(seconds / 60)
  const remainder = seconds % 60
  return `${minutes ? `${minutes}分` : ''}${remainder ? `${remainder}秒` : ''}`
}

const total = slides.reduce((sum, slide) => sum + slide.seconds, 0)
if (total !== lesson.minutes * 60) throw new Error(`Lesson timing is ${total}s, expected ${lesson.minutes * 60}s`)
