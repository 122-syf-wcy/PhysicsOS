/**
 * Pedagogical Studio Metadata & 4-Step Guided Inquiry Specs for all 76 PhysicsOS Experiments.
 */

export interface ExperimentStudioSpec {
  readonly id: string
  readonly formula: string
  readonly subtitle: string
  readonly inquirySteps: readonly [string, string, string, string]
}

const DEFAULT_STEPS: readonly [string, string, string, string] = [
  '观察三维实验装置初始结构，点击“开始”运行并读取实时监测数据。',
  '点击“记录数据”保存当前条件下的第一组基准实验数据。',
  '保持其他控制变量不变，仅调节一个核心参数再次实验并记录数据。',
  '对比多组记录数据与图像变化趋势，归纳物理量之间的定量规律。',
]

interface RawSpec {
  readonly formula: string
  readonly subtitle: string
  readonly steps?: readonly [string, string, string, string]
}

const RAW_SPECS: Readonly<Record<string, RawSpec>> = {
  // Mechanics (24)
  'simple-pendulum': {
    formula: 'T = 2π√(L / g)',
    subtitle: '3D 交互式物理仿真 · 探索摆长与周期的关系',
    steps: [
      '保持初始摆角 θ₀ ≤ 5° 且 g = 9.80 m/s² 不变，点击“开始”观察完整摆动并等待 T测 稳定。',
      '点击“+ 记录数据”保存第一组摆长与实测周期数据，对比 T测 与理论值 T₀。',
      '保持 θ₀ 与 g 不变，将摆长 L 改为 1.50 m 或 2.00 m，重新测量并再记录至少 1 组数据。',
      '观察 T²–L 散点是否贴合理论直线；再尝试将 θ₀ 调至 60° 观察大摆角非线性误差。',
    ],
  },
  'uniform-linear': {
    formula: 'x = x₀ + v·t',
    subtitle: '等时频闪标定与匀速直线运动位移规律',
    steps: [
      '点击“开始”观察滑块在水平导轨上匀速前进与等时频闪间距。',
      '记录当前速度下的位移–时间基准数据，读取 x–t 直线斜率。',
      '保持时间不变，改变初速度 v₀ 并重新运行、记录第二组数据。',
      '对比两组速度与斜率数值，验证匀速直线运动位移与时间成正比。',
    ],
  },
  'average-speed': {
    formula: 'v̄ = Δs / Δt',
    subtitle: '分段路程计时与平均速度测量实验',
  },
  'uniform-acceleration': {
    formula: 'x = v₀t + ½at²',
    subtitle: '匀变速直线运动位移与速度–时间规律探究',
    steps: [
      '点击“开始”观察小车在恒定加速度下的运动与频闪点间距增大。',
      '记录当前加速度 a 下的末速度与位移作为第一组基准数据。',
      '保持初速度 v₀ 不变，增大加速度 a 再次运行并记录第二组数据。',
      '对比 v–t 图像斜率与加速度，验证 Δv = aΔt 与位移公式。',
    ],
  },
  'projectile-horizontal': {
    formula: 'x = v₀t,  y = ½gt²',
    subtitle: '高台平抛运动分运动独立性与落点规律',
    steps: [
      '点击“开始”观察小球水平发射后的三维抛物线轨迹与速度矢量分解。',
      '记录当前初速度与高度下的落地时间与水平射程作为基准数据。',
      '保持抛出高度不变，改变水平初速度 v₀，观察落地时间是否变化并记录数据。',
      '验证落地时间仅由高度决定，水平射程与初速度成正比。',
    ],
  },
  'projectile-oblique': {
    formula: 'R = v₀²sin(2θ) / g',
    subtitle: '三维斜抛发射角、最大高度与水平射程探究',
    steps: [
      '点击“开始”发射炮弹，观察最高点速度方向与完整抛物线轨迹。',
      '记录当前发射角对应的射程 R 与最大高度 H。',
      '保持初速度 v₀ 不变，依次调整发射角至 30°、45°、60° 并记录对比。',
      '验证 45° 时水平射程最大，且互余角度（30° 与 60°）射程相等。',
    ],
  },
  'newton-second-law': {
    formula: 'F合 = m·a',
    subtitle: '控制变量法探究加速度与合外力、质量的关系',
    steps: [
      '保持小车质量 m 不变，运行实验观察拉动加速度并记录第一组 (F, a) 数据。',
      '增大拉力 F 保持 m 不变，再次记录数据，验证 a 与 F 成正比。',
      '保持拉力 F 不变，增大小车质量 m 再次测量加速度并记录。',
      '归纳 F = ma 定量规律，分析质量对惯性大小的决定作用。',
    ],
  },
  'incline': {
    formula: 'a = g(sinθ − μcosθ)',
    subtitle: '斜面倾角、重力分力与滑块加速度分析',
  },
  'mechanical-energy': {
    formula: 'E = Eₚ + Eₖ = mgh + ½mv²',
    subtitle: '三维斜面滑行与重力势能–动能–热能转化柱监测',
  },
  'ramp-friction': {
    formula: 'f = μmg·cosθ',
    subtitle: '斜面上静摩擦与滑动摩擦的临界倾角探究',
  },
  'lever-balance': {
    formula: 'F₁L₁ = F₂L₂',
    subtitle: '刀口支点杠杆平衡条件与力矩定量测量',
    steps: [
      '观察左侧与右侧钩码质量与力臂，读取实时倾斜角与力矩读数。',
      '记录当前力与力臂乘积作为基准数据。',
      '改变一侧质量或力臂长度，调节另一侧使杠杆重新恢复水平平衡并记录。',
      '比较 F₁L₁ 与 F₂L₂，验证杠杆平衡条件。',
    ],
  },
  'collision-elastic': {
    formula: 'm₁v₁ + m₂v₂ = m₁v₁′ + m₂v₂′',
    subtitle: '双轨完全弹性碰撞动量守恒与机械能守恒验证',
  },
  'collision-inelastic': {
    formula: 'e = (v₂′ − v₁′) / (v₁ − v₂)',
    subtitle: '非弹性碰撞恢复系数与动能损失分析',
  },
  'collision-perfectly-inelastic': {
    formula: 'm₁v₁ + m₂v₂ = (m₁ + m₂)v共',
    subtitle: '完全非弹性碰撞共速运动与最大动能损失',
  },
  'vt-area': {
    formula: 'x = ∫ v(t) dt',
    subtitle: '速度–时间图像面积与质点位移的几何对应',
  },
  'force-composition': {
    formula: 'F = √(F₁² + F₂² + 2F₁F₂cosθ)',
    subtitle: '360° 力盘平行四边形定则与合力合成验证',
  },
  'concurrent-equilibrium': {
    formula: 'ΣFₓ = 0,  ΣFᵧ = 0',
    subtitle: '共点力三力平衡与正交分解矢量闭环',
  },
  'dynamic-eq-baffle': {
    formula: 'N₁ = mg·sin(θ+β)/sinβ,  N₂ = mg·sinθ/sinβ',
    subtitle: '斜面与铰链挡板缓慢转动 · 矢量三角形图解法',
    steps: [
      '点击「开始实验」缓慢放平挡板，对照右侧闭合力三角形观察 N₁ 与 N₂ 箭头的长短变化。',
      '暂停在 β = 90°（挡板垂直斜面）处并点击「记录数据」，验证 N₂ 达到最小值 mg·sinθ。',
      '继续增大 β 至 120° 再次记录，确认 N₁ 单调减小而 N₂ 越过极小值后重新增大。',
      '调整斜面倾角 θ，探究斜面更陡时最小挡板弹力 N₂min 如何变化。',
    ],
  },
  'dynamic-eq-rope-rotate': {
    formula: 'T_A = mg·sinα/sin(θ+α),  F = mg·sinθ/sin(θ+α)',
    subtitle: '一恒一定一变 · 轻绳拉球旋转与最小拉力条件',
    steps: [
      '点击「开始实验」使拉力 F 从斜向下缓慢转至斜向上，同步观察右侧力三角形动态变化。',
      '停在两绳垂直位置（α = 90° − θ）并记录数据，验证最小拉力 F_min = mg·sinθ。',
      '分别在 α > 90° − θ 与 α < 90° − θ 处记录对比，归纳「T_A 一直减小、F 先减后增」规律。',
      '改变定绳 OA 倾角 θ 并重复测量，总结最小拉力出现角度与 θ 的互补关系。',
    ],
  },
  'dynamic-eq-live-knot': {
    formula: 'sinθ = d / L,  T₁ = T₂ = mg / (2cosθ)',
    subtitle: '晾衣绳活结光滑挂钩 · 等张力与高度无关性探究',
    steps: [
      '保持两杆间距 d 与绳长 L 不变，拖动「右端 B 高度差 h」或点击开始，观察挂钩移动但力三角形纹丝不动。',
      '在多个不同高差 h 下记录数据，验证绳张力 T 与半顶角 θ 严格与 h 无关。',
      '把自动演示变量切为「水平移右杆 d」并增大 d，观察拉力 T 随 d 逼近 L 时的急剧攀升。',
      '对比「调高度 h」与「调杆距 d」两组数据，理解「绳子永远拉不直」的力学本质。',
    ],
  },
  'dynamic-eq-similar-triangle': {
    formula: 'G / (R + H) = N / R = T / l',
    subtitle: '光滑半球面与定滑轮 · 几何 △OAB 与力三角形相似',
    steps: [
      '观察左侧光滑半球内金色几何三角形 △OAB 与右侧相似力三角形的三边对应关系。',
      '点击「开始实验」缓慢上拉小球（极角 φ 减小），核对支持力 N 的数值曲线是否为水平直线。',
      '在 φ = 70°、45°、20° 处分别记录数据，验证 N 严格恒定而拉力 T 随绳长 l 缩短单调减小。',
      '保持 R 不变增大滑轮高度 H，验证支持力 N = mgR/(R+H) 随之减小。',
    ],
  },
  'dynamic-eq-aux-circle': {
    formula: 'T₁/sinφ₂ = T₂/sinφ₁ = mg/sinγ = 2R圆',
    subtitle: '两绳恒定夹角同步转动 · 拉密定理与外接辅助圆',
    steps: [
      '保持两绳钝角夹角 γ = 120° 点击「开始实验」，观察右侧力三角形顶点沿金色辅助圆圆周运动。',
      '留意某根绳拉力转至水平/90° 位置（恰成辅助圆直径）并记录数据，验证极大值 mg/sinγ。',
      '继续转动记录多组 φ₁ 对应的 T₁、T₂，对照图表理解钝角条件下「先增大后减小」的特征。',
      '把恒定夹角 γ 改为 75°（锐角）重新运行，对比钝角与锐角下辅助圆内弦长的增减差异。',
    ],
  },
  'apparent-weight': {
    formula: 'F_N = m(g + a)',
    subtitle: '透明电梯超重、失重与完全失重称重实验',
  },
  'chase-meeting': {
    formula: 'x₁(t) = x₂(t)',
    subtitle: '双车同向追及相遇临界条件与间距极值',
  },
  'hooke-law': {
    formula: 'F = k·Δx',
    subtitle: '螺旋弹簧伸长量与弹力正比关系测量',
  },
  'spring-oscillator': {
    formula: 'T = 2π√(m / k)',
    subtitle: '水平/竖直弹簧振子简谐运动回复力与周期',
  },
  'circular-orbit': {
    formula: 'GMm / r² = mv² / r',
    subtitle: '万有引力提供向心力与卫星轨道周期规律',
  },
  'friction-static': {
    formula: 'f静 ≤ f_max = μₛN',
    subtitle: '水平面静摩擦力随拉力自适应增大与最大静摩擦',
  },
  'friction-mu': {
    formula: 'f滑 = μₖN',
    subtitle: '滑动摩擦力与正压力及动摩擦因数的定量测量',
  },

  // Optics (6)
  'pinhole': {
    formula: 'h′ / h = v / u',
    subtitle: '光沿直线传播与小孔倒立实像放大率验证',
  },
  'total-reflection': {
    formula: 'sin C = n₂ / n₁',
    subtitle: '半圆柱玻璃砖折射与全反射临界角测量',
    steps: [
      '观察半圆柱玻璃砖内激光入射角、反射光线与折射光线路径。',
      '记录小入射角时的入射角与折射角基准数据。',
      '逐步增大入射角接近临界角 C，观察折射光强变弱直至消失并记录。',
      '对比 sin C 与 n₂/n₁，归纳光从光密介质射向光疏介质的全反射条件。',
    ],
  },
  'plane-mirror': {
    formula: 'v = −u,  h′ = h',
    subtitle: '平面镜等大正立虚像与物像对称规律',
  },
  'convex-lens': {
    formula: '1 / f = 1 / u + 1 / v',
    subtitle: '三维光具座凸透镜成像规律与实虚像分界探索',
    steps: [
      '在 u > 2f 区域观察倒立缩小实像（照相机模型）并记录 (u, v) 数据。',
      '调节物距至 u = 2f 与 f < u < 2f，观察像距与像高变化并记录。',
      '继续减小物距至 u < f，观察折射光线发散及正立放大虚像（放大镜）。',
      '验证高斯透镜公式 1/u + 1/v = 1/f，总结“一倍焦距分虚实，二倍焦距分大小”。',
    ],
  },
  'concave-mirror': {
    formula: '1 / f = 1 / u + 1 / v',
    subtitle: '凹面镜会聚光路与球面反射成像规律',
  },
  'convex-mirror': {
    formula: '1 / f = 1 / u + 1 / v  (f < 0)',
    subtitle: '凸面镜发散视野与正立缩小虚像特性',
  },

  // Acoustics (2)
  'echo-ranging': {
    formula: 'd = v·t / 2',
    subtitle: '声波脉冲往返计时与回声测距原理',
  },
  'noise': {
    formula: 'ΔL = −20lg(r₂/r₁) − ΔL屏',
    subtitle: '距离衰减（−6 dB/倍距）与隔声屏障降噪实验',
  },

  // Wave (7)
  'wave-travelling': {
    formula: 'v = λ·f = λ / T',
    subtitle: '三维横波传播、质点上下振动与波形平移关系',
  },
  'wave-interference': {
    formula: 'Δr = kλ (加强)  |  (k + ½)λ (减弱)',
    subtitle: '三维水波槽双相干波源波程差与干涉条纹判定',
  },
  'wave-standing': {
    formula: 'L = n·(λ / 2)',
    subtitle: '驻波波节、波腹驻定分布与包络线振动规律',
  },
  'wave-longitudinal': {
    formula: 'v = λ·f',
    subtitle: '弹簧圈纵波疏密相间传播与质点平衡位置振动',
  },
  'wave-reflection-refraction': {
    formula: 'sinθ₁ / sinθ₂ = v₁ / v₂',
    subtitle: '波在界面上的反射规律与波速变化引起的折射',
  },
  'wave-diffraction': {
    formula: 'a·sinθ = kλ',
    subtitle: '单缝宽度与波长比值对明显衍射条纹宽度的影响',
  },
  'wave-doppler': {
    formula: 'f′ = f · (v ± v观) / (v ∓ v源)',
    subtitle: '波源运动引发的波前挤压与多普勒频移现象',
  },

  // Fluid (4)
  'buoyancy': {
    formula: 'F浮 = ρ液·g·V排 = G − F拉',
    subtitle: '称重法与三维透明烧杯探究阿基米德浮力原理',
    steps: [
      '点击“开始”缓慢下放金属块，观察弹簧测力计示数随浸入深度的变化。',
      '记录完全浸没前与完全浸没后的示数与排开液体体积数据。',
      '改变液体密度（如切换盐水）或物块体积再次实验并记录数据。',
      '验证浸没后浮力与深度无关，仅由液体密度与排开体积共同决定。',
    ],
  },
  'solid-pressure': {
    formula: 'p = F / S',
    subtitle: '对比压力与受力面积对固体压强的独立影响',
  },
  'liquid-pressure': {
    formula: 'p = ρ·g·h',
    subtitle: '双液槽压强计探究液体压强与深度、密度的关系',
  },
  'atmospheric-pressure': {
    formula: 'p₀ = ρ汞·g·h  (760 mmHg)',
    subtitle: '托里拆利水银柱测大气压与马德堡半球拉力实验',
  },

  // Thermal (4)
  'thermometer': {
    formula: 't = 100 · (h − h₀) / (h₁₀₀ − h₀)',
    subtitle: '液体热胀冷缩与冰水/沸水两固定点定标原理',
  },
  'crystal-melting': {
    formula: 'Q = c·m·ΔT  |  Q熔 = L·m',
    subtitle: '晶体吸热熔化恒温平台与固液共存相变监测',
  },
  'boiling-water': {
    formula: 'Q = c·m·ΔT  (沸腾温度恒定)',
    subtitle: '水的沸腾气泡动力学与沸点随压强变化规律',
  },
  'heat-capacity-comparison': {
    formula: 'ΔT = Q / (c·m)',
    subtitle: '同功率双杯对比水与煤油的比热容吸热升温曲线',
  },

  // Electric (4)
  'point-charge': {
    formula: 'E = kQ / r²',
    subtitle: '点电荷三维电场线辐射分布与平方反比场强',
  },
  'multi-point-charge': {
    formula: 'E = ΣEᵢ,  φ = ΣkQᵢ / rᵢ',
    subtitle: '等量同种/异种电荷电场叠加与等势面空间分布',
  },
  'uniform-electric': {
    formula: 'F = qE,  a = qE / m',
    subtitle: '带电粒子在匀强电场中的类平抛偏转动力学',
  },
  'parallel-plate': {
    formula: 'E = U / d,  y = qUL² / (2mdv₀²)',
    subtitle: '平行板电容器极板偏转位移与偏转角定量实验',
  },

  // Magnetic (5)
  'straight-wire-field': {
    formula: 'B = μ₀I / (2πr)',
    subtitle: '通电直导线安培定则与同心圆磁感线分布',
  },
  'solenoid-field': {
    formula: 'B = μ₀(N / L)I',
    subtitle: '通电螺线管内部匀强磁场与 N/S 极安培定则判定',
  },
  'electromagnet': {
    formula: 'B = μᵣμ₀(N / L)I',
    subtitle: '插入铁芯磁导率增强效应与电磁铁吸力测量',
  },
  'motor': {
    formula: 'τ = N·B·I·S·cosθ',
    subtitle: '直流电动机安培力偶矩、换向器与平衡位置分析',
  },
  'magnetic-circular': {
    formula: 'r = mv / (qB),  T = 2πm / (qB)',
    subtitle: '洛伦兹力提供向心力与匀强磁场匀速圆周运动',
  },

  // Circuit (8)
  'series-circuit': {
    formula: 'I = I₁ = I₂,  U = U₁ + U₂',
    subtitle: '三维串联电路分压规律与实时电流流向动态演示',
  },
  'parallel-circuit': {
    formula: 'U = U₁ = U₂,  I = I₁ + I₂',
    subtitle: '三维并联电路分流规律与等效电阻减小验证',
  },
  'mixed-circuit': {
    formula: 'R总 = R串 + (R₁∥R₂)',
    subtitle: '串并联混联网络支路电流与节点电压定量分析',
  },
  'short-circuit': {
    formula: 'I短路 = E / r',
    subtitle: '局部短路与电源短路电流激增安全警示实验',
  },
  'rheostat-circuit': {
    formula: 'I = E / (R滑 + R定 + r)',
    subtitle: '滑动变阻器金属滑片连续调压与限流分压规律',
  },
  'va-resistance': {
    formula: 'R = U / I',
    subtitle: '伏安法测未知电阻与 U–I 特性曲线线性拟合',
  },
  'bulb-power': {
    formula: 'P = U·I',
    subtitle: '小灯泡额定电功率测量与灯丝实时发光亮度关联',
  },
  'emf-measurement': {
    formula: 'U = E − I·r',
    subtitle: '测电源电动势 E 与内阻 r（路端电压 U–I 截距与斜率）',
  },

  // Composite (6)
  'velocity-selector': {
    formula: 'qE = qvB  ⇒  v = E / B',
    subtitle: '正交电磁场速度选择器直线通过临界条件',
  },
  'mass-spectrometer': {
    formula: 'q / m = 2U / (B²r²)',
    subtitle: '加速区 + 速度选择 + 磁偏转质谱仪荷质比分辨',
  },
  'composite-eb': {
    formula: 'F = q(E + v × B)',
    subtitle: '正交电磁复合场洛伦兹力与电场力耦合轨迹',
  },
  'composite-ebg': {
    formula: 'F = mg + qE + qv × B',
    subtitle: '重力、电场与磁场三场复合平衡与摆线运动',
  },
  'multi-region-field': {
    formula: '分段边界衔接轨迹求解',
    subtitle: '多分区组合场（加速/无场/磁偏转）衔接轨道',
  },
  'cyclotron': {
    formula: 'f = qB / (2πm)',
    subtitle: '双铜质 D 形盒回旋加速器等时加速与螺旋轨迹',
  },

  // Induction (5)
  'induction-bar-motion': {
    formula: 'E = B·L·v,  I = BLv / R',
    subtitle: '导体棒切割磁感线感生电动势与安培阻尼定律',
  },
  'transformer': {
    formula: 'U₁ / U₂ = n₁ / n₂,  P₁ = P₂',
    subtitle: '硅钢片闭合铁芯理想变压器匝数比与变压变流规律',
  },
  'induction-double-bar-momentum': {
    formula: 'm₁v₁ + m₂v₂ = (m₁ + m₂)v共',
    subtitle: '光滑双杆导轨电磁耦合系统动量守恒与共速焦耳热',
  },
  'induction-double-bar-force': {
    formula: 'F安 = B²L²Δv / R总',
    subtitle: '外力拉动双杆导轨稳定速度差与能量分配关系',
  },
  'induction-flux-change': {
    formula: 'E = N |ΔΦ / Δt|',
    subtitle: '法拉第电磁感应定律与楞次定律感生电流方向',
  },

  // Modern (1)
  'photoelectric-effect': {
    formula: 'Eₖ,max = hν − W₀ = eU截',
    subtitle: '爱因斯坦光电效应方程、截止频率与遏止电压测定',
    steps: [
      '观察真空光电管内入射单色光束与阴极板光电子逸出状态。',
      '增大入射光频率高于金属截止频率 ν₀，记录最大初动能与遏止电压。',
      '保持频率不变改变光强，验证遏止电压不变而饱和光电流增大。',
      '切换不同金属阴极材料对比逸出功 W₀，验证 Eₖ,max = hν − W₀。',
    ],
  },
}

export const EXPERIMENT_STUDIO_SPECS: Readonly<Record<string, ExperimentStudioSpec>> = Object.fromEntries(
  Object.entries(RAW_SPECS).map(([id, raw]) => [
    id,
    {
      id,
      formula: raw.formula,
      subtitle: raw.subtitle,
      inquirySteps: raw.steps ?? DEFAULT_STEPS,
    },
  ]),
)

export function getExperimentStudioSpec(id: string | undefined, fallbackTitle: string): ExperimentStudioSpec {
  if (id !== undefined && EXPERIMENT_STUDIO_SPECS[id] !== undefined) {
    return EXPERIMENT_STUDIO_SPECS[id]
  }
  return {
    id: id ?? 'custom',
    formula: '3D 物理实验仿真',
    subtitle: `${fallbackTitle} · 三维交互探究工作台`,
    inquirySteps: DEFAULT_STEPS,
  }
}

export const PENDULUM_LENGTH_PRESETS = [
  { label: '0.50 m', value: 0.5 },
  { label: '1.00 m', value: 1.0 },
  { label: '1.50 m', value: 1.5 },
  { label: '2.00 m', value: 2.0 },
] as const

export const PENDULUM_ANGLE_PRESETS = [
  { label: '5° 小角', value: 5 },
  { label: '10° 临界', value: 10 },
  { label: '30° 明显', value: 30 },
  { label: '60° 大角', value: 60 },
] as const

export const PENDULUM_GRAVITY_PRESETS = [
  { label: '月球 1.62', value: 1.62 },
  { label: '火星 3.71', value: 3.71 },
  { label: '地球 9.80', value: 9.8 },
  { label: '木星 24.79', value: 24.79 },
] as const
