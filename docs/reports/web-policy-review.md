# Web 隐私政策与使用条款：发布前审阅

中英审阅稿位于 [auth-legal-drafts.ts](../../packages/product-ui/src/client/auth-legal-drafts.ts)，只覆盖 Web 登录、学习和教学功能及独立官网反馈，不代表现行政策，也未给出正式生效日期。

## 候选构建与发布边界

在隔离候选构建目录中，用已准备好的 Web builder 执行：

```sh
pnpm --filter @physicsos/web build --mode auth-policy-review
```

只有 Vite 生产型构建（`import.meta.env.PROD` 为真）显式采用 `auth-policy-review` 模式才会展示草稿。默认 `vite build` 不启用；URL、浏览器存储、账号权限和服务器运行时环境变量都不能切换。不要把审阅产物转为正式站产物。发布常规 UI 改动时，使用默认模式重新构建，并核对产物无草稿正文、页脚和注册入口仍显示原有说明。

在审阅构建中，登录页脚的两个入口和注册页「阅读服务条款」继续使用同一个原生弹窗。草稿有常驻未生效标识；条款弹窗单独保留现行注册说明。注册复选框文案、必填检查、提交载荷、账号及学校权限均不变；打开、阅读或关闭草稿不会触发同意。现有复选框也不等于服务端保存了带版本的同意，不在本轮加入该机制。

## 文案可据以核对的功能

下列是仓库中的功能证据，不代表核验了正式站的运营配置或对外承诺：

| 主题 | 核对位置 |
| --- | --- |
| 学校、账户审核、会话 Cookie、找回、管理权限与审计 | [AuthGate](../../packages/product-ui/src/client/AuthGate.tsx)、[身份路由](../../services/api/src/physicsos_api/identity/routes.py) |
| 浏览器本地偏好、用户隔离存储、编辑缓存和学习统计 | [Web 组装](../../apps/web/src/product-runtime.ts)、[账号存储](../../packages/product-ui/src/client/auth-store.ts)、[学习记录路由](../../services/api/src/physicsos_api/teaching/learning.py) |
| 对话与上传、AI 及启用时的联网检索 | [对话 API](../../services/api/src/physicsos_api/api/routes.py)、[Agent 工作流](../../services/api/src/physicsos_api/agent/workflows.py)、[检索服务](../../services/api/src/physicsos_api/agent/search.py) |
| 校内课件可见性及公开实验目录 | [课件路由](../../services/api/src/physicsos_api/teaching/courseware.py)、[实验包路由](../../services/api/src/physicsos_api/experiments/packages.py) |
| 反馈及截图查看和独立公开展示配置 | [官网反馈与管理路由](../../services/api/src/physicsos_api/ops/notice_website.py) |

## 发布方须确认

- 责任主体的法定名称和适用范围、联系方式，平台与学校各自承担的职责，以及适用的处理目的、依据和单独告知或授权情形。
- 个人信息请求的正式安全渠道、身份核验、转交与响应流程，以及查阅、更正、复制和删除如何落到实际记录、附件和备份。官网通用反馈仅用于一般联络或请求安全回访，不能替代专门渠道，也不能要求在其中提交敏感材料。
- 按账号、会话、学习、对话、附件、审核、日志、官网反馈和备份等分类，确认实际保存期限或确定标准、删除及例外；不要由登录 Cookie 的技术时效推断其他数据的保存期限。
- 确认实际启用的模型、检索、邮件、存储等服务和接收数据的范围，核对处理地点、可能的委托或跨境处理、第三方留存和训练用途。草稿不保证处理地点、不训练、不传输或任何具体供应商政策。
- 确认未成年人的适用条件、监护与学校授权流程及异常处理；确认用户材料、公共目录和 AI 产物适用的许可和署名安排，不从现有代码推定权利转让或通用许可。
- 确认两种语言的最终文本、版本及生效日期、变更告知方式和发布入口。如果需要新增或记录版本化同意，另行批准设计和服务端变更；不要把现有登录或复选框重新解释为对新条款的同意。

## 验收钩子

```sh
pnpm --filter @physicsos/web test tests/auth-welcome.spec.tsx
```

- 页面布局：`[data-physicsos-auth-gate]` 下面的 `[data-auth-scroll]` 与 `[data-auth-water-backdrop]` 为兄弟节点。`#startup` 完全退场后才挂载登录水纹；成功渲染才有 `[data-water-active]`。登录与退出后的当前页面各至多有一张 `canvas[data-workspace-water]`。检查 `physicsos.dynamicBackground=false`、减少动态或透明度、强制色、WebGL 不可用时保持原实色并可操作。
- 桌面及 320–390px：检查表单和页脚可独立滚动，画布不随滚动位移或阻挡输入，页脚入口无横向溢出，插画仍位于原布局。核对找回、注册及角色帮助未退化。
- 候选弹窗：在隔离浏览器环境将 `physicsos.language` 分别设为 `zh` 和 `en` 后重载。使用 `dialog[data-auth-legal-draft="privacy"]` 和 `dialog[data-auth-legal-draft="terms"]` 定位。用键盘进入 `[data-auth-legal-scroll]`，滚到末段并确认关闭按钮一直可用。检查 Tab 不进入后方页面、Esc 和关闭按钮恢复原触发点、注册勾选状态不变。真实浏览器截图和隔离 API 验收须和 DOM 单测分开核对。
