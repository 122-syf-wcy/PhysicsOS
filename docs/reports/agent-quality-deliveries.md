# 教学助教分批交付记录

## 基线和盲评

- 基线提交 `a7bb8c2e27ff7ca4528ff67eee48decdd9d2a1e8` 加未提交工作树；只读源码快照 `253436e07d7af5e2121ccba8ba1d532772ac414b47a7f606ef38598486e18170`。工作树并不等于该 Git 提交。
- [盲评冻结清单](../../tests/agent/blind-v1/freeze.json)：24 个配对任务、独立评委答案、原版 PNG/PDF、预注册评分协议。`node tests/agent/blind-v1/verify.mjs` 可离线核验。生产程序不能读取盲评目录。尚未开展付费对照，不能以回归测试代称教学胜率。
- 本机独立开发快照放在 `dist/agent-quality-v1/{阶段}/`，包含关键运行源码与 manifest；不包含凭据、依赖缓存、生产数据或完整环境，非正式发布镜像。

## P0：核验与执行分离

- 交付源码摘要 `a892a7f926b70ae90d80e3fcdeacd31ba763bcfee79a513ed8b1a25915dc80a4`。P0 不依赖题目账本或 P2 的模型/用量配置。
- [三个冻结公开回归](../../services/api/tests/test_answer_quality_p0.py) 在改造前隔离镜像中均因业务断言失败：错值 12 m/s² 未纠正，超时显示 done，无关的光学出处显示 supported。旧快照报告 SHA-256 `f4082a57a9d07085b0d68ba41cc44830f0fee0e9ef234bb8d8c37f6159d5f065`。
- 主助教仅对与原题、场景版本、验证证据对应的数量和单位声明核验。冲突时明确替换草稿；无据、超时或来源失效时不冒称通过。引用证据与物理核验独立：只有受权且能与具体主张绑定的来源可获得支持标签，部分支持不升级为整答支持。保守直接引文匹配不是通用语义蕴含检测。
- 已有浏览器/作品就绪的验证闸门继续独立工作。旧 `passed:true`、缺明细或其他运行的 trace 不能证明当前答复已核验。
- 同字节三例：服务器 GREEN `3 passed`，JUnit SHA-256 `ab74961df01735249a7c782b352f580b2237e3b63e21fdb3630d2099b248c0cd`。服务器独立核心 `85 passed`，JUnit `fb42f9bd71173c45cf890ec107ceb304a1fef1a11625442b691b4c0a174f8b7a`；网页开发检查 68 passed，包含实际挂载正文与 Trace 的状态测试。以上均未支出外部模型费用。

## P1：题目版本与课堂作品

- 已封存 P1 `db2bf9c4d54849b02fc10a5bb8bad38996d7fc5b64ded5f5d521b26f84f80453`。题图、选定 PDF 页和教师确认题面绑定至具体版本。修订使旧答案与作品成为历史版本；切换焦点不等于修订或撤权。动画探索不写回原题。
- 原候选的无摩擦斜面在 45° 探索档产生约 `2.66e-15 N` 的求解残差，严格验收拒绝作品。独立复验使用 P1 冻结源码，只叠加 `p1-candidate-2` 中的[斜面求解器](../../packages/engine-mechanics/src/solvers/incline-motion.ts)及[对应回归](../../packages/engine-mechanics/tests/incline-sliding.test.ts)；没有引入该候选里随后完成的 P2 路由或计量改动，也没有放宽物理验收。
- 本次复验使用服务器隔离 Docker 中的真实 Compute bundle `928f6f1a5a607abe53256e2ead2a204ce309226e056b6e9421563c751b480ff1`，作者 HTTP 使用离线替身，发布浏览器回执走合约夹具。[课堂旅程](../../services/api/tests/test_problem_visual_journey.py)导出作品后，桌面及手机 Chromium 使用原样 GET 回执复验。原题第 3 版为 60°、3 kg、无摩擦；两端加速度读数都经历 `8.487 → 4.9 → 8.487 m/s²`，恢复后重新验证像素、读数和时间游标。回执 SHA-256 `8f98b3dacec0a22ec3b3ac4816d1090a6c8a7f1acbb526cb785bf1256b66963d`，规范课件 SHA-256 `f596938f4dca672e1563c2a7b9b3b362dc9457b2d197a2696b597a039db84d05`；回放报告和截图保存在本机 `dist/agent-quality-v1/p1/evidence-20261127/`。这不是实际供应商或独立发布浏览器验证器联调。
- 同目录保留服务器初轮 `p1.xml`、真实 bundle 重试 `p1-bundled.xml` 与 PDF 补跑 `p1-pdf.xml`。补齐 PDFium 后，选页多轮及逐附件隔离两个用例均通过（JUnit `135938a465763f31faff33feee1d6a93db0db668ec1431890f305ff3aa966d32`）。冻结 P1 的修订后禁止重试用例在两次服务器运行返回 `VISUAL_OUTCOME_UNKNOWN`，而同一份冻结源码在开发机为 `1 passed`；错误码差异尚未定位，不能称 P1 完整服务器套件全绿。本次未运行 PostgreSQL 特例。

## P2：模型路由、预算与用量

- 单独封存 P2 `0230a92acc5c9e58ad7f1ea5669853fa3951e17e41354e3d3c0a97893d93e4af`。路由按渠道声明的角色、视觉/工具能力和推理档筛选。Trace 区分请求档、下传档与上游回报模型；用量以每次实际请求的回执为准，未上报输入、输出或费用保持未知。
- [真实 Gateway 和 worker 回归](../../services/api/tests/test_model_attempt_metering.py)只替换 HTTP 传输，覆盖 429 切换后各记一笔、完全缺失用量、取消保留已观察的部分用量，以及 API/worker 重启后原尝试结为 `unknown` 且不重发。恢复不会覆盖已结算记录或后台作者任务。[作者探针回归](../../services/api/tests/test_visual_author.py)验证即使应用判定探针失败，上游实际返回的用量也保留。
- 服务器同一源代码覆盖 135 项：整批 `134 passed, 1 failed`，失败的扫描 PDF 用例在完整挂入锁定 PDFium 5.15.2 后单项 `1 passed`。两份 JUnit 分别归档为 `dist/agent-quality-v1/p2/server-regression.xml`（`1c8d36f22edaf8387b6a7be0ef147ae6424ecbdd2bb74b282b5b56912b9e2c79`）及 `server-pdf-rerun.xml`（`8f7993ee581b25c9980afca2dabb59bf6e5a6e25096eb1cc45d99bee9c24b996`）。测试没有使用生产库或访问供应商网络。
- 网页开发检查 `84 passed`，类型检查及 OpenAPI/生成类型一致性检查通过。盲评冻结校验仍为 24 题；[配对计价与评分测试](../../tests/agent/quality-eval/verify.py) `9 passed`，含 144 条合成试次，证明工具链可运行，不是实际产品胜率、时延或费用结果。
- [离线盲评工具](../../tests/agent/quality-eval/cli.py)只读取已采集的试次和计量回执，不向供应商发请求。真实比较仍需隔离旧版与候选采集，按相同模型快照及预算执行，由独立教师判分后解盲。未确认付费范围，不启动真实配对调用，不据合成结果声称已追平旧版或降低成本。
