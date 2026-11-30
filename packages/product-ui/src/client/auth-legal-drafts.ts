/** Candidate-only copy. Publication requires the factual checks in docs/reports/web-policy-review.md. */
export type AuthLegalLanguage = 'zh' | 'en'
type AuthLegalPanel = 'privacy' | 'terms'

interface LegalSection {
  readonly heading: string
  readonly paragraphs: readonly string[]
  readonly officialSiteLink?: string
}

interface LegalDocument {
  readonly title: string
  readonly sections: readonly LegalSection[]
}

interface LocalizedDrafts {
  readonly badge: string
  readonly notice: string
  readonly currentTermsHeading: string
  readonly documents: Record<AuthLegalPanel, LegalDocument>
}

export const AUTH_LEGAL_OFFICIAL_SITE = 'https://physicsos.dongsiwei.com/'

const drafts: Record<AuthLegalLanguage, LocalizedDrafts> = {
  zh: {
    badge: '审阅草稿 · 尚未生效',
    notice: '这份文档仅供审阅，不替代现行隐私说明或注册条款。打开或关闭草稿不会改变注册状态，也不表示同意草稿。',
    currentTermsHeading: '现行注册条款与使用说明',
    documents: {
      privacy: {
        title: '隐私政策',
        sections: [
          {
            heading: '适用范围',
            paragraphs: [
              '本说明涵盖 PhysicsOS 网页端的账号、学习与教学功能，以及独立官网的反馈功能。不同角色和学校开放的功能可能不同。跳转到其他网站后，请查看该网站的隐私说明。',
            ],
          },
          {
            heading: '账户、学校与安全',
            paragraphs: [
              '网页注册提交所选或填写的学校、用户名、姓名、联系邮箱和密码。服务端验证密码，并使用账号信息建立或审核账户、设置所属学校和角色、处理账户通知和找回请求。未匹配到已开通学校时，申请可能先进入审核。',
              '登录会话可记录登录时间、网络地址和浏览器信息，用于管理会话和排查异常。密码、验证码和一次性重置链接只应在相应的账户操作中使用，不要发到聊天或一般反馈中。',
            ],
          },
          {
            heading: '学习内容、聊天与上传',
            paragraphs: [
              '使用学习功能时，自测结果、实验活动、保存的实验场景、画布、白板、课件等内容可能与账号关联，用于继续学习、恢复作品和展示学习记录。服务也可记录功能使用情况，以提供学习汇总和管理功能运行。',
              '对话功能会处理消息、回复和该任务使用的上下文。提交图片、文档等附件时，服务会处理文件及文件名等信息；如果功能支持，服务也可能从文件提取文字，并将相关内容用于该任务。请只提交所需且有权提供的材料。',
            ],
          },
          {
            heading: 'AI 与联网服务',
            paragraphs: [
              '使用 AI 答疑、生成或辅助分析时，配置的模型服务可能处理相关提示、对话上下文和附件或学习材料的相关内容。启用且实际使用联网检索时，检索词和要读取的公开网页地址会提交给相应的检索或页面读取服务，用于获取参考资料。',
              '不要把密码、密钥、学生名册、可识别个人的成绩单等放进提示、附件或检索词。可以用不含身份信息的题目和示例达到同样目的时，优先使用这些材料。',
            ],
          },
          {
            heading: 'Cookie、浏览器与服务端存储',
            paragraphs: [
              '登录 Cookie 用于识别当前会话。选择「记住此设备」后，在会话仍有效时，浏览器关闭后也可能保留登录。浏览器存储还可能保存语言、动效偏好、最近使用记录或编辑缓存。',
              '服务器的数据库和文件存储用于保存账号、会话记录、已保存内容及上传等数据。清除浏览器站点数据可能清掉本机偏好或缓存，但不会删除已保存在服务端的记录。在共用设备上，请退出登录，并留意下载文件和本机缓存。',
            ],
          },
          {
            heading: '管理员与授权访问',
            paragraphs: [
              '学校管理员可在其权限范围内处理本校账号和找回请求。平台管理员可按角色处理学校申请、安全事件或服务管理事项；部分管理操作会留下审计记录。配置并启用的内容审核功能可能让有权处理审核事项的人员看到相关对话片段。',
              '资料的可见范围取决于所属账号、学校、角色与具体功能的权限。账户管理权限与查看用户私有作品或对话的权限不是一回事。',
            ],
          },
          {
            heading: '发布、共享与导出',
            paragraphs: [
              '保存私有作品不等于公开发布。使用校内共享时，符合权限的同校用户可以看到所选内容。通过审核并进入公开目录的内容可能被校外人员查看。导出的文件或截图可能被接收者另存或转发。分享前请核对受众、署名、权限和是否含有个人信息。',
            ],
          },
          {
            heading: '官网反馈与公开展示',
            paragraphs: [
              '官网反馈可包含反馈类别和正文，也可选填联系信息、相关背景或上传截图。有权处理官网反馈的管理员可查看提交内容和截图。公开展示另行配置，提交反馈不会自动将原反馈、联系信息或截图发布到官网。',
              '官网反馈仅适用于一般联络或请求安全回访，不是提交敏感资料的渠道。一般反馈只需必要的非敏感说明；如要附图，请先去除个人或学校敏感信息。',
            ],
          },
          {
            heading: '查阅、更正与其他个人信息请求',
            paragraphs: [
              '如需查阅或更正账号资料、询问获取副本、删除或其他适用的个人信息权利，可先向负责账号的学校管理员咨询。也可通过官网进行一般联络，或只说明需要安全回访，不提交相关资料。请在核实安全渠道后，再按需提供身份核验所需信息。',
            ],
            officialSiteLink: 'PhysicsOS 官网（一般联络）',
          },
          {
            heading: '未成年人和文档更新',
            paragraphs: [
              '未成年学生请与监护人和学校确认适用的使用条件、所需许可与指导。学校及监护人在提交学生个人信息前，应确认确有必要并取得适用的授权。不要在共享或反馈渠道上传未成年人的证件、名册或其他敏感资料。',
              '本草稿没有生效日期。请以服务提供的现行说明为准；正式发布或更新时，应注明适用范围、生效日期和重要变化。',
            ],
          },
        ],
      },
      terms: {
        title: '使用条款',
        sections: [
          {
            heading: '适用范围与使用资格',
            paragraphs: [
              'PhysicsOS 网页端提供物理学习、教学、模拟实验与辅助创作功能。请使用有权使用的账号，并遵守适用法律与学校管理要求。未成年学生应遵循适用的监护许可和学校安排。',
              '自助注册按现有规则申请学生账号。教师和管理员使用获分配的账号与权限；申请、学校审核与账号启用以实际处理结果为准。',
            ],
          },
          {
            heading: '账户与权限',
            paragraphs: [
              '请提供准确且获授权的账号资料。妥善保管密码、访问凭据和重置链接，勿借用他人的身份或向他人提供自己的登录权限。在共用设备上完成操作后，请退出登录；发现异常时，请与负责账户的学校管理员联系。',
            ],
          },
          {
            heading: '材料授权与内容责任',
            paragraphs: [
              '请只提交、编辑、上传、导出或发布你有权用于该场景的内容。使用他人试题、图片、课件、代码或学生作品时，应确认所需许可、署名及个人信息处理要求。不要将未经授权的材料提交给 AI 或放到可共享的空间。',
              '查看、下载或生成内容不代表取得另行复制、公开或商用的权利。再使用前请核对适用的授权和使用限制，并对你提供的材料和使用方式负责。',
            ],
          },
          {
            heading: '共享、发布与导出',
            paragraphs: [
              '共享前请核对对象：校内共享面向符合权限的同校用户，公开发布则可能面向校外人员。不要分享存有未授权学生记录或他人敏感信息的内容；访问受限的链接也不应转交给无权访问的人。撤下内容不一定能收回别人已经下载或复制的版本。',
            ],
          },
          {
            heading: 'AI 输出和仿真的教育边界',
            paragraphs: [
              'AI 回复、课件和仿真可辅助学习与教学，但不应当作权威来源。回复可能不准确或不完整；仿真依赖模型假设、参数和单位，不能替代真实实验、教师判断或实验安全规程。',
              '在课堂展示、评价或实际实验前，核对原始出处、数据、单位与适用条件。不要仅以 AI 输出作出考试评分、安全或其他有实质影响的决定。',
            ],
          },
          {
            heading: '合规使用',
            paragraphs: [
              '不得冒用身份、规避学校隔离或角色权限、未经授权访问或收集数据、传播恶意程序，或通过滥用自动化干扰服务。不得上传违法、侵权或骚扰性内容，也不要借平台公开他人隐私。',
              '功能可用性受学校、账号权限和服务配置影响。遇到有害内容、权限问题或账户异常时，请使用适用的学校支持流程，或进行不含敏感内容的一般联络。',
            ],
          },
          {
            heading: '联络与条款变更',
            paragraphs: [
              '可通过官网进行一般联络，或请求安全回访后再讨论具体问题。请勿在官网反馈中提交密码、验证码、重置链接或可识别身份的证据。',
              '请查看服务提供的现行条款与通知以了解变更。本草稿不生效，也不改变登录或现有注册复选框的含义。',
            ],
            officialSiteLink: 'PhysicsOS 官网（一般联络）',
          },
        ],
      },
    },
  },
  en: {
    badge: 'Review draft · not in effect',
    notice: 'This document is for review only. It does not replace the current privacy information or registration terms. Opening or closing this draft neither changes registration nor indicates agreement to it.',
    currentTermsHeading: 'Current registration terms and usage information',
    documents: {
      privacy: {
        title: 'Privacy Policy',
        sections: [
          {
            heading: 'Scope',
            paragraphs: [
              'This notice covers PhysicsOS web accounts, learning and teaching features, and feedback on the separate official website. The features available to you depend on your role and school. If you follow a link to another site, refer to that site’s privacy information.',
            ],
          },
          {
            heading: 'Accounts, schools, and security',
            paragraphs: [
              'The web registration form sends the school you enter or select, username, name, contact email, and password. The server verifies passwords and uses account details to set up or review accounts, associate them with schools and roles, and handle account notices and recovery requests. An application may need review first if it does not match an active school.',
              'Sign-in sessions can record the time of login, network address, and browser information for session management and investigation of unusual activity. Use passwords, verification codes, and one-time reset links only for the corresponding account action, not in chat or general feedback.',
            ],
          },
          {
            heading: 'Learning content, chats, and uploads',
            paragraphs: [
              'Self-check results, experiment activity, saved scenes, canvases, whiteboards, and teaching materials may be associated with an account so you can resume work and see learning records. The service can also record feature usage for learning summaries and to manage how features operate.',
              'Chat processes your messages, replies, and the context used for a task. When you attach an image or document, the service processes the file and details such as its name. Where supported, it may extract text and use relevant material for the requested task. Submit only what is necessary and what you are authorized to provide.',
            ],
          },
          {
            heading: 'AI and web services',
            paragraphs: [
              'When you use AI for tutoring, generation, or analysis, configured model services may process relevant prompts, conversation context, and parts of attachments or learning materials. When web research is available and used, search terms and addresses of public pages to retrieve go to the corresponding search or page-reading service.',
              'Do not put passwords, keys, student rosters, or grade reports that identify individuals into prompts, attachments, or searches. Prefer problems and examples without identifying information when they will serve the same purpose.',
            ],
          },
          {
            heading: 'Cookies, browser storage, and server storage',
            paragraphs: [
              'A sign-in cookie identifies the current session. Selecting “Remember this device” can keep you signed in after you close the browser while the session remains valid. Browser storage may also hold language and motion preferences, recent activity, or editing caches.',
              'Server databases and file storage hold account and session records, saved content, and uploads. Clearing site data may remove local preferences or caches, but it does not delete records already saved on the server. On a shared device, sign out and be mindful of downloads and local caches.',
            ],
          },
          {
            heading: 'Administrators and authorized access',
            paragraphs: [
              'School administrators can manage school accounts and recovery requests within their permissions. Platform administrators can handle school applications, safety cases, and service administration as their roles allow. Some administrative actions are audited. Where content review is configured and enabled, authorized reviewers may see relevant excerpts from conversations.',
              'Visibility depends on the account, school, role, and feature permissions. Permission to manage an account is not the same as permission to view someone’s private work or chats.',
            ],
          },
          {
            heading: 'Publishing, sharing, and exports',
            paragraphs: [
              'Saving private work does not publish it. School sharing makes the selected content visible to eligible users at the same school. Material approved for a public catalog may be visible outside the school. Recipients can save or forward exported files or screenshots. Check the audience, attribution, permissions, and personal information before sharing.',
            ],
          },
          {
            heading: 'Website feedback and public displays',
            paragraphs: [
              'Website feedback can include a category and message, with optional contact details, context, or screenshots. Authorized website administrators can review feedback and attachments. Public displays are configured separately; submitting feedback does not automatically publish the submission, contact details, or screenshots.',
              'Use website feedback only for general contact or to request a secure follow-up, not to send sensitive material. Keep general feedback to necessary, non-sensitive details and remove any sensitive personal or school information from screenshots.',
            ],
          },
          {
            heading: 'Access, correction, and other data requests',
            paragraphs: [
              'To ask about access to or correction of your account details, copies, deletion, or other applicable rights, you can start with the school administrator responsible for your account. For general contact or to request a secure follow-up without submitting records, use the official website. Verify the secure channel before providing any information needed to confirm your identity.',
            ],
            officialSiteLink: 'PhysicsOS official website (general contact)',
          },
          {
            heading: 'Minors and updates to this notice',
            paragraphs: [
              'Students who are minors should check with their parent or guardian and their school about when they may use the service and any permission or supervision they need. Schools and guardians should check that submitting student information is necessary and authorized. Do not share minors’ identity documents, rosters, or other sensitive material through sharing or feedback features.',
              'This draft has no effective date. Refer to the current notice provided by the service. A published or revised policy should state what it covers, its effective date, and any material changes.',
            ],
          },
        ],
      },
      terms: {
        title: 'Terms of Use',
        sections: [
          {
            heading: 'Scope and eligibility',
            paragraphs: [
              'PhysicsOS on the web supports physics learning, teaching, simulations, and assisted authoring. Use only an account you are authorized to use and follow applicable law and school rules. Minors should follow applicable guardian permission requirements and school arrangements.',
              'Self-registration is for student accounts under the existing rules. Teachers and administrators use assigned accounts and permissions. Applications, school review, and account activation depend on the actual review outcome.',
            ],
          },
          {
            heading: 'Accounts and permissions',
            paragraphs: [
              'Provide accurate, authorized account details. Protect passwords, access credentials, and reset links. Do not impersonate anyone or let others use your sign-in. Sign out on shared devices and contact the school administrator responsible for your account if you notice unusual activity.',
            ],
          },
          {
            heading: 'Rights to materials and responsibility for content',
            paragraphs: [
              'Only submit, edit, upload, export, or publish material you are authorized to use that way. For someone else’s questions, images, teaching materials, code, or student work, check permissions, attribution, and personal information requirements. Do not submit unauthorized material to AI or put it in a shared space.',
              'Viewing, downloading, or generating content does not establish a right to copy, publish, or use it commercially. Check what permissions and restrictions apply before reusing it. You are responsible for the material you supply and how you use it.',
            ],
          },
          {
            heading: 'Sharing, publishing, and exports',
            paragraphs: [
              'Check your audience before sharing. School sharing is for eligible users at the same school; public releases may reach people outside it. Do not share unauthorized student records or other people’s sensitive information or pass restricted links to people without access. Taking down an item may not retrieve copies others have already saved.',
            ],
          },
          {
            heading: 'Educational limits of AI and simulations',
            paragraphs: [
              'AI replies, teaching materials, and simulations can support learning, but they are not authoritative sources. Replies can be inaccurate or incomplete; simulations depend on assumptions, parameters, and units. They do not replace real experiments, an educator’s judgment, or laboratory safety procedures.',
              'Check original sources, data, units, and conditions before classroom use, assessment, or a real experiment. Do not base grades, safety decisions, or other consequential decisions solely on AI output.',
            ],
          },
          {
            heading: 'Acceptable use',
            paragraphs: [
              'Do not impersonate others, bypass school or role restrictions, access or collect data without authorization, spread malicious software, or use abusive automation to disrupt the service. Do not upload unlawful, infringing, or harassing material or use the service to disclose someone else’s private information.',
              'Feature availability depends on school settings, account permissions, and service configuration. For harmful content, access issues, or unusual account activity, use the applicable school support process or make a general inquiry without sensitive details.',
            ],
          },
          {
            heading: 'Contact and changes to the terms',
            paragraphs: [
              'Use the official website for general contact or to request a secure follow-up before discussing specifics. Do not submit passwords, verification codes, reset links, or identifying evidence through website feedback.',
              'Refer to the service’s current terms and notices for changes. This draft is not in effect and does not change the meaning of sign-in or the existing registration checkbox.',
            ],
            officialSiteLink: 'PhysicsOS official website (general contact)',
          },
        ],
      },
    },
  },
}

export function getAuthLegalDraft(language: AuthLegalLanguage, panel: AuthLegalPanel) {
  const { documents, ...review } = drafts[language]
  return { ...review, ...documents[panel] }
}
