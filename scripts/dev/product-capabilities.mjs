#!/usr/bin/env node
/**
 * T01 offline capability inventory. Reads source and Git metadata only; stdout
 * is the sole output. No network, imports of product code, builds or tests.
 * Usage: node scripts/dev/product-capabilities.mjs [--format=json|markdown]
 * Redirect stdout explicitly to the two authorized baseline report files.
 * Curated route rows are a reviewed index, not a TypeScript parser. Discovery
 * coverage and unresolved consumers remain visible instead of implying delivery.
 */
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { resolve, relative, dirname, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const cliArgs = process.argv.slice(2);
const baseArg = cliArgs.find(a => a.startsWith('--base-root='))?.slice(12);
const baseRoot = baseArg ? resolve(baseArg) : root;
const baseRevision = cliArgs.find(a => a.startsWith('--base-revision='))?.slice(16) ?? (baseArg ? '52807cf17afaf720e048f96f3596e58c58050e12' : null);
const O = 'overlays/harness/files/';
const H = `${O}packages/physicsos/`;
const U = `${O}packages/client/ui-physicsos/src/client/`;
const V = 'vendor/deepseek-harness/';
const K = 'apps/android/app/src/main/java/com/physicsos/student/';
const excluded = new Set(['node_modules', '.git', 'lib', 'dist', 'build', 'target', '.gradle', 'assets', 'resources', 'res', 'screenshots']);
const cache = new Map();
const missing = [];
const capabilities = [];
const validations = [];
const risks = [];
const gaps = [];
const hash = value => createHash('sha256').update(value).digest('hex');
const git = (...args) => {
  try { return execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', maxBuffer: 12 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] }).trimEnd(); }
  catch { return ''; }
};
const headSourceCache = new Map();
function headSource(file) {
 if (!headSourceCache.has(file)) headSourceCache.set(file, git('show', `HEAD:${file}`));
 return headSourceCache.get(file);
}
const startedAt = new Date().toISOString();
const statusStart = git('status', '--porcelain=v1', '-uall');
const wip = statusStart.split('\n').filter(Boolean).map(s => ({ status: s.slice(0, 2), path: s.slice(3) }));
const tracked = new Set(git('ls-files').split('\n'));
const baseTracked = new Set(baseRevision ? git('ls-tree','-r','--name-only',baseRevision).split('\n') : []);
const workerRoot = baseTracked.has('tools/validation-worker/src/server.ts') ? 'tools/validation-worker' : 'packages/experiment-validation';
const workerServer = `${workerRoot}/src/server.ts`;
function source(file) {
  if (cache.has(file)) return cache.get(file).text;
  if (file.startsWith('branch:')) return branchSource(file.slice(7));
  const localOnly = file.startsWith('worktree:');
  const relativeFile = file.replace(/^worktree:/, '');
  const inBase = !localOnly && existsSync(resolve(baseRoot, relativeFile));
  if (!localOnly && !inBase && baseTracked.has(relativeFile)) {
    const text=git('show',`${baseRevision}:${relativeFile}`);
    cache.set(file,{text,path:null,file:relativeFile,source_plane:'coordinator_deployed_git_object',sha256:hash(text),lines:text.split('\n').length,bytes:Buffer.byteLength(text)});
    return text;
  }
  const chosenRoot = inBase ? baseRoot : root;
  const path = resolve(chosenRoot, relativeFile);
  if (!path.startsWith(`${chosenRoot}/`)) throw new Error('Source outside repository/snapshot');
  if (!existsSync(path)) { if (!missing.includes(relativeFile)) missing.push(relativeFile); return ''; }
  const text = readFileSync(path, 'utf8');
  cache.set(file, { text, path, file: relativeFile, source_plane: localOnly ? 'local_wip' : inBase && baseRoot !== root ? 'coordinator_deployed_source_snapshot' : relativeFile.startsWith(V) ? 'old_local_vendor_fallback_not_deployed_revision' : 'local_worktree', sha256: hash(text), lines: text.split('\n').length, bytes: Buffer.byteLength(text) });
  return text;
}
function available(file) { return baseTracked.has(file) || existsSync(resolve(baseRoot,file)) || existsSync(resolve(root,file)); }
function files(dir, extensions = /\.(?:ts|tsx|mjs|js|kt|rs)$/) {
  dir = dir.replace(/\/+$/, '');
  const result = new Set();
  function visit(path, tree) {
    if (!existsSync(resolve(tree,path))) return;
    for (const item of readdirSync(resolve(tree, path), { withFileTypes: true }).sort((a,b) => a.name.localeCompare(b.name))) {
      if (item.isSymbolicLink() || excluded.has(item.name)) continue;
      const name = `${path}/${item.name}`;
      if (item.isDirectory()) visit(name,tree);
      else if (extensions.test(name) && !/\.d\.ts$/.test(name) && statSync(resolve(tree,name)).size < 800_000) result.add(name);
    }
  }
  visit(dir,baseRoot);
  if (root !== baseRoot) visit(dir,root);
  for (const file of baseTracked) if (file.startsWith(`${dir}/`) && extensions.test(file) && !/\.d\.ts$/.test(file) && !file.split('/').some(p=>excluded.has(p))) result.add(file);
  return [...result].sort();
}
function evidence(file, needle = undefined, occurrence = 0) {
  const text = source(file);
  const record = cache.get(file);
  const meta = { file: file.replace(/^(?:worktree|branch):/,''), source_plane: record?.source_plane ?? 'missing', revision: record?.source_plane?.startsWith('coordinator_deployed_') ? baseRevision : record?.source_plane==='branch_head_not_deployed'?branchHead:null };
  if (!text) return { ...meta, line: null, missing: true };
  if (needle && typeof needle === 'object' && 'baseLine' in needle) return { ...meta, line: needle.baseLine };
  if (typeof needle === 'number') {
    if (baseRoot !== root && record.source_plane === 'coordinator_deployed_source_snapshot' && existsSync(resolve(root,file))) {
      const local = source(`worktree:${file}`);
      for (const candidate of [headSource(file),local]) {
        const oldLines=candidate.split('\n'),newLines=text.split('\n');
        const offsets=[];
        for(let delta=-4;delta<=4;delta++){
          const oldLine=oldLines[needle-1+delta]?.trim(); if(!oldLine||oldLine.length<8)continue;
          const hits=newLines.flatMap((s,i)=>s.trim()===oldLine?[i+1]:[]);
          if(hits.length===1)offsets.push(hits[0]-(needle+delta));
        }
        if(offsets.length>=2){offsets.sort((a,b)=>a-b);const shift=offsets[Math.floor(offsets.length/2)];const mapped=needle+shift;
          if(mapped>=1&&mapped<=newLines.length){const score=oldLines.slice(Math.max(0,needle-3),Math.min(oldLines.length,needle+2)).filter(s=>s.trim().length>0&&newLines.includes(s)).length;
            if(score>=2)return {...meta,line:mapped,anchor_resolution:'ordered_source_context_relocated'};}}
        const original = oldLines[needle-1]?.trim();
        if (!original || original.length < 9) continue;
        const hits=newLines.flatMap((s,i)=>s.trim()===original?[i+1]:[]);
        if(hits.length===1)return { ...meta,line:hits[0],anchor_resolution:'reviewed_old_anchor_relocated_in_deployed_snapshot' };
        const block=oldLines.slice(Math.max(0,needle-2),needle+2).join('\n');
        const at=block.length>20?text.indexOf(block):-1;
        if(at>=0 && text.indexOf(block,at+1)<0)return {...meta,line:text.slice(0,at).split('\n').length+(needle>1?1:0),anchor_resolution:'source_context_relocated'};
      }
      return { ...meta,line:null,unresolved_anchor:`legacy_local_line:${needle}; map to deployed snapshot manually` };
    }
    return { ...meta, line: Math.min(needle, text.split('\n').length) };
  }
  if (needle === undefined) return { ...meta, line: 1 };
  const lines = text.split('\n');
  const hits = lines.flatMap((s,i) => (needle instanceof RegExp ? needle.test(s) : s.includes(needle)) ? [i + 1] : []);
  if (!hits.length && !file.startsWith('worktree:') && wip.some(w=>w.path===file)) {
    const local=source(`worktree:${file}`);
    if(local.split('\n').some(s=>needle instanceof RegExp?needle.test(s):s.includes(needle)))return evidence(`worktree:${file}`,needle,occurrence);
  }
  return { ...meta, line: hits[occurrence] ?? null, ...(hits.length ? {} : { unresolved_anchor: String(needle) }) };
}
const E = (file, needle, occurrence) => evidence(file, needle, occurrence);
const hostFile = (host, file = 'index.ts') => `${H}${host}/src/${file}`;
function consumer(name, file, needle, relation = 'direct_source_reference') {
  return { name, relation, evidence: E(file, typeof needle === 'number' ? {baseLine:needle} : needle) };
}
function validation(file, description, evidenceNeedle = undefined, category = 'source_test') {
  const id = `verify:${file}`;
  if (!validations.some(v => v.id === id)) {
    const text = source(file);
    validations.push({ id, file, description, category, evidence: E(file, evidenceNeedle), execution: 'not_run_in_this_task', assertion_markers: (text.match(/\b(?:assert|expect|check)\s*[.(]/g) ?? []).length,
      limits: category === 'screenshot_or_probe' ? '截图/探针不等于功能断言；须另做端到端结果检查。' : '仅确认脚本/用例源码存在；没有执行、没有通过结论。' });
  }
  return id;
}
const routeTests = {
  'auth-host': ['tests/acceptance/auth-acceptance.mjs', `${H}auth-host/tests/api-policy.spec.ts`],
  'class-host': [`${H}class-host/tests/routes.spec.ts`],
  'experiment-host': ['tests/acceptance/experiment-contribution.mjs', 'tests/acceptance/question-visual-generation.mjs', `${H}experiment-host/tests/routes.spec.ts`],
  'learning-host': ['tests/acceptance/learning-acceptance.mjs', `${H}learning-host/tests/routes.spec.ts`, `${H}learning-host/tests/usage-routes.spec.ts`],
  'model-pool-host': [`${H}model-pool-host/tests/routes.spec.ts`],
  'notice-host': ['tests/acceptance/notice-board.mjs', `${H}notice-host/tests/routes.spec.ts`, `${H}notice-host/tests/website.spec.ts`],
  'update-host': [`${H}update-host/tests/routes.spec.ts`],
  'ops-host': [`${H}ops-host/tests/routes.spec.ts`],
  'health-host': [`${H}health-host/tests/routes.spec.ts`],
  'paper-host': ['tests/acceptance/paper-access.mjs', `${H}paper-host/tests/routes.spec.ts`],
  'plugin-center': [`${H}plugin-center/tests/routes.spec.ts`],
};
const refsFor = host => (routeTests[host] ?? []).filter(f => available(f)).map(f => validation(f, `${host} 相关路径；逐接口运行覆盖仍待核实`));
function add(spec) {
  const impl = spec.status ?? 'wired_in_source';
  const item = {
    id: spec.id, kind: spec.kind, name: spec.name, entry: spec.entry ?? null,
    consumers: spec.consumers ?? [], dependencies: spec.dependencies ?? [], data: spec.data ?? [], data_mapping:{scope:['data_table','data_store'].includes(spec.kind)?'declared schema/store':spec.kind==='rest'||spec.kind==='page'?'host/module candidate set; exact per-handler table use pending':'explicit source/contract associations',runtime_verified:false},
    verification: { existing: spec.verification ?? [], required: spec.required ?? ['在隔离候选中验证正向结果、归属隔离、失败与恢复；保存脱敏结果。'], execution: 'not_run_in_this_task' },
    status: { implementation: impl, deployment: 'not_checked', evidence_level: 'static_source_only' },
    evidence: spec.evidence ?? [],
    preserve: { decision: impl === 'upstream_only' ? 'review_before_removal' : 'retain', exit_condition: spec.exit ?? '实际消费者迁移、旧数据可读和对应验收通过后才能退出旧实现。' },
    ...(spec.notes ? { notes: spec.notes } : {}),
  };
  capabilities.push(item); return item;
}
const domainFiles = files(`${H}`, /domain\.ts$/).sort((a,b) => Number(a.endsWith('merge-schools-domain.ts')) - Number(b.endsWith('merge-schools-domain.ts')) || a.localeCompare(b));
if (baseRoot !== root) for (const w of wip) if (w.path.startsWith(H) && /domain\.ts$/.test(w.path) && existsSync(resolve(root,w.path)) && existsSync(resolve(baseRoot,w.path)) && source(w.path) !== source(`worktree:${w.path}`)) domainFiles.push(`worktree:${w.path}`);
const dataByHost = new Map();
for (const file of domainFiles) {
  const text = source(file);
  const pattern = /defineDomain\(\{[\s\S]*?name:\s*'([^']+)'[\s\S]*?version:\s*(\d+)[\s\S]*?tables:\s*\{([\s\S]*?)\}\s*,?\s*\}\)/g;
  for (const match of text.matchAll(pattern)) {
    const [,domain,version,body] = match;
    const host = file.replace(/^worktree:/,'').slice(H.length).split('/')[0];
    const alias = file.endsWith('merge-schools-domain.ts');
    const tables = [...body.matchAll(/\b([a-zA-Z_]\w*):\s*domainTable/g)];
    if (!dataByHost.has(host)) dataByHost.set(host, []);
    for (const t of tables) {
      const id = `data:${domain}.${t[1]}`;
      if (!alias && !dataByHost.get(host).includes(id)) dataByHost.get(host).push(id);
      if (capabilities.some(c => c.id === id)) {
        capabilities.find(c => c.id === id).evidence.push(E(file, `${t[1]}: domainTable`));
        continue;
      }
      add({ id, kind: 'data_table', name: `${domain}.${t[1]}`, entry: { domain, table: t[1], domain_version: Number(version), storage: 'storage-domain logical KV table; physical mapping is in schema.ts', adapter_only: alias },
        consumers: [consumer(alias ? '学校合并维护适配' : `${host} 业务仓储`, file, `${t[1]}: domainTable`, 'declaration'),
          ...files(`${H}${host}/src`, /\.ts$/).filter(f => !f.endsWith('domain.ts')).filter(f => source(f).includes(`table('${t[1]}')`)).map(f => consumer(`${host} table access`, f, `table('${t[1]}')`))],
        dependencies: ['storage-domain', 'storage-postgres'], data: [id], verification: refsFor(host),
        required: ['只读对照旧记录数量/归属和脱敏样本；隔离库演练写入、版本冲突、重启、迁移与回滚后新数据读取。'],
        status: alias ? 'needs_verification' : 'wired_in_source', evidence: [E(file, `${t[1]}: domainTable`)],
        notes: alias ? ['相同域的维护适配声明；不能据此认定存在独立副本或可替代完整领域声明。'] : undefined });
    }
  }
}

const branchHead=git('rev-parse','HEAD');
function branchSource(file) {
 const key=`branch:${file}`; if(cache.has(key))return cache.get(key).text;
 const text=headSource(file); if(!text)return '';
 cache.set(key,{text,path:null,file,source_plane:'branch_head_not_deployed',sha256:hash(text),lines:text.split('\n').length,bytes:Buffer.byteLength(text)});
 return text;
}
if(baseRevision)for(const file of [...baseTracked].filter(f=>f.startsWith(H)&&/domain\.ts$/.test(f))) {
 const text=branchSource(file);
 const pattern=/defineDomain\(\{[\s\S]*?name:\s*'([^']+)'[\s\S]*?version:\s*(\d+)[\s\S]*?tables:\s*\{([\s\S]*?)\}\s*,?\s*\}\)/g;
 for(const match of text.matchAll(pattern)) {
  const [,domain,version,body]=match; const host=file.slice(H.length).split('/')[0];
  for(const t of body.matchAll(/\b([a-zA-Z_]\w*):\s*domainTable/g)) {
   const id=`data:${domain}.${t[1]}`; const line=text.slice(0,text.indexOf(`${t[1]}: domainTable`,match.index)).split('\n').length;
   const branchEvidence={file,source_plane:'branch_head_not_deployed',revision:branchHead,line};
   if(capabilities.some(c=>c.id===id)) {const row=capabilities.find(c=>c.id===id);if(!row.evidence.some(e=>e.source_plane==='branch_head_not_deployed'&&e.line===line))row.evidence.push(branchEvidence);continue;}
   if(!dataByHost.has(host))dataByHost.set(host,[]);dataByHost.get(host).push(id);
   add({id,kind:'data_table',name:`${domain}.${t[1]} (branch-specific; deployment not evidenced)`,entry:{domain,table:t[1],domain_version:Number(version),storage:'branch-owned storage-domain logical table; verify migration/owner invariants before integration',deployment_presence:'not evidenced in 52807cf1'},consumers:[{name:'Android/分支数据归属与清理',relation:'branch_specific_consumer_needs_reintegration',evidence:branchEvidence}],dependencies:['storage-domain','account ownership or deletion fencing'],data:[id],verification:[],required:['共同祖先、Android server/client 契约、旧数据迁移和 account erase fences 经代码合并后再验收。'],status:'needs_verification',evidence:[branchEvidence],notes:['本条来自本地 HEAD 分支树，非部署快照；8 项跨文件集成冲突由协调方报告仍在处理中。']});
  }
 }
}
const apiFiles = files(U, /(?:api|regenerate)\.tsx?$/).concat(files(K, /\.kt$/)).concat(files('apps/web/src/api', /\.ts$/));
function routeConsumers(path, prefix, host) {
  const tail = path.startsWith(prefix) ? path.slice(prefix.length) : path;
  const segments = tail.split('/').filter(Boolean);
  const literalSegments = segments.filter(s => !s.startsWith(':') && !s.includes('*'));
  const found = [];
  for (const file of apiFiles) {
    const lines = source(file).split('\n');
    for (let i=0;i<lines.length;i++) {
      const s=lines[i];
      if (!/[`'"].*\//.test(s)) continue;
      const pathLike = [...s.matchAll(/(['"`])((?:\\.|(?!\1).)*?)\1/g)].map(m=>m[2]).filter(x=>x.includes('/'));
      const match = pathLike.find(value => {
        const stripped = value.replace(/\$\{[^}]*\}/g, ':parameter').split('?')[0].replace(/\/+$/,'');
        const full = stripped.startsWith('/physicsos/') ? stripped : `${prefix}${stripped.startsWith('/') ? '' : '/'}${stripped}`;
        const expected = path.split('/'); const actual = full.split('/');
        return expected.length === actual.length && expected.every((p,j) => p.startsWith(':') || p==='*' || p===actual[j]);
      });
      if (match !== undefined) found.push(consumer(`${file.startsWith(K) ? 'Android' : 'Web'} API 调用/URL 构造`, file, i+1, 'path_expression_match_method_not_inferred'));
    }
  }
  return found.slice(0,12);
}
function routes(host, fileName, prefix, rows, options = {}) {
  const file=hostFile(host,fileName);
  const boot=hostFile(host);
  for (const row of rows.trim().split('\n').filter(Boolean)) {
    const [methods,tail,lineText,label,anchorText]=row.split('|');
    for (const method of methods.split(',')) {
      const path=`${prefix}${tail==='~'?'':tail}`;
      const line=Number(lineText);
      const cs=routeConsumers(path,prefix,host);
      add({ id:`http:${method}:${path}`, kind: options.kind ?? 'rest', name: label ?? `${method} ${path}`, entry:{ method,path,listener:options.listener ?? 'product_webServer', authentication:options.auth ?? `${host} 身份/角色与写入策略，见 handler`, consumer_match_limit:'path match does not prove HTTP method or UI reachability' },
        consumers:cs,
        dependencies:[host,'webServer', ...(host==='health-host'?[]:['physicsosIdentity']), ...((dataByHost.get(host)??[]).length?['storageDomain']:[])],
        data: options.data ?? dataByHost.get(host) ?? [], verification:refsFor(host),
        required:[`${method} ${path}：真实消费者调用并检查响应字段；按 handler 角色与凭据规则做正向、未登录、越权、重复/冲突和失败用例。`],
        status:options.status ?? (host==='class-host'?'needs_verification':'wired_in_source'),
        evidence:[E(file,anchorText??((options.baseLines || !baseTracked.has(file)) ? {baseLine:line} : line)),E(host==='tool-physicsos'?file:boot,options.mount??'webServer.register')],
        notes:[...(cs.length?[]:['未匹配到精确路径的产品客户端调用；保留现有服务入口，消费者须继续补查。']),...(options.notes??[])],
      });
    }
  }
}
routes('auth-host','routes.ts','/physicsos/auth',`
POST|/register|161|账号注册与学校申请联动
POST|/login|184|账号登录
POST|/login/2fa|196|两步登录
POST|/logout|204|注销会话
GET|/schools|216|公开学校检索
GET|/me|225|当前账号
POST|/me/avatar|252|目录头像更新（expected owner fence）|path === '/me/avatar'
POST|/2fa/setup|234|TOTP 配置
POST|/2fa/enable|243|启用 TOTP
POST|/2fa/verify|252|验证 TOTP
POST|/2fa/disable|262|停用 TOTP
GET|/api-tokens|272|列出个人 API token 元数据
POST|/api-tokens|280|创建个人 API token
POST|/api-tokens/:id/revoke|289|吊销个人 API token
POST|/usage/learning|310|学校知识点匿名计数
POST|/devices|326|设备注册
POST|/password/forgot|338|申请密码重置
POST|/password/reset|346|消费密码重置凭证
POST|/school-requests|355|学校入驻申请
`);
routes('auth-host','routes.ts','/physicsos/admin',`
GET|/school-requests|399|申请队列
POST|/school-requests/:id/approve|411|批准学校申请
POST|/school-requests/:id/reject|415|拒绝学校申请
GET|/schools|423|学校列表
POST|/schools|428|新增学校
POST|/schools/:id/status|434|学校状态
GET|/invites|442|邀请列表
POST|/invites|452|生成邀请
POST|/invites/:id/disable|458|停用邀请
GET|/users|468|用户列表
POST|/users|482|新增用户
POST|/users/:schoolIdUsername/status|498|账号状态
POST|/users/:schoolIdUsername/reset-password|504|管理员密码重置
POST|/users/:schoolIdUsername/revoke-sessions|509|撤销账号会话
GET|/devices|517|设备列表
POST|/devices/:id/revoked|529|设备撤销状态
GET|/password-resets|543|密码重置申请队列
POST|/password-resets/:id/issue|560|签发重置
POST|/password-resets/:id/cancel|564|取消重置
GET|/dashboard|570|管理概览
GET|/audit|575|审计分页
POST|/audit/export|585|审计导出
`,{auth:'SCHOOL_ADMIN/SUPER_ADMIN；具体操作另有角色、学校范围、写凭据及 CSRF 检查'});
routes('auth-host','moderation/routes.ts','/physicsos/admin/moderation',`
GET|/cases|27|内容安全案件列表
GET|/cases/:id|34|案件与会话证据
GET|/settings|37|内容安全配置
POST|/settings|41|切换内容安全配置
POST|/scan|42|内容安全扫描
POST|/cases/:id/decision|44|人工裁决
POST|/cases/:id/retry|45|重试审核
`,{auth:'live SUPER_ADMIN Cookie；非 Cookie 拒绝；写入 CSRF'});
routes('class-host','routes.ts','/physicsos/class',`
GET|/classes|129|班级列表
POST|/classes|135|新建班级
POST|/classes/:classId/members|139|加入班级成员
GET|/classes/:classId/members|145|班级成员
DELETE|/classes/:classId/members/:userId|151|移除成员
POST|/classes/:classId/assignments|158|创建作业
GET|/classes/:classId/assignments|169|作业列表
PUT|/classes/:classId/assignments/:assignmentId/submission|182|提交本人作业与版本
GET|/classes/:classId/assignments/:assignmentId/submission|190|本人提交回执
GET|/classes/:classId/assignments/:assignmentId/submissions|197|班级提交列表
POST|/classes/:classId/assignments/:assignmentId/submissions/:submissionId/review|214|教师审阅提交
GET|/classes/:classId/dashboard|232|班级看板
`,{baseLines:true,notes:['端点存在于部署源码快照；TEACHER 学生角色授权与当前默认插件装配须分别核实，不能与 Android mobile/v1 路径视为同一接口。']});
if(baseRevision){const branchClass=`${H}class-host/src/routes.ts`;const t=branchSource(branchClass);const line=t.split('\n').findIndex(s=>s.includes("seg[4] === 'publication'"))+1;if(line)add({id:'http:PATCH:/physicsos/class/classes/:classId/assignments/:assignmentId/publication',kind:'rest',name:'本地分支教师作业发布开关（部署快照不存在）',entry:{method:'PATCH',path:'/physicsos/class/classes/:classId/assignments/:assignmentId/publication',listener:'product_webServer',authentication:'branch ClassService teacher/school authorization; deployment availability not evidenced'},consumers:[{name:'branch class-host route; matching teacher UI not located',relation:'branch_source_only_consumer',evidence:{file:branchClass,source_plane:'branch_head_not_deployed',revision:branchHead,line}}],dependencies:['branch ClassService','teacher session','publication policy'],data:['data:physicsos_class.assignments'],verification:[],required:['与部署快照/current branch integration 一并核对发布权限、学生不可写、跨校隔离、重复冲突与 Windows 教师 UI；不得默认为可删。'],status:'needs_verification',evidence:[{file:branchClass,source_plane:'branch_head_not_deployed',revision:branchHead,line}],notes:['仅本地分支 HEAD 发现；未在 52807cf1 源码找到。']});}
routes('learning-host','routes.ts','/physicsos/learning',`
GET|/attempts|110|个人作答列表
PUT|/attempts/:id|114|幂等同步作答
GET|/scenes|126|个人存档场景列表
PUT|/scenes/:id|130|同步场景与 checkpoint
DELETE|/scenes/:id|141|场景墓碑
`);
routes('learning-host','canvas-routes.ts','/physicsos/learning/canvases',`
GET|~|104|画布列表
POST|~|108|新建画布
GET|/changes|113|画布变化游标
GET|/policy|117|画布资源策略
POST|/gc|121|账号画布 GC
GET|/:id|131|打开画布
DELETE|/:id|135|画布墓碑
GET|/:id/verifications|139|验证记录列表
POST|/:id/commit|151|内容寻址提交与 expectedRevision
POST|/:id/rename|152|重命名画布
POST|/:id/restore|153|恢复画布
POST|/:id/copy|154|复制画布
POST|/:id/verify|159|验证画布场景
POST|/:id/gc|160|单画布 GC
PUT|/:id/objects/:digest|169|上传不可变对象
GET|/:id/objects/:digest|175|读取不可变对象
GET|/:id/verifications/:verificationId|188|读取验证记录
GET|/:id/snapshots/:digest.csv|192|导出观察 CSV
`);
routes('learning-host','whiteboard-routes.ts','/physicsos/whiteboards',`
GET|~|24|画板列表
POST|~|25|新建画板
GET|/:id|26|读画板
PUT|/:id|27|保存画板
POST|/:id/images|28|上传画板图片
GET|/:id/images/:digest|29|读取画板图片
POST|/:id/generations|30|画板 AI 生成
GET|/:id/generations/:generationId|31|生成状态
POST|/:id/generations/:generationId/cancel|32|取消画板生成
`);
routes('learning-host','usage-routes.ts','',`
GET|/physicsos/usage|88|本人用量
GET|/physicsos/admin/usage|91|管理用量
POST|/physicsos/usage/events|94|客户端用量事件
`);
routes('paper-host','routes.ts','/physicsos/paper',`
GET|/sources|329|原卷来源列表
POST|/sources|334|登记原卷
GET|/annotations|341|知识点标注列表
POST|/sources/:id/annotations|351|添加标注
POST|/sources/:id/verify|364|验证原卷来源
POST|/annotations/:id/review|374|审核标注
GET|/stats|385|标注统计
POST|/import/csv|390|CSV 导入标注
GET|/bank/items|433|题库列表
POST|/bank/items|442|题库单题录入
POST|/bank/ingest|456|AI 结构化录题
POST|/bank/ingest-image|478|题图转录后录题
PUT|/bank/items/:id|511|编辑题库题
POST|/bank/items/review-batch|521|批量审核题库
POST|/bank/items/triage|541|引擎初筛题库
POST|/bank/items/:id/review|564|审核单题
GET|/bank/items/:id/usage|574|题库使用记录
GET|/blueprints|582|蓝图列表
POST|/blueprints|586|新建蓝图
POST|/blueprints/:id/verify|591|验证蓝图
GET|/jobs|605|试卷任务列表
POST|/jobs|611|创建试卷任务
POST|/jobs/plan|611|预检题库来源并生成组卷计划
GET|/jobs/:id|618|试卷任务详情
PUT|/jobs/:id/spec|622|确认细目表
GET|/jobs/:id/bank-plan|632|题库组卷预览
POST|/jobs/:id/draft|650|异步起草（连接断开仍继续）
POST|/jobs/:id/check|650|异步规范/引擎复核（连接断开仍继续）
POST|/jobs/:id/retry|658|按 stage 恢复或重试 pipeline
POST|/jobs/:id/restore|665|恢复审核前导出快照并重新生成
POST|/jobs/:id/questions/:questionNo/repair|672|修复题目
POST|/jobs/:id/questions/:questionNo/replace|682|替换题目
POST|/jobs/:id/questions/:questionNo/review|694|人工逐题审阅
PUT|/jobs/:id/document|706|编辑试卷文档
POST|/jobs/:id/approve|716|定稿审批
POST|/jobs/:id/export|728|导出试卷
GET|/jobs/:id/files/:name|734|试卷文件下载
GET|/exports|750|导出包列表
`,{baseLines:true,auth:'按学生只读闭集/教师/学校及账号归属检查；写入另有凭据和 CSRF 规则'});
routes('model-pool-host','routes.ts','/physicsos/model-pool',`
GET|/state|119|脱敏号池状态
POST|/channels|125|创建通道
PATCH|/channels/:id|141|编辑通道
DELETE|/channels/:id|153|删除通道
POST|/channels/:id/models|161|探测通道模型
POST|/channels/:id/keys|175|增加通道凭据
PATCH|/keys/:id|190|编辑凭据元数据
DELETE|/keys/:id|201|删除凭据
POST|/keys/:id/reset|209|复位凭据冷却
POST|/keys/:id/test|216|测试凭据
PATCH|/settings|225|号池设置
`,{auth:'SUPER_ADMIN；保存凭据加密，读状态脱敏'});
routes('model-pool-host','proxy.ts','',`
GET|/v1/models|233|普通模型池内部模型列表代理
POST|/v1/chat/completions|247|普通模型池内部流式聊天代理
`,{listener:'internal_model_proxy_not_public_product_origin',auth:'普通模型池 loopback listener/provider credentials；不是公开产品 REST',kind:'internal_http',mount:'startModelProxy',notes:['Agent、试卷、画板及审核的模型消费者不能因无单独页面而断开；部署配置未核实。']});
routes('model-pool-host','generation-proxy.ts','/_physicsos/generation/v1',`
POST|/chat/completions|44|隔离可视化文本通道 openai-compatible stream
POST|/responses|45|隔离可视化 responses 通道 stream
`,{listener:'private_generation_loopback_only',auth:'固定 protocol sentinel 不是凭据；随后必须绑定服务端注册 in-process model lease；拒绝 Origin/Cookie/sec-fetch；JSON streaming required',kind:'internal_http',mount:'const proxy = await startModelProxy(',notes:['由独立 generation routing 分配给受限 child；与普通聊天号池模型 discovery/admin API 不混同。']});
routes('notice-host','routes.ts','/physicsos/notice',`
GET|/platform-notice|134|平台须知
PUT|/platform-notice|138|编辑平台须知
POST|/platform-notice/ack|156|账号版本确认
GET|/feedback|162|反馈列表
POST|/feedback|169|提交反馈
POST|/feedback/:id/reply|173|回复反馈
GET|/feedback/stats|177|反馈统计
GET|/announcements|183|公告列表
POST|/announcements|187|发布公告
POST|/announcements/:id/retire|191|撤下公告
`);
routes('notice-host','website-routes.ts','/physicsos/notice',`
GET|/public/website|96|公开官网内容
POST|/public/website-feedback|100|官网反馈与截图提交
GET|/website|131|官网后台配置读取
PUT|/website|133|官网后台配置持久化
GET|/website-feedback|135|官网私有反馈队列
POST|/website-feedback/:id/reply|137|官网反馈回复
GET|/website-feedback/:id/images/:imageId|139|官网反馈截图读取
`,{auth:'public 路径按限流/来源；后台 live SUPER_ADMIN Cookie，图片为私有读取'});
routes('experiment-host','routes.ts','/physicsos/experiments',`
GET|/catalog|110|发布实验目录
GET|/:id/template|117|下载实验开发模板包
GET|/:id/developer-prompt|117|下载实验开发提示词
GET|/review-queue|157|实验审核队列
GET|/:id|161|实验发布状态
POST|/:id/packages|165|上传实验候选
GET|/packages/:packageId/archive|170|下载原始归档
GET|/packages/:packageId/preview|184|实验候选预览
POST|/packages/:packageId/review|189|审核候选包
POST|/:id/rollback|193|实验版本回退
`);
routes('experiment-host','routes.ts','/physicsos/experiment-assets',`
GET,HEAD|/*|237|发布实验/题目资源
GET,HEAD|/embed/*|241|实验 iframe 包装
GET,HEAD|/question/*|248|题目产物资源
OPTIONS|/*|232|资源 CORS 预检
`,{kind:'asset_http',notes:['资源归属、路径约束、内容类型与 CSP/iframe 协议属于保留能力；不能只保留 JSON API。']});
routes('experiment-host','prompt-routes.ts','/physicsos/developer-prompts',`
GET|/template|105|下载开发模板
GET|/current.md|114|当前发布提示词 Markdown
GET|/current|118|当前提示词元数据
GET|/versions/:id|123|指定发布提示词
GET|/admin|134|提示词后台
POST|/admin/draft|142|保存提示词草稿
POST|/admin/import|142|导入提示词
POST|/admin/publish|142|发布提示词
POST|/admin/activate|142|激活提示词版本
`);
routes('experiment-host','prompt-routes.ts','',`
GET|/physicsos/developers/downloads/AGENTS.md|114|开发提示词下载兼容别名
`);
routes('experiment-host','question-code-routes.ts','/physicsos/question-code',`
GET|/artifacts/:id/preview|145|本题产物预览元数据
GET|/artifacts/:id/source|145|本题产物源码包
GET|/jobs/:id|165|账号归属生成任务轮询
GET|/validation/:ticket/:digest/shell/host.html|113|验收驱动页接口
GET|/validation/:ticket/:digest/shell/wrapper.html|113|验收包装页
GET|/validation/:ticket/:digest/*|123|验收冻结候选资源
`,{baseLines:true,notes:['部署快照具备持久任务/验收路径；本地 agent-jobs 与 question-code-jobs 仍是两套、差异见 R04/R05；能力仍必须候选运行验收。']});
routes('tool-physicsos','regenerate-route.ts','',`
POST|/physicsos/question-code/regenerate|172|绕过 tutor 轮次的手动重新生成
`,{baseLines:true,mount:'webServer.register',data:dataByHost.get('experiment-host'),notes:['旧 host 的 404/503 触发前端 tutor prompt 回退，迁移时须兼容。']} );
routes('plugin-center','routes.ts','/physicsos/plugins',`
GET|/state|91|签名模块状态
PATCH|/entries/:id|96|受控启停本站签名模块
`);
routes('update-host','routes.ts','/physicsos/update',`
GET|/latest.json|102|桌面更新清单
GET|/|102|更新清单兼容入口
GET|/channels|136|更新通道列表
GET|/releases/:channel|147|通道发布列表
POST|/releases/:channel|157|登记发布
POST|/releases/:channel/:version/rollback|180|更新通道回退
POST|/releases/:channel/:version/yank|186|撤回发布
`);
routes('ops-host','routes.ts','',`GET|/physicsos/ops/metrics|49|管理运维指标`);
routes('health-host','routes.ts','',`
GET|/healthz|39|进程存活
GET|/readyz|43|依赖就绪
`,{auth:'health/readiness 专有规则；就绪不能替代业务能力验收'});
for (const [method,path,line] of [['GET','/healthz',252],['POST','/validate',253]]) {
  add({id:`worker:${method}:${path}`,kind:'worker_http',name:`隔离验收 worker ${method} ${path}`,entry:{method,path,listener:'validation_worker_private',authentication:'worker shared bearer; values never extracted'},
    consumers:[consumer('experiment-host 验收客户端',hostFile('experiment-host','question-code-validation.ts'),'requestCandidateValidation')],dependencies:['Playwright Chromium sandbox','experiment-validation/frame-plan','viewport runtime'],
    data:['data:physicsos_question_code.jobs'],verification:[validation(`${workerRoot}/tests/server.test.ts`,'worker 认证、请求、返回行为')],status:baseRevision?'wired_in_source':'in_development',evidence:[E(workerServer,path==='/healthz'?"req.url === '/healthz'":"req.url !== '/validate'")]});
}

// Newer deployed-source capabilities, kept independently of older local WIP.
if (baseRoot !== root) {
 const deployed = { baseLines:true, status:'wired_in_source', notes:['来源为协调方提供的 52807cf1 部署源码快照；本任务未直接核实生产开关或运行结果。'] };
 routes('learning-host','canvas-routes.ts','/physicsos/learning/canvases',`
GET|/capabilities|119|实验画布能力与部署模式
POST|/:id/assistant/jobs|138|实验画布 AI 助手任务
GET|/:id/assistant/jobs/:jobId|142|画布助手状态
POST|/:id/assistant/jobs/:jobId/cancel|146|取消画布助手
`,deployed);
 // Existing action dispatcher gained archive/retained lifecycle in the deployed source.
 const canvasText=source(hostFile('learning-host','canvas-routes.ts'));
 for(const action of ['archive','unarchive']) {
  const line=canvasText.split('\n').findIndex(s=>s.includes(`action === '${action}'`))+1;
  if(line)routes('learning-host','canvas-routes.ts','/physicsos/learning/canvases',`POST|/:id/${action}|${line}|画布 ${action}`,deployed);
 }
 const retainedLine=canvasText.split('\n').findIndex(s=>s.includes("'retained'"))+1;
 if(retainedLine)routes('learning-host','canvas-routes.ts','/physicsos/learning/canvases',`GET|/:id/retained|${retainedLine}|已归档或删除的保留画布`,deployed);
 routes('learning-host','whiteboard-routes.ts','/physicsos/whiteboards',`
GET|/capabilities|29|画板生命周期能力
GET|/:id/retained|31|读取保留画板
DELETE|/:id|34|删除画板
POST|/:id/archive|35|归档画板
POST|/:id/unarchive|36|取消画板归档
POST|/:id/restore|37|恢复删除画板
POST|/:id/copy|38|复制画板
`,deployed);
 routes('learning-host','index.ts','',`GET|/physicsos/learning/capabilities|205|教学工具部署模式/生命周期桥/持久化能力`,deployed);
 routes('learning-host','activity-routes.ts','',`
GET|/physicsos/activity/v1/capabilities|61|有效活跃收集能力
POST|/physicsos/activity/v1/events|64|幂等提交用户活跃事件
GET|/physicsos/admin/activity/v1/users|68|管理员用户活跃明细
GET|/physicsos/admin/activity/v1/schools|71|学校活跃排行榜
`,deployed);
 routes('learning-host','experiment-run-routes.ts','/physicsos/experiment-runs/v1',`
GET|/capabilities|85|实验运行活动能力
POST|/prepare|86|准备有效实验运行凭证
POST|/record|87|记录可核对实验运行
`,deployed);
 routes('learning-host','personal-product-state-routes.ts','/physicsos/learning/product-state',`
GET|/recent-scenes|33|最近实验生命周期分页
GET|/projects|34|学习项目生命周期分页
GET|/session-projects|35|会话所属项目分页
GET|/session-projects/:id|40|读取会话项目归属
POST|/session-projects/:id|41|幂等调整会话项目归属
GET|/recent-scenes/:id|50|单场景生命周期
POST|/recent-scenes/:id|54|最近场景 live/archive/delete/restore
GET|/projects/:id|50|单项目生命周期
POST|/projects/:id|54|项目 live/archive/delete/restore
`,deployed);
 routes('learning-host','courseware-routes.ts','/physicsos/courseware',`
GET|/embed/:ticket|47|课件 iframe 隔离包装
GET|/content/:ticket|47|票据限定课件内容
GET|/capabilities|78|课件权限/部署能力
GET|~|79|课件目录
POST|~|82|导入原始课件
GET|/:deckId|86|读取课件版本目录
POST|/:deckId/versions|87|导入新版本
POST|/:deckId/activate|88|激活课件版本
POST|/:deckId/manage|89|课件共享/归档/删除/恢复
POST|/:deckId/tickets|90|生成隔离播放票据
GET|/:deckId/source/:versionId|94|下载原始课件
GET|/:deckId/lessons|98|授课实例列表
POST|/:deckId/lessons|101|开始授课
GET|/:deckId/lessons/:lessonId|103|恢复授课实例
POST|/:deckId/lessons/:lessonId/blank-pages|104|新增课堂临时白板页
GET|/:deckId/lessons/:lessonId/pages/:slideId|105|逐页课堂笔迹
PUT|/:deckId/lessons/:lessonId/pages/:slideId|106|CAS 保存课堂笔迹
`,{...deployed,auth:'按账号/学校/TEACHER 与 off/bridge/enabled 模式；票据隔离内容与原始文件不能混同'});
 routes('model-pool-host','generation-routes.ts','/physicsos/model-pool/generation',`
GET|/state|66|独立可视化/图片生成通道脱敏状态
POST|/channels|70|创建专用生成通道
PATCH|/channels/:id|77|更新专用生成通道
DELETE|/channels/:id|81|删除专用生成通道
POST|/channels/:id/keys|84|添加生成通道凭据
POST|/channels/:id/models|89|发现生成通道模型
PATCH|/keys/:id|97|更新生成凭据
DELETE|/keys/:id|101|删除生成凭据
POST|/keys/:id/reset|104|重置生成凭据健康状态
PATCH|/settings/:purpose|110|可视化/图片 purpose 路由配置
`,{...deployed,auth:'SUPER_ADMIN；凭据不返回浏览器，独立于普通聊天号池'});
 routes('experiment-host','visual-material-routes.ts','/physicsos/visual-materials',`
GET|~|98|搜索本人/授权学校可复用素材
GET|/owned|112|本人素材管理目录
GET|/quota|122|素材配额
GET|/:id/content|129|读取授权素材内容
GET|/:id/preview.png|129|读取素材预览
GET|/:id|137|素材元数据
PATCH|/:id|141|标签/学校共享等 revision 管理
DELETE|/:id|141|软删除素材
POST|/:id/restore|141|恢复保留素材
`,deployed);
 routes('experiment-host','question-code-routes.ts','/physicsos/question-code',`POST|/jobs/:id/validate|150|同源冻结候选仅重验（不重生成/不重置预算）`,deployed);
 const sqlFile=hostFile('experiment-host','visual-material-schema.ts');
 const sql=source(sqlFile), defs=sql.match(/VISUAL_MATERIAL_TABLES = Object.freeze\(\{([\s\S]*?)\}\)/)?.[1]??'';
 for(const m of defs.matchAll(/(\w+): '([^']+)'/g))add({id:`sql:${m[2]}`,kind:'data_table',name:`normalized SQL ${m[2]}`,entry:{table:m[2],role:m[1],schema_version:2,storage:'independent normalized PostgreSQL; NOT storage-domain snapshot'},consumers:[consumer('素材目录事务仓储',hostFile('experiment-host','visual-material-postgres.ts'),'visualMaterialTableNames')],dependencies:['visual-material-host','PostgreSQL transactions','blob store and reference/quota ledger'],data:[`sql:${m[2]}`],verification:[validation(`${H}experiment-host/tests/visual-material-postgres.spec.ts`,'素材事务/索引/配额/共享隔离'),validation(`${H}experiment-host/tests/visual-material-postgres-runtime.spec.ts`,'素材真实 Postgres 适配')],evidence:[E(sqlFile,`'${m[2]}'`)]});
 for(const [id,name,file,anchor,deps,data]of [
 ['courseware','课件授课/版本/笔迹/临时白板',`${U}courseware/entry.tsx`,"key: 'physicsos-courseware'",['courseware service','teaching off/bridge/enabled capability','sandbox iframe/message protocol'],['data:physicsos_courseware_v1.catalog']],
 ['canvas-assistant','实验画布 AI 助手',`${U}canvas/api.ts`,'assistant',['canvas-assistant model','physics-workbench command verification','usage receipts'],['data:physicsos_canvas_assistant.accounts','data:physicsos_canvas.heads']],
 ['avatar','更换当前账号目录头像',`${U}SidebarFooter.tsx`,'AvatarPicker',['auth setOwnAvatar','avatar catalog','expected owner fence'],['data:physicsos_auth.users']],
 ['school-ranking','管理后台学校有效活跃排行',`${U}AdminWorkspace.tsx`,"id: 'schoolRanking'",['activity telemetry','verified experiment runs','admin activity service'],['data:physicsos_activity_v1.buckets','data:physicsos_activity_v1.receipts']],
 ['user-activity','管理后台用户活跃明细',`${U}AdminUserActivity.tsx`,'export',['admin activity API','server-derived event buckets'],['data:physicsos_activity_v1.buckets']],
 ['visual-materials','管理后台可复用素材库',`${U}AdminWorkspace.tsx`,"id: 'visualMaterials'",['visual-material API','owner/school authorization','quota and normalized SQL'],['sql:physicsos_visual_materials','sql:physicsos_visual_material_refs']],
 ['generation-channels','管理后台独立可视化/生图通道',`${U}AdminGenerationChannelsTab.tsx`,'export',['generation channels service','code-model-routing','question-code-image-channel'],['data:physicsos_generation_channels.channels','data:physicsos_generation_channels.keys','data:physicsos_generation_channels.settings']],
 ])add({id:`page:deployed.${id}`,kind:'page',name,entry:{kind:'deployed_snapshot_product_entry',value:id},consumers:[consumer('最新产品页面/组件',file,anchor)],dependencies:deps,data,verification:[],evidence:[E(file,anchor)],notes:['部署源码快照中的明确产品能力；实际开关与运行结果未由本任务核实。']});
 for(const [id,name,file,anchor,consumerFile,consumerAnchor,deps,data]of [
 ['canvas-assistant','画布助手任务/有限命令/预算与取消','canvas-assistant-service.ts','export','index.ts','new CanvasAssistantService',['canvas assistant model','rgba/command parsing','account run guard'],['data:physicsos_canvas_assistant.accounts']],
 ['courseware','课件导入转换/版本与课堂恢复','courseware-service.ts','export','index.ts','CoursewareService',['courseware security','HTML isolated embed','blob store','CAS per-page annotations'],['data:physicsos_courseware_v1.catalog']],
 ['activity','有效活跃采集/窗口聚合与排行榜','activity-service.ts','export','index.ts','ActivityService',['server timestamps','idempotent receipts','per-record storage'],['data:physicsos_activity_v1.buckets','data:physicsos_activity_v1.receipts','data:physicsos_activity_v1.state']],
 ['experiment-runs','实验预备凭证/实际运行活动记录','experiment-run-service.ts','export','index.ts','ExperimentRunService',['catalog identity','runtime proof','capability generation','activity sink'],['data:physicsos_experiment_run_v1.runs']],
 ['personal-state','账号最近实验/项目生命周期桥','personal-product-state-service.ts','export','index.ts','PersonalProductStateService',['generation CAS','idempotency receipts','archive/delete/restore','session ownership'],['data:physicsos_personal_product_state_v1.recent_scenes','data:physicsos_personal_product_state_v1.projects','data:physicsos_personal_product_state_v1.session_projects']],
 ])add({id:`background:deployed.${id}`,kind:'background_task',name,entry:{trigger:'deployed host source composition; runtime mode gates apply'},consumers:[consumer('learning host 装配',hostFile('learning-host',consumerFile),consumerAnchor)],dependencies:deps,data,evidence:[E(hostFile('learning-host',file),anchor)],verification:[]});
 add({id:'background:deployed.material-reuse',kind:'background_task',name:'素材优先搜索/按 digest 绑定任务/按需独立生图与持久化',entry:{source:'code-child tools → artifacts → material service / independent image channel'},consumers:[consumer('受限子代理素材白名单',hostFile('tool-physicsos','code-provider.ts'),'registerMaterialTools'),consumer('独立生图及素材入库',hostFile('experiment-host','question-code-image-channel.ts'),'storeGenerated')],dependencies:['visualizationChannels','generation config revision','visual material SQL/blob/quota','owner/session/generation digest binding'],data:['sql:physicsos_visual_materials','sql:physicsos_visual_material_operations','data:physicsos_generation_channels.settings','data:physicsos_question_code.artifacts'],verification:[validation(`${H}experiment-host/tests/question-code-materials.spec.ts`,'素材授权/复用/写入任务路径'),validation(`${H}experiment-host/tests/question-code-image-channel.spec.ts`,'独立图片通道与素材入库')],evidence:[E(hostFile('tool-physicsos','code-child-tools.ts'),'physics_search_visual_materials'),E(hostFile('experiment-host','question-code-image-channel.ts'),'createQuestionCodeImageAssets')]});
 add({id:'background:deployed.magnetic-validation',kind:'background_task',name:'磁场数值/运动一致性专用验收 profile',entry:{source:'question-code-validation-profile → prepareMagneticMotionValidation'},consumers:[consumer('按实验与引擎能力选择 profile',hostFile('experiment-host','question-code-validation-profile.ts'),'prepareMagneticMotionValidation')],dependencies:['physics-runtime','MagneticEngine plan identity','requiredValidationChecks','worker matching profile/version'],data:['data:physicsos_question_code.jobs','data:physicsos_question_code.validation_history'],verification:[validation(`${H}experiment-host/tests/question-code-validation-profile.spec.ts`,'磁场/力学/不支持域的 profile'),validation(`${H}tool-physicsos/tests/question-code-magnetic-prompt.spec.ts`,'磁场生成画面约束')],evidence:[E('packages/physics-runtime/src/magnetic-motion-validation.ts'),'prepareMagneticMotionValidation'&&E(hostFile('experiment-host','question-code-validation-profile.ts'))]});
}

// Concrete pages and nested workflows. Slots/panels are not fabricated URL routes.
const pages = [
['home','首页与学习对话','index.ts',"'conversation.composer.above'",'conversation.composer.above/below; main Conversation','auth-host'],
['auth','登录/注册/忘记密码','index.ts',"id: 'physicsos-auth-gate'",'shell.overlay:physicsos-auth-gate','auth-host'],
['platform-notice','平台须知确认弹窗','index.ts',"id: 'physicsos-platform-notice'",'shell.overlay:physicsos-platform-notice','notice-host'],
['lab','物理实验室/实验选择器','LabWorkspace.tsx','if (choosing)','panel:physicsos-lab; #/experiments','experiment-host'],
['lab-open','实验运行/参数/时间轴/视图/测量','LabWorkspace.tsx','buildWorkspaceRuntime','#/experiments/:templateId','experiment-host'],
['canvas','实验画布列表/工作区','canvas/register.ts','registerCanvasViews','panel:physicsos-canvas; #/canvases[/:id]','learning-host'],
['whiteboard','自由画板与 AI 生成','whiteboard-entry.tsx',"key: 'physicsos-whiteboard'",'panel:physicsos-whiteboard; #/whiteboards[/:id]','learning-host'],
['courseware','课件浏览/教师授课/逐页课堂笔迹','courseware/entry.tsx',"key: 'physicsos-courseware'",'panel:physicsos-courseware; sidebar.nav 教学入口','learning-host'],
['projects','学习项目/对话与画布归组','index.ts','key: PHYSICS_PANEL_IDS.projects','panel:physicsos-projects','learning-host'],
['record','学习记录入口（当前渲染 UsageWorkspace）','LabWorkspace.tsx',"surface === 'record'",'panel:physicsos-record','learning-host'],
['attempt-store','分支特有自测/错题/掌握度记录控制器','index.ts','createLearningRecordController(auth.userStorage','分支特有 learningRecord controller; UI read-side differs from record panel','learning-host'],
['canvas-assistant','实验画布 AI 助手任务入口','index.ts','createCanvasApi','canvas assistant UI/API task entrance','learning-host'],
['profile-seat','教师/学生学习模式的会话 profile 注入','index.ts',"name: 'conversation.input.profile'",'conversation.input.profile; server session preset policy','auth-host'],
['chat-preview','聊天中独立实验预览/导出/交接工具窗格','index.ts',"id: 'physicsos-experiment-preview'",'conversation.session.header.utilities + sidebar right pane tabs','experiment-host'],
['account-avatar','头像选择器/账号目录回写','SidebarFooter.tsx','AvatarPicker','account menu and profile avatar','auth-host'],

['paper','出卷专区','LabWorkspace.tsx',"surface === 'paper'",'panel:physicsos-paper','paper-host'],
['library','旧资源库/题库/原卷/练习交接','paper-api.ts','createPaperApi','旧 panel:physicsos-library；新快照不在 surface-store，后端题库入口保留','paper-host'],
['contribute','实验贡献规范与上传','LabWorkspace.tsx',"surface === 'contribute'",'panel:physicsos-contribute; #/experiments/contribute','experiment-host'],
['notice','反馈与公告','LabWorkspace.tsx',"surface === 'notice'",'panel:physicsos-notice','notice-host'],
['admin','角色限定管理后台','LabWorkspace.tsx',"surface === 'admin'",'panel:physicsos-admin','auth-host'],
['scene-card','聊天场景卡/本题重生成/场景交接','index.ts',"key: 'physics-scene-card'",'conversation.chat.node:physics-scene-card','experiment-host'],
['turn-card','回合尾场景卡','index.ts',"id: 'physicsos-scene-turn'",'conversation.chat.turnTail:physicsos-scene-turn','experiment-host'],
['workspace-picker','账号工作区选择/创建/重命名','index.ts',"name: 'conversation.hero.workspace'",'conversation.hero.workspace','auth-host'],
['profile','学生/教师学习模式与 preset 映射','index.ts',"name: 'conversation.hero.agentPreset'",'conversation.hero.agentPreset','auth-host'],
['profile-input','会话级 profile 输入与教师教学工具入口','index.ts',"name: 'conversation.input.profile'",'conversation.input.profile; server session preset policy','auth-host'],
['recent','最近实验与历史对话/归档','index.ts',"name: 'sidebar.workspaces'",'sidebar.workspaces','learning-host'],
];
for(const [id,name,file,line,entry,host] of pages) {
  add({id:`page:${id}`,kind:'page',name,entry:{kind:'slot_panel_or_hash',value:entry},consumers:[consumer('ui-physicsos 装配',`${U}index.ts`,'apply(ctx')],dependencies:[host,'slots','layout','sessions','workspaces'],data:dataByHost.get(host)??[],verification:refsFor(host),evidence:[E(`${U}${file}`,line)],
    notes:id==='record'?['实际 record 分支返回用量页；不能把学习控制器存在等同于错题/掌握度 UI 仍可达。']:id==='library'?['52807cf1 的 surface-store 没有 library；旧资源库页面/Android 资源库期待与题库后端需求仍保留，实际新入口待核实。']:undefined,status:['attempt-store','library'].includes(id)?'needs_verification':'wired_in_source'});
}
const webNavigation='apps/web/src/navigation.ts';
const webRouteMap=source(webNavigation);
for(const m of webRouteMap.matchAll(/'([^']+)': '([^']+)'/g))add({id:`page:wip-web${m[1]==='/'?'.root':m[1].replaceAll('/','.')}`,kind:'page',name:`本地 apps/web 路由 ${m[1]} → ${m[2]}`,entry:{kind:'independent_web_hash_route',path:m[1],surface:m[2],deploy_status:'not_deployed_checked'},consumers:[consumer('apps/web installNavigation',webNavigation,`'${m[1]}': '${m[2]}'`),consumer('apps/web Shell → product page dispatcher','apps/web/src/views/Shell.tsx',source('apps/web/src/views/Shell.tsx').includes(`surface === '${m[2]}'`)?`surface === '${m[2]}'`:'<ProductPages runtime={runtime}')],dependencies:['apps/web/src/navigation.ts','apps/web/src/product-runtime.ts','product bridge interfaces'],data:['data:product_agent.sqlite.agent_sessions','data:product_agent.sqlite.agent_events','data:product-api.projects'],status:'in_development',evidence:[E(webNavigation,`'${m[1]}': '${m[2]}'`)],notes:['并行自有 Web WIP；非 52807cf1 已部署 Harness 页路由。']});
for(const [id,path,method,file,anchor,description] of [
 ['list-sessions','/physicsos/agent/sessions','GET','apps/web/src/api/agent.ts','`${PRODUCT_API_PREFIX}/sessions`','独立 Web 会话目录'],
 ['create-session','/physicsos/agent/sessions','POST','apps/web/src/api/agent.ts',"method: 'POST', body: JSON.stringify(input)",'独立 Web 会话创建'],
 ['update-session','/physicsos/agent/sessions/:id','PATCH','apps/web/src/api/agent.ts',"method: 'PATCH', body: JSON.stringify(input)",'会话标题/归档/项目更新'],
 ['delete-session','/physicsos/agent/sessions/:id','DELETE','apps/web/src/api/agent.ts',"method: 'DELETE'",'删除 Web agent 会话'],
 ['send-message','/physicsos/agent/sessions/:id/messages','POST','apps/web/src/api/agent.ts',"${sessionPath(id)}/messages",'Agent 用户消息/附件提交'],
 ['cancel-run','/physicsos/agent/sessions/:id/cancel','POST','apps/web/src/api/agent.ts',"${sessionPath(id)}/cancel",'取消当前 agent 执行'],
 ['session-history','/physicsos/agent/sessions/:id/history','GET','apps/web/src/api/agent.ts',"${sessionPath(id)}/history",'游标/上限历史分页'],
 ['list-models','/physicsos/agent/models','GET','apps/web/src/api/agent.ts',"${PRODUCT_API_PREFIX}/models",'独立 Agent 模型目录'],
 ['select-model','/physicsos/agent/sessions/:id/model','PATCH','apps/web/src/api/agent.ts',"${sessionPath(id)}/model",'按会话选择模型'],
 ['upload-attachment','/physicsos/agent/attachments','POST','apps/web/src/api/agent.ts',"${PRODUCT_API_PREFIX}/attachments",'独立会话附件上传'],
 ['follow-events','/physicsos/agent/sessions/:id/events','GET','apps/web/src/api/agent.ts',"${sessionPath(id)}/events?after=${after}",'SSE 有序 agent 会话事件/重连'],
 ['projects-list','/physicsos/projects','GET','apps/web/src/api/agent.ts',"request<{ projects: unknown[] }>(base",'独立 Web 项目列表'],
 ['projects-create','/physicsos/projects','POST','apps/web/src/api/agent.ts',"method: 'POST', body: JSON.stringify({ title })",'独立 Web 项目创建'],
 ['projects-update','/physicsos/projects/:id','PATCH','apps/web/src/api/agent.ts',"method: 'PATCH', body: JSON.stringify({ title })",'独立 Web 项目改名'],
 ['projects-delete','/physicsos/projects/:id','DELETE','apps/web/src/api/agent.ts',"method: 'DELETE'",'独立 Web 项目删除'],
 ])add({id:`rest:wip-web.${id}`,kind:'rest',name:`本地 apps/web 产品 API · ${description}`,entry:{method,path,listener:'no apps/api/src route registration located in current captured WIP',authentication:'client uses same-origin credentialed request helper; server authorization adapter absent/not located'},consumers:[consumer('apps/web product API',file,anchor),consumer('independent contract declaration','packages/product-contracts/src/index.ts','PRODUCT_API_PREFIX')],dependencies:['apps/web/src/api/agent.ts','packages/product-contracts','packages/product-agent API adapter not connected'],data:['data:product_agent.sqlite.agent_sessions','data:product_agent.sqlite.agent_events','data:product_agent.sqlite.agent_writer','data:product-api.attachments','data:product-api.projects'],status:'in_development',evidence:[E(file,anchor),E('packages/product-contracts/src/index.ts','PRODUCT_API_PREFIX')],required:['实现真正 apps/api owner-scoped adapter 与持久 session/history/run/attachment/event semantics；验证 auth、idempotency、stream reconnect、cancel、跨账号隔离和历史迁移。'],notes:['路径从调用者请求表达式合成；服务端 endpoint 未定位，不能计为已接线/部署 REST。']});
add({id:'data_store:product_agent.sqlite',kind:'data_store',name:'本地 WIP 独立产品 Agent SQLite 数据库',entry:{file:'product-agent.sqlite',file_permissions:'root dir 0700/database 0600',journal:'WAL + synchronous FULL',writer:'single API lease with transactional fencing',status:'local WIP; no deployed apps/api runtime'},consumers:[consumer('SqliteSessionStore','packages/product-agent/src/store.ts','class SqliteSessionStore')],dependencies:['node:sqlite','product-agent API composition'],data:['data:product_agent.sqlite.agent_sessions','data:product_agent.sqlite.agent_events','data:product_agent.sqlite.agent_writer'],verification:[validation('packages/product-agent/tests/agent.test.ts','isolated runtime tests exist; not run')],status:'in_development',evidence:[E('packages/product-agent/src/store.ts','CREATE TABLE IF NOT EXISTS agent_sessions')],required:['T03/T05 确定生产仓储/备份/事务策略，验证进程中断、writer lease、跨 owner、SSE reconnect、账本一致性及与 Harness session/history/attachments 兼容。'],notes:['产品 SQLite 是未接线的 WIP 目标存储，不可据类型/包存在判断为部署持久层。']});
for(const [id,description] of [['agent_sessions','owner-scoped agent headers'],['agent_events','append-only sequence + checksum chained agent events'],['agent_writer','renewable single API writer fencing lease']])add({id:`data:product_agent.sqlite.${id}`,kind:'data_table',name:`product_agent.sqlite · ${id}`,entry:{database:'product_agent.sqlite',table:id,description,role:'persistent WIP schema'},consumers:[consumer('SqliteSessionStore SQL declaration','packages/product-agent/src/store.ts',`CREATE TABLE IF NOT EXISTS ${id}`)],dependencies:['data_store:product_agent.sqlite','SQLite WAL transactions'],data:[`data:product_agent.sqlite.${id}`],status:'in_development',evidence:[E('packages/product-agent/src/store.ts',`CREATE TABLE IF NOT EXISTS ${id}`)],required:['schema/迁移、owner/account erase、并发写入/重启恢复对照；无需复制 Harness event log 前须有迁移和历史读取证据。']});
add({id:'data:product-api.attachments',kind:'data_contract',name:'独立 Agent API 产品附件请求/引用/持久账本',entry:{storage:available('apps/api/src/resources.ts')?'apps/api ProductResources local WIP SQLite+binary blobs':'no persistent adapter found; request contract only'},consumers:[consumer('ProductAttachment contract','packages/product-contracts/src/index.ts','interface ProductAttachment'),consumer('multipart upload request','apps/web/src/api/agent.ts','FormData')],dependencies:['auth owner check','binary upload cap','attachment erasure/retention'],data:['local:attachments'],status:'in_development',evidence:[E('packages/product-contracts/src/index.ts','interface ProductAttachment')],required:['在真实 API 集成附件存储、MIME/大小/病毒策略、历史 message reference 和账号删除链后再迁移。']});
add({id:'data:product-api.projects',kind:'data_contract',name:'WIP Web 项目 HTTP 类型/工作区持久适配',entry:{storage:available('apps/api/src/workspaces.ts')?'apps/api ProductWorkspaceService reuses workspace domain; runtime unverified':'client endpoint only; API adapter not found'},consumers:[consumer('createProjectsApi','apps/web/src/api/agent.ts','createProjectsApi')],dependencies:['owner-scoped API adapter','project persistence','session/workspace assignment migration'],data:['legacy:workspaces'],status:'in_development',evidence:[E('apps/web/src/api/agent.ts','createProjectsApi')],required:['确认项目与 Harness Workspace/history 的单一 owner/id/source，提供持久实现与旧数据迁移。']});
for(const [id,name,line] of [['overview','管理概览',121],['requests','学校申请',123],['schools','学校管理',124],['users','用户管理',126],['moderation','内容安全',127],['experimentReview','实验/题库审核',129],['feedback','反馈管理',131],['website','官网管理',133],['modelPool','模型号池',137]]) {
 add({id:`page:admin.${id}`,kind:'page',name,entry:{kind:'admin_tab',value:id,role:'按 AdminWorkspace tabs 角色条件'},consumers:[consumer('AdminWorkspace tab render',`${U}AdminWorkspace.tsx`,`id: '${id}'`)],dependencies:['page:admin'],data:dataByHost.get(id==='website'||id==='feedback'?'notice-host':id==='modelPool'?'model-pool-host':'auth-host')??[],evidence:[E(`${U}AdminWorkspace.tsx`,`id: '${id}'`)],verification:refsFor(id==='website'?'notice-host':'auth-host')});
}
for(const [id,name,file,anchor,deps,data] of [
 ['school-ranking','学校有效活跃排行榜','AdminWorkspace.tsx',"id: 'schoolRanking'",['activityApi','school activity service'],['data:physicsos_activity_v1.buckets','data:physicsos_experiment_run_v1.runs']],
 ['visual-materials','账号/学校可复用素材目录及配额','AdminWorkspace.tsx',"id: 'visualMaterials'",['visualMaterialApi','visual-material SQL/blob ownership'],['sql:physicsos_visual_materials','sql:physicsos_visual_material_refs']],
 ['generation-channels','独立可视化与图片生成通道设置','AdminWorkspace.tsx',"id: 'modelPool'",['SUPER_ADMIN','generationChannelApi','independent image and visualization routing'],['data:physicsos_generation_channels.channels','data:physicsos_generation_channels.keys','data:physicsos_generation_channels.settings']],
 ])add({id:`page:admin.${id}`,kind:'page',name,entry:{kind:'conditional_admin_tab',conditions:'activity/material/model pool clients and SUPER_ADMIN flags'},consumers:[consumer('AdminWorkspace tab render',`${U}${file}`,anchor),consumer('nested workbench',`${U}AdminWorkspace.tsx`,id==='generation-channels'?'<AdminGenerationChannelsTab api={generationApi}':anchor)],dependencies:['page:admin',...deps],data,evidence:[E(`${U}${file}`,anchor)],verification:id==='school-ranking'?[validation(`${H}learning-host/tests/activity-routes.spec.ts`,'管理员学校排行/有效活跃')]:[],status:'wired_in_source',required:['用功能能力握手与 SUPER_ADMIN/owner 授权路径验证；空配置、关闭模式和跨校访问有明确状态。']});
add({id:'page:admin.users.activity',kind:'page',name:'管理员查看用户有效活跃',entry:{kind:'account_detail_subpanel',value:'users/:schoolId/:username/activity'},consumers:[consumer('AdminWorkspace users detail',`${U}AdminWorkspace.tsx`,'<AdminUserActivity api={activityApi}'),consumer('activity API',`${U}activity-api.ts`,'userDetail:')],dependencies:['page:admin.users','activityApi','effective courseware/verified experiment run policies'],data:['data:physicsos_activity_v1.buckets','data:physicsos_activity_v1.receipts'],verification:[validation(`${H}learning-host/tests/activity-routes.spec.ts`,'本人/管理员用户活跃访问边界')],evidence:[E(`${U}AdminWorkspace.tsx`,'<AdminUserActivity api={activityApi}'),E(`${U}activity-api.ts`,'userDetail:')]});
for(const [file,group] of [['AdminOverviewTab.tsx','overview'],['AdminAccountsTab.tsx','users']]) {
 for(const m of source(`${U}${file}`).matchAll(/\{ id: '([^']+)', label: t\('([^']+)'\)/g))
  add({id:`page:admin.${group}.${m[1]}`,kind:'page',name:m[2],entry:{kind:'nested_admin_tab',value:m[1]},consumers:[consumer('admin nested tab',`${U}${file}`,`id: '${m[1]}'`)],dependencies:[`page:admin.${group}`],data:dataByHost.get('auth-host'),verification:refsFor('auth-host'),evidence:[E(`${U}${file}`,`id: '${m[1]}'`)]});
}
for(const [id,name,file,needle,host] of [
 ['review.experiments','实验候选审核','AdminWorkspace.tsx',"id: 'experiments'",'experiment-host'],['review.content','题库内容管理','AdminWorkspace.tsx',"id: 'content'",'paper-host'],
 ['feedback.inbox','反馈队列','AdminWorkspace.tsx',"id: 'feedback', label",'notice-host'],['feedback.notice','平台须知编辑','AdminWorkspace.tsx',"id: 'announcements'",'notice-host'],
 ['website.feedback','官网反馈及截图','AdminWebsiteTab.tsx','feedback','notice-host'],['website.testimonials','展示反馈配置/排序/上下架','AdminWebsiteTab.tsx','testimonials','notice-host'],['website.contributors','贡献者头像/项目/排序/上下架','AdminWebsiteTab.tsx','contributors','notice-host'],
 ]) add({id:`page:admin.${id}`,kind:'page',name,entry:{kind:'admin_subworkflow',value:id},consumers:[consumer('管理员工作流',`${U}${file}`,needle)],dependencies:['page:admin'],data:dataByHost.get(host),verification:refsFor(host),evidence:[E(`${U}${file}`,needle)]});
for(const [id,name] of [['new','新建试卷'],['jobs','草稿/检查/逐题审核'],['final','定稿与导出'],['bank','题库录入与审核'],['sources','原卷与知识点标注']])
 add({id:`page:paper.${id}`,kind:'page',name,entry:{kind:'paper_tab',value:id},consumers:[consumer('PaperWorkspace',`${U}PaperWorkspace.tsx`,id==='new'?"id: 'new'":id==='jobs'?"id: 'jobs'":id==='final'?"id: 'final'":`'${id}'`)],dependencies:['page:paper','paper-host','llm','document conversion tools'],data:dataByHost.get('paper-host'),verification:refsFor('paper-host'),evidence:[E(`${U}PaperWorkspace.tsx`,32)]});
for(const [id,name,file] of [['plugin','签名模块设置','AdminPluginTab.tsx'],['prompt','开发提示词管理','AdminPromptTab.tsx'],['ops','管理操作/CSV 导入','AdminOpsTab.tsx']]) {
 const f=`${U}${file}`;
 const direct=files(U,/\.tsx?$/).filter(x=>x!==f&&source(x).includes(file.replace('.tsx','')));
 add({id:`page:admin.additional.${id}`,kind:'page',name,entry:{kind:'component',value:file},consumers:direct.map(x=>consumer('component import/reference',x,file.replace('.tsx',''))),dependencies:id==='plugin'?['plugin-center']:id==='prompt'?['experiment-host']:['auth-host'],data:dataByHost.get(id==='plugin'?'plugin-center':id==='prompt'?'experiment-host':'auth-host'),status:direct.length?'wired_in_source':'needs_verification',evidence:[E(f)],notes:direct.length?undefined:['组件存在但未发现其他产品 TS/TSX 引用，不能假定后台入口可达。']});
}
add({id:'page:official-site',kind:'page',name:'公开官网',entry:{kind:'static_html',value:'/physicsos/website/index.html; domain/root routing supplied separately'},consumers:[consumer('官网应用',`${O}apps/web/public/physicsos/website/app.js`,'loadContent')],dependencies:['notice-host','website static assets','reverse-proxy routing'],data:dataByHost.get('notice-host'),verification:[validation('scripts/website/public-content.spec.mjs','官网公开内容过滤与持久化读取'),validation('scripts/website/public-routing.spec.mjs','官网与正式产品入口路由')],evidence:[E(`${O}apps/web/public/physicsos/website/index.html`),E('scripts/deploy/website-domain-nginx.conf')],notes:['demos/official-site/admin.html 仅设计预览；正式后台由 AdminWebsiteTab 与 notice-host 提供。反代实际启用状态未检查。']});

// Enumerate every template and every permitted scene command, without auditing engines.
const templateFile=`${U}physics/experiment-templates.ts`;
const serverCatalog='packages/agent-tools/src/experiment-catalog.ts';
const serverIds=new Map([...source(serverCatalog).matchAll(/id: '([^']+)',\s*domain: '([^']+)',\s*stage: '([^']+)',\s*title: '([^']+)'/g)].map(m=>[m[1],m]));
const uiIds=new Set();
for(const m of source(templateFile).matchAll(/id: '([^']+)',\s*domain: '([^']+)',\s*stage: '([^']+)',\s*label: '([^']+)'/g)) {
 const [all,id,domain,stage,label]=m;uiIds.add(id);
 const start=m.index; const next=source(templateFile).indexOf('\n  {\n    id:',start+all.length); const body=source(templateFile).slice(start,next<0?undefined:next);
 const comingSoon=/comingSoon:\s*true/.test(body.split(/\nconst |\nexport /)[0]);
 add({id:`experiment:${id}`,kind:'experiment_entry',name:label,entry:{template_id:id,domain,stage,hash:`#/experiments/${id}`,agent_catalog:serverIds.has(id),coming_soon:comingSoon},consumers:[consumer('实验选择器/资源库',templateFile,`id: '${id}'`),...(serverIds.has(id)?[consumer('physics_list/create_experiments',serverCatalog,`id: '${id}'`)]:[])],dependencies:['physics-scene',`engine-${domain}`,'physics-workbench','viewport/runtime'],data:['session:physicsScenes','data:physicsos_learning.saved_scenes','data:physicsos_canvas.heads'],verification:['verify:tests/acceptance/audit-all-domains.mjs'],required:[`真实打开 ${id}；验证初值、参数修改、播放/暂停/复位、观察读数、存档恢复；引擎数值与视图一致。`],status:comingSoon?'in_development':'wired_in_source',evidence:[E(templateFile,`id: '${id}'`)],notes:serverIds.has(id)?undefined:['Web 模板存在；Agent catalog 未包含该 id，不能声称 Agent 可按该模板 id 创建。']});
}
for(const [id,m] of serverIds) if(!uiIds.has(id)) add({id:`experiment:agent-only:${id}`,kind:'experiment_entry',name:m[4],entry:{template_id:id,domain:m[2],agent_catalog:true,web_catalog:false},consumers:[consumer('Agent catalog',serverCatalog,`id: '${id}'`)],dependencies:['agent-tools','physics-scene'],data:['session:physicsScenes'],status:'needs_verification',evidence:[E(serverCatalog,`id: '${id}'`)],notes:['仅服务端目录发现；对应 Web runtime 可达性待补。']});
const commandFile='packages/agent-tools/src/scene-commands.ts';
for(const m of source(commandFile).matchAll(/^  ([A-Z]\w+): \{\s*domain: '([^']+)',\s*summary: '([^']+)'/gm))
 add({id:`scene-command:${m[1]}`,kind:'scene_command',name:m[3],entry:{tool:'physics_scene_command',type:m[1],domains:m[2]},consumers:[consumer('physics_scene_command COMMAND_TYPES',hostFile('tool-physicsos'), 'COMMAND_TYPES')],dependencies:['agent-tools/scene-commands','physics-scene/SceneRuntime','physics-units'],data:['session:physicsScenes'],verification:[validation('packages/agent-tools/tests/workbench-scene-commands.test.ts','命令载荷/修订与实际场景')],required:[`${m[1]} 合法数量/单位、无效载荷、expected revision/原题事实隔离、重跑模拟。`],evidence:[E(commandFile,`${m[1]}: {`)]});

const toolFiles=[hostFile('tool-physicsos'),hostFile('tool-physicsos','code-child-tools.ts')];
for(const file of toolFiles) for(const m of source(file).matchAll(/name: '(physics_[a-z_]+)'/g)) {
 const name=m[1],privateTool=file.includes('code-child-tools');
 add({id:`tool:${name}`,kind:'agent_tool',name,entry:{name,visibility:privateTool?'first-level code child only':'student PhysicsOS preset',parameters_source:E(file,`name: '${name}'`)},consumers:[consumer(privateTool?'physics-question-code provider':'physics-student preset',privateTool?hostFile('tool-physicsos','code-provider.ts'):`${O}packages/bundle/web-app/presets/physics-student.patch.yml`,privateTool?(name==='physics_write_experiment_code'?'registerWriteCodeTool':name==='physics_generate_experiment_asset'?'registerAssetTool':'registerMaterialTools'):'dsh-tool-physicsos')],dependencies:privateTool?['subagents','agentPresets','tools/structured_output','questionCodeArtifacts']:name==='physics_search_web'?['web-research','research-service','safe reader','SearXNG or explicit Bing RSS fallback']:name==='physics_generate_experiment'?['subagents','questionCodeArtifacts','questionCodeJobs','questionCodeValidation']:['agent-tools','physics-runtime','physics-verifier','sessionProjections'],data:privateTool||name==='physics_generate_experiment'?['data:physicsos_question_code.artifacts','data:physicsos_question_code.jobs','session:physicsScenes']:name==='physics_search_web'?['session:tool-events/research-sources']:['session:physicsScenes','session:physicsSolveTraces'],verification:[validation('tests/agent/headless-physics-acceptance.mjs','真实 Harness 物理工具链验收'),validation(`${H}tool-physicsos/tests/code-generation.spec.ts`,'代码生成预算、隔离、失败与产物')],required:[`${name} 通过真实 model/tool 执行、持久记录恢复与权限限制；不以 mock 响应替代结果验收。`],status:cache.get(file)?.source_plane?.startsWith('coordinator_deployed_')?'wired_in_source':name.includes('generate')||name==='physics_search_web'?'in_development':'wired_in_source',evidence:[E(file,`name: '${name}'`)]});
}
add({id:'tool:structured_output',kind:'agent_tool',name:'structured_output（内部代码结果）',entry:{visibility:'private code child; metadata/result schema'},consumers:[consumer('代码子代理白名单检查',hostFile('tool-physicsos','code-provider.ts'),"name !== 'structured_output'")],dependencies:['subagents/startInProcessRun','tool structured output','agent loop'],data:['session:child-tool-events'],verification:[validation(`${H}tool-physicsos/tests/code-generation.spec.ts`,'子代理结果和工具隔离')],evidence:[E(hostFile('tool-physicsos','code-provider.ts'),224)]});
add({id:'tool:ask_user_question',kind:'agent_tool',name:'澄清缺失条件/题图歧义',entry:{visibility:'physics-student preset'},consumers:[consumer('学生预设',`${O}packages/bundle/web-app/presets/physics-student.patch.yml`,'dsh-tool-ask-user')],dependencies:['userQuestions','session prompt/response','remote event/respond'],data:['session:question-events'],verification:[validation('tests/agent/headless-physics-acceptance.mjs','工具链与问答协议')],evidence:[E(`${O}packages/bundle/web-app/presets/physics-student.patch.yml`,60)]});

// Decorated RPC service methods. Default namespace is the service key; the
// policy uses additional legacy aliases. Preserve the distinction explicitly.
const rpcPaths=[
 'api/session-controller/src/index.ts','api/session-controller/src/file-references.ts','api/session-controller/src/skill-catalog.ts',
 'api/workspace-controller/src/index.ts','api/workspace-controller/src/directory-picker.ts','api/workspace-files/src/index.ts',
 'api/account-controller/src/index.ts','api/settings-controller/src/index.ts','api/settings-controller/src/credentials.ts',
 'api/job-controller/src/index.ts','api/terminal-controller/src/index.ts','preset/agent-preset-registry/src/index.ts',
 'subagent/subagent/src/index.ts','goal/goal/src/index.ts','schedule/schedule/src/index.ts',
 'boot/plugin-manager/src/index.ts','host/plugin-inventory/src/index.ts','llm/llm/src/index.ts','client/file-upload/src/index.ts',
 'client/ui-plugin-manager/src/index.ts','interaction/commands/src/index.ts','feedback/message-feedback/src/index.ts',
 'feedback/command-feedback/src/index.ts','document/office-to-pdf/src/index.ts','interaction/permission-presets/src/index.ts',
 'context/session-reference/src/index.ts','extensions/cordis-host-runner/src/index.ts','experimental/api-speech-to-text/src/index.ts',
];
const rpcProductNamespaces=new Set(['session','workspace','account','agentPresets','fileUploads','subagents','jobs','settings','credentials','llm']);
for(const path of rpcPaths) {
 const overlay=`${O}packages/${path}`,vendor=`${V}packages/${path}`;
 const file=existsSync(resolve(root,overlay))?overlay:vendor;
 const text=source(file); if(!text)continue;
 const namespace=text.match(/namespace:\s*'([^']+)'/)?.[1]??text.match(/super\(ctx,\s*'([^']+)'/)?.[1];
 for(const m of text.matchAll(/@Remote(?:\(([^\n]*?)\))?\s*(?:async\s+)?([a-zA-Z_]\w*)\s*\(/g)) {
  const method=m[1]?.match(/^'([^']+)'$/)?.[1]??m[2];
  const ns=namespace??'unresolved'; const stream=(m[1]??'').includes('stream');
  const direct=[];
  for(const c of apiFiles) {
   const s=source(c),needle=`${ns}/${method}`;
   if(s.includes(needle))direct.push(consumer('产品客户端显式 RPC',c,needle));
  }
  const ancillary=['terminal','schedule','pluginRegistryProbe','pluginManager','permissionPresets','speechToText'].some(s=>ns.toLowerCase().includes(s.toLowerCase()));
  add({id:`rpc:${ns}.${method}`,kind:'session_rpc',name:`${ns}.${method}`,entry:{method:stream?'STREAM':'POST',path:namespace?`/api/${ns}/${method}`:null,rpc_namespace:ns,rpc_method:method,transport:stream?'remote.mux stream subscription':'Typert gateway unary; legacy aliases evaluated by auth api-policy',namespace_evidence:namespace?'service declaration':'unresolved'},consumers:direct,dependencies:['connection','typertGateway','auth-host/api-policy',ns],data:['session:event-log/projections',...(ns==='workspace'?['legacy:workspaces']:[])],verification:[validation(`${H}auth-host/tests/api-policy.spec.ts`,'RPC 归属、账号与方法策略')],required:[`核对 ${ns}.${method} Gateway 元数据/旧别名与真实客户端；验证账号隔离、read token 限制、角色、停用后连接失效及重连。`],status:namespace===undefined?'needs_verification':direct.length?'wired_in_source':ancillary?'upstream_only':rpcProductNamespaces.has(ns)?'wired_in_source':'needs_verification',evidence:[E(file,`@Remote`,[...text.slice(0,m.index).matchAll(/@Remote/g)].length)],notes:[...(direct.length?[]:['未在产品客户端显式字符串匹配到该方法；服务依赖/生成的客户端调用另查，不据此删除。']),...(ancillary?['仅上游接口附带候选；本站签名模块与内部 subagent/jobs 依赖必须先排除。']:[])]});
 }
}
for(const [method,path,file,needle,name] of [
 ['WS','/api/remote.mux',`${V}packages/client/connection/src/rpc-host.ts`,'API_PATH','会话流/投影/交互事件多路复用'],
 ['POST','/api/session/uploadFileBinary',`${K}core/DefaultMobileClient.kt`,'session/uploadFileBinary','安卓期待的旧二进制上传兼容入口（实际服务映射待核）'],
 ['POST','/api/respond',hostFile('auth-host','api-policy.ts'),"method === 'respond'",'用户问题/审批响应'],
 ['GET','/api/session/export',hostFile('auth-host','api-policy.ts'),"method === 'session.export'",'历史会话导出兼容入口'],
 ]) add({id:`transport:${method}:${path}`,kind:'transport',name,entry:{method,path},consumers:[consumer('Android/桌面/Web 共用 transport',file,needle)],dependencies:['auth-host/api-policy','connection','session controller','attachments'],data:['session:event-log/projections','local:attachments'],verification:[validation(`${H}auth-host/tests/api-policy.spec.ts`,'共享传输 admission')],status:'needs_verification',evidence:[E(file,needle)],notes:['专用传输/兼容入口；准确匹配路径与来源实现见证据，不能等同普通 REST。']});

// Independent API WIP, observed during the same coordinated implementation.
function appRoutes(file,prefix,rows){if(!available(file))return;for(const row of rows.trim().split('\n').filter(Boolean)){const[method,tail,line,name]=row.split('|');const path=prefix+(tail==='~'?'':tail);add({id:`http:wip-api:${method}:${path}`,kind:'rest',name:`自有 API WIP · ${name}`,entry:{method,path,listener:'apps/api runtime route registry; candidate startup not verified',authentication:'ProductIdentity/AuthService per request; read/write token and owner fences must be checked'},consumers:[consumer('apps/api route handler',file,Number(line)),consumer('apps/api fixed route composition','apps/api/src/runtime.ts','export async function createProductApi')],dependencies:['apps/api/runtime','product-agent','product resources','domain host compatibility'],data:['data:product_agent.sqlite.agent_sessions','data:product_agent.sqlite.agent_events','data:physicsos_auth.api_resources'],verification:[],required:[`${method} ${path} 真实 candidate 请求，检查服务装配/响应字段/账号边界与原客户端协议一致；当前仅源码接线。`],status:'in_development',evidence:[E(file,{baseLine:Number(line)}),E('apps/api/src/runtime.ts','export async function createProductApi')],notes:['与 52807cf1 部署入口区分，属协调中的新 WIP；不据此停止旧 RPC 或旧资源接口。']});}}
appRoutes('apps/api/src/agent-routes.ts','/physicsos/agent',`
GET|/models|119|产品模型目录
POST|/attachments|126|multipart 附件上传
GET|/attachments/:id|135|账号附件下载
GET|/sessions|143|会话列表
POST|/sessions|149|创建会话
POST|/sessions/:id/messages|173|排队/打断用户消息
POST|/sessions/:id/cancel|185|取消会话执行
GET|/sessions/:id/history|191|消息历史分页
GET|/sessions/:id/events|201|SSE 订阅/重连
GET|/sessions/:id|207|读取会话
PATCH|/sessions/:id/model|212|选择会话模型
PATCH|/sessions/:id|222|会话配置/归档/项目
DELETE|/sessions/:id|238|删除会话
`);
appRoutes('apps/api/src/project-routes.ts','/physicsos/projects',`
GET|~|33|项目列表
POST|~|37|新建项目
PATCH|/:id|48|项目重命名
DELETE|/:id|57|删除项目
`);
appRoutes('apps/api/src/mobile-routes.ts','/physicsos/mobile/v1',`
POST|/auth/login|99|Android grant 登录
POST|/auth/register|100|Android grant 注册
POST|/auth/login/2fa|101|Android 第二因子登录（分支顺序待验）
POST|/auth/refresh|102|刷新移动 grant
POST|/auth/logout|103|撤销移动 grant
GET|/auth/me|107|当前移动账号
GET|/auth/devices|113|移动设备列表
DELETE|/auth/devices/:id|114|撤销移动设备
PATCH|/auth/profile|115|移动公开资料
POST|/auth/password|116|移动密码修改
DELETE|/auth/account|117|移动账号删除
POST|/password-reset/*|120|密码重置占位拒绝（503）
GET|/account/export|124|分段账号导出 manifest/分页
GET|/learning/attempts|146|Android 作答列表
GET|/learning/scenes|147|Android 场景列表
GET|/learning/scenes/:id|148|单场景读取
PUT|/learning/scenes/:id|149|场景幂等写入
DELETE|/learning/scenes/:id|149|场景删除与 idempotency header
PATCH|/learning/scenes/:id|157|场景更新
GET|/learning/canvases/metadata|165|画布 metadata 导出
GET|/learning/canvases/objects|166|画布对象索引导出
GET|/learning/canvases/objects/:id|167|画布对象导出
GET|/classes|176|班级 memberships（外层长度条件待验）
GET|/classes/:classId/assignments|179|班级作业目录
GET|/classes/:classId/assignments/:assignmentId/submission|180|本人提交回执（list 分支先匹配待验）
POST|/classes/:classId/assignments/:assignmentId/submission|181|提交作业（与 Android PUT 契约待核对）
`);
appRoutes('apps/api/src/learning-routes.ts','/physicsos/learning',`
GET|/attempts|48|个人作答分页
POST|/attempts|49|记录作答
GET|/scenes|57|个人存档场景
GET|/scenes/:id|58|单场景读取
PUT|/scenes/:id|59|同步场景
DELETE|/scenes/:id|63|删除场景
GET|/product-state/recent-scenes|70|最近实验生命周期
GET|/product-state/projects|73|项目生命周期列表
GET|/product-state/projects/:id|76|项目生命周期详情
POST|/product-state/projects/:id/:action|77|项目生命周期变更
GET|/product-state/sessions|78|会话项目映射
GET|/product-state/sessions/:id|79|读取会话项目映射
PUT|/product-state/sessions/:id|80|变更会话项目映射
`);
const localMobileGateway=available('apps/api/src/mobile-routes.ts')&&source('apps/api/src/runtime.ts').includes("path: '/physicsos/mobile/v1'");
for(const item of capabilities.filter(c=>c.id.startsWith('rest:wip-web.'))){if(available('apps/api/src/runtime.ts')){item.entry.listener='apps/api mountProductRoutes present in local WIP; candidate not verified';item.entry.authentication='apps/api per-request identity/owner admission declared; candidate behavior unverified';item.dependencies=['apps/api route/runtime source','packages/product-contracts','packages/product-agent','ProductResources/ProductWorkspaceService'];item.notes=['客户端期待路径与本地新增 apps/api handler 已分别记录；精确 method/body/response mapping、装配启动与旧数据兼容仍待验，参见 http:wip-api 条目。'];}else item.notes.push('本快照未发现 apps/api mountProductRoutes。');}
for(const table of ['resource_writer','product_attachments','product_attachment_sessions'])if(available('apps/api/src/resources.ts'))add({id:`data:product_resources.sqlite.${table}`,kind:'data_table',name:`product-resources.sqlite.${table}`,entry:{database:'product-resources.sqlite',table,storage:'local WIP SQLite transaction/renewable writer lease'},consumers:[consumer('ProductResources DDL','apps/api/src/resources.ts',`CREATE TABLE IF NOT EXISTS ${table}`)],dependencies:['ProductResources','owner/session file bindings','SQLite WAL'],data:[`data:product_resources.sqlite.${table}`],status:'in_development',evidence:[E('apps/api/src/resources.ts',`CREATE TABLE IF NOT EXISTS ${table}`)],required:['真实上传/下载/历史 model parts/删除引用与账号删除、重启 writer lease、失败持久化和旧附件兼容。']});

// Every Android product route literal is retained even where its versioned
// server adapter is only local WIP or does not yet match the client. Expressions are code, never user data.
const androidSources=files(K,/\.kt$/);
const mobilePaths=new Map();
for(const file of androidSources) {
 const lines=source(file).split('\n');
 for(let i=0;i<lines.length;i++) for(const m of lines[i].matchAll(/"((?:auth|account|learning|library|classes|notices|experiments|devices)\/[A-Za-z0-9_/?${}.=+%&:()\-]+)"/g)) {
  const raw=m[1]; if(raw.startsWith('learning.http.')||raw.startsWith('learning.value'))continue;
  if(!mobilePaths.has(raw))mobilePaths.set(raw,[]);
  mobilePaths.get(raw).push(consumer('Android 调用/路由构造',file,i+1,'client_path_literal'));
 }
}
for(const [raw,consumers] of mobilePaths) add({id:`android-api:${raw}`,kind:'android_api',name:raw,entry:{path:`/physicsos/mobile/v1/${raw}`,method:'see_client_evidence; not inferred from path',server_gateway_found:localMobileGateway,server_mapping_verified:false},consumers,dependencies:[localMobileGateway?'apps/api mobile/v1 gateway (local WIP; mapping unverified)':'mobile versioned gateway not located','auth mobile grant services','legacy session RPC','Android AccountIsolation'],data:['android:Room','data:physicsos_auth.mobile_grants'],verification:[],required:['由 Windows 真机和隔离服务端验证对应 mobile/v1 路径；补版本网关、状态映射、refresh/撤销、owner 隔离、离线重放及幂等回执。'],status:'needs_verification',evidence:consumers.map(c=>c.evidence),notes:[localMobileGateway?'客户端期待路径；本地 WIP 已有 /physicsos/mobile/v1 网关，但 handler 存在不证明本路径/method/响应已匹配。部分 GET/PUT/POST、password-reset、root classes 分支存在静态不一致。':'这是客户端期待的 API；领域 facade 不能替代版本网关注册/运行证据。']});
for(const [method,path,file,anchor] of [
 ['POST','auth/login','core/DefaultAuthRepository.kt','authenticate("auth/login"'],['POST','auth/register','core/DefaultAuthRepository.kt','authenticate("auth/register"'],['POST','auth/login/2fa','core/DefaultAuthRepository.kt','authenticate("auth/login/2fa"'],['POST','auth/refresh','core/DefaultAuthRepository.kt','policy.mobile("auth/refresh")'],['POST','auth/logout','core/DefaultAuthRepository.kt','policy.mobile("auth/logout")'],['GET','auth/me','core/DefaultAuthRepository.kt','requestOwned("GET", "auth/me"'],['DELETE','auth/account','core/DefaultAuthRepository.kt','requestOwned("DELETE", "auth/account"'],['GET','account/export','core/DefaultAuthRepository.kt','requestOwned("GET", "account/export"'],['GET','auth/schools?q=:query&limit=20','feature/auth/AuthViewModel.kt','"auth/schools?q='],['POST','auth/password-reset/request','feature/auth/AuthViewModel.kt','"auth/password-reset/request"'],['POST','auth/password-reset/submit','feature/auth/AuthViewModel.kt','"auth/password-reset/submit"'],['GET','classes','feature/classes/ClassesViewModel.kt','if (classId == null) "classes"'],['PUT','classes/:classId/assignments/:assignmentId/submission','feature/classes/ClassesViewModel.kt','graph.sync.enqueue("PUT", submissionPath'],['GET','learning/scenes','feature/experiments/ExperimentRepository.kt','"learning/scenes$query"'],['GET','learning/scenes/:sceneId','feature/experiments/ExperimentRepository.kt','"learning/scenes/${checkedId(sceneId)}"'],['DELETE','learning/scenes/:sceneId','feature/records/RecordsViewModel.kt','graph.sync.enqueue("DELETE", path'],['POST','notices/platform/ack','feature/home/HomeScreen.kt','"notices/platform/ack"'],
 ])add({id:`android-wire:${method}:${path}`,kind:'android_api',name:`Android ${method} ${path}`,entry:{method,path:`/physicsos/mobile/v1/${path}`,method_evidence:'actual call or exact common helper call',server_gateway_found:localMobileGateway,server_mapping_verified:false},consumers:[consumer('Android concrete wire call',`${K}${file}`,anchor)],dependencies:['Android HttpTransport/AccountIsolation','mobile/v1 mapping','offline idempotency and grant refresh'],data:['android:Room','data:physicsos_auth.mobile_grants'],status:'needs_verification',evidence:[E(`${K}${file}`,anchor)],required:['Windows 真机使用原客户端调用；核对与 API WIP method、body、response、owner incarnation 和 grant 撤销。'],notes:['此项补精确方法；与 path-expression 候选条目交叉引用，不能把两种视图相加作为独立产品功能数。']});
for(const m of source(`${K}navigation/Destinations.kt`).matchAll(/const val (\w+) = "([^"\n]+)"/g)) add({id:`page:android.${m[1].toLowerCase()}`,kind:'android_page',name:m[1],entry:{route:m[2]},consumers:[consumer('Compose NavHost',`${K}navigation/PhysicsApp.kt`,`Destinations.${m[1]}`)],dependencies:['Android AppGraph','DefaultMobileClient','RoomLocalStore','AccountIsolation'],data:['android:Room'],verification:[],required:['Windows 真机覆盖实际屏幕/导航/网络错误与离线状态；本任务没有 Android 构建或性能结论。'],evidence:[E(`${K}navigation/Destinations.kt`,m[0])],status:'needs_verification'});
for(const [id,name,file,anchor,deps,data] of [
 ['android-mobile-auth-contract','分支 Android grant DTO/刷新/设备/账号删除 wire contract',`${H}auth-host/src/mobile.ts`,'mobileLoginWire',['DefaultAuthRepository token exchange/refresh/logout/deleteAccount','AuthService.loginMobile/registerMobile/loginMobileTwoFactor/refreshMobile/deleteMobileAccount'],['data:physicsos_auth.mobile_grants','data:physicsos_auth.mobile_token_index','data:physicsos_auth.account_deletions','data:physicsos_auth.devices']],
 ['android-mobile-learning','安卓 attempt/scene/canvas 学习数据 facade',`${H}learning-host/src/mobile.ts`,'createMobileLearning',['DefaultMobileClient','RoomLocalStore','DefaultSyncCoordinator','owner-scoped cookie/grant facade'],['data:physicsos_learning.attempts','data:physicsos_learning.saved_scenes','data:physicsos_canvas.heads']],
 ['android-mobile-classes','安卓班级/作业服务 facade',`${H}class-host/src/mobile.ts`,'createMobileClasses',['Android ClassesViewModel','teacher/student class host adapter'],['data:physicsos_class.classes','data:physicsos_class.memberships','data:physicsos_class.assignments','data:physicsos_class.submissions']],
 ['android-mobile-paper','安卓作业/题目/图形服务 facade',`${H}paper-host/src/mobile.ts`,'createMobilePaper',['Android Files/Classes screens','class target figure transport'],['data:physicsos_paper.jobs','data:physicsos_paper.bank_items']],
 ['session-persistence','Session event log/format 持久化和历史重放',`${O}packages/session/session-persistence-jsonl/src/index.ts`,'export',['Android SessionProtocol/ChatPersistence','desktop sidecar','Web Session UI','physics scenes/solve traces'],['session:event-log','session:physicsScenes','session:physicsSolveTraces']],
 ['attachment-references','附件持久对象/会话引用/擦除屏障',`${O}packages/attachment/attachment-local/src/reference-store.ts`,'export',['file-upload','session references','paper image intake','account delete/export'],['local:attachments','data:physicsos_auth.account_deletions']],
 ['attachment-transfer','Web/桌面/Android 上传、binary receipts 与 prompt binding',`${O}packages/client/file-upload/src/index.ts`,'uploadStream',['Android uploadFileBinary','Web composer upload','desktop bridge'],['local:attachments','session:event-log']],
 ['workspace-controller','Workspace/RPC/Android 会话归档和项目空间',`${O}packages/workspace/workspace/src/index.ts`,'export',['StudyProjects','Android archive/unarchive RPC','Web workspace UI'],['legacy:workspaces','data:physicsos_auth.api_resources']],
 ].filter(([, , file])=>source(`branch:${file}`))) add({id:`dependency:branch.${id}`,kind:'runtime_dependency',name,entry:{scope:'branch-specific integration; HEAD tree, not 52807cf1 source'},consumers:[{name:'branch consumer map',relation:'coordinator-declared-delivered_android_or_related_dependency',evidence:E(`branch:${file}`,anchor)}],dependencies:deps,data,status:'needs_verification',evidence:[E(`branch:${file}`,anchor)],required:['与最新 courseware/activity/auth/resource API 按领域逐项整合；检查版本兼容、存储迁移、Android Windows 真机离线/重试与账号隔离，未完成不得删除。'],notes:['分支能力由协调方确认需保留；部署快照未包含并不意味着无消费者或可删。']});
for(const file of files('apps/desktop/src-tauri/src',/\.rs$/)) for(const m of source(file).matchAll(/#\[tauri::command\]\s*(?:pub\s+)?(?:async\s+)?fn\s+(\w+)/g)) {
 const name=m[1];
 add({id:`desktop-command:${name}`,kind:'desktop_api',name,entry:{protocol:'Tauri invoke',command:name},consumers:[consumer('Tauri invoke handler','apps/desktop/src-tauri/src/lib.rs',name),...files('packages/platform-bridge/src',/^(?!.*test).*\.ts$/).filter(f=>source(f).includes(`'${name}'`)).map(f=>consumer('platform-bridge',f,`'${name}'`))],dependencies:['Tauri native shell','local web host / sidecar'],data:['local:desktop-storage','local:sidecar-session'],verification:files('apps/desktop',/\.test\.mjs$/).map(f=>validation(f,'桌面壳层行为/sidecar 回归')),status:'needs_verification',evidence:[E(file,name)]});
}
for(const name of ['session/create','session/send','run/cancel','run/resume']) add({id:`desktop-sidecar:${name}`,kind:'desktop_api',name,entry:{protocol:'sidecar JSON-RPC',method:name},consumers:[consumer('Rust sidecar request','apps/desktop/src-tauri/src/sidecar.rs','pub async fn request'),consumer('sidecar dispatcher','apps/desktop/sidecar/bridge.mjs',`case '${name}'`)],dependencies:['legacy /api RPC','/api/remote.mux','local Harness web host','platform session credential handoff'],data:['session:event-log/projections'],verification:[validation('apps/desktop/sidecar/bridge.test.mjs','sidecar JSON-RPC 协议'),validation('apps/desktop/sidecar/bridge.live.test.mjs','真实本地 host 的 sidecar 路径')],status:'needs_verification',evidence:[E('apps/desktop/sidecar/bridge.mjs',`case '${name}'`)]});

for(const [id,name,file,anchor,consumerFile,consumerAnchor,deps,data] of [
 ['wip-product-agent','独立 Agent 执行循环/队列/上下文/取消/历史恢复','packages/product-agent/src/agent.ts','export','apps/api/src/runtime.ts','createProductAgentService',['ProductSessionStore','model gateway','physics tools','owner active signal','model usage receipts'],['data:product_agent.sqlite.agent_sessions','data:product_agent.sqlite.agent_events']],
 ['wip-generation-executor','自有 Agent 到现有任务/产物/验收权威桥','apps/api/src/generation.ts','productGenerationExecutor','apps/api/src/runtime.ts','productGenerationExecutor',['physicsosGeneration','questionCodeArtifacts','generateCodeCandidate','TaskStore/lease/validation publication'],['data:physicsos_question_code.jobs','data:physicsos_question_code.artifacts','data:physicsos_question_code.generation_tasks']],
 ['wip-session-projections','自有会话到审核/用量只读投影及持久发布端口','apps/api/src/session-bridge.ts','ProductSessionBridge','apps/api/src/runtime.ts','ProductSessionBridge',['legacy usage/moderation projections','generation event idempotency','product Agent appendHostEvent'],['data:product_agent.sqlite.agent_events','data:physicsos_usage.sessions','data:physicsos_auth.moderation_cursors']],
 ['wip-modules','本站受控模块开关到独立 API 路由装配','apps/api/src/modules.ts','class ProductModules','apps/api/src/runtime.ts','ProductModules',['plugin center signed catalog','module manager route registration/dispose','identity admission'],['data:physicsos_plugin_center.enablement']],
 ])if(available(file))add({id:`background:${id}`,kind:'background_task',name,entry:{source:file,trigger:'local WIP composition; candidate not run'},consumers:[consumer('local WIP product runtime',consumerFile,consumerAnchor)],dependencies:deps,data,status:'in_development',evidence:[E(file,anchor)],verification:[],required:['按相同用户路径验证实际依赖激活、事务/发布、旧数据兼容、取消/重启/迟到回调/配额/权限撤销；未验证前旧消费者不退出。']});
const background=[
 ['question-code-child','受限实验代码子任务',hostFile('tool-physicsos','code-generation.ts'),'generateQuestionCode',hostFile('tool-physicsos'),'generateQuestionCode','wired_in_source',['subagents','agentPresets','structured_output','code checkpoints','artifact service'],['data:physicsos_question_code.artifacts','data:physicsos_question_code.jobs','session:physicsScenes']],
 ['question-code-jobs','host 持久生成任务/epoch/取消/过期',hostFile('experiment-host','question-code-jobs.ts'),'class QuestionCodeJobs',hostFile('experiment-host'),'new QuestionCodeJobs','wired_in_source',['storageDomain','validation tickets'],['data:physicsos_question_code.jobs']],
 ['root-task-store','根 TaskStore 与任务事件 outbox','packages/agent-jobs/src/store.ts','class TaskStore','packages/agent-jobs/src/index.ts','TaskStore','in_development',['JobTable','EventTable','durable adapter not found'],['root:agent-jobs.tasks','root:agent-jobs.events']],
 ['validation-worker','隔离浏览器验收/帧规划/截图/裁决',workerServer,'startValidationWorker',hostFile('experiment-host','question-code-validation.ts'),'requestCandidateValidation','wired_in_source',['Chromium with sandbox','Playwright','same engine viewport runtime','app candidate ticket route'],['data:physicsos_question_code.jobs']],
 ['search-research','搜索/安全正文读取/引用整理','packages/web-research/src/research.ts','researchQuestion',hostFile('tool-physicsos','research-service.ts'),'createResearchService','wired_in_source',['SearXNG','Bing RSS explicit fallback','SSRF-safe reader','sourceId citations'],['session:tool-events/research-sources']],
 ['paper-pipeline','出卷起草/检查/题图/修复/替题/重启恢复',hostFile('paper-host','pipeline.ts'),'class PaperPipeline',hostFile('paper-host'),'new PaperPipeline','wired_in_source',['llm','physics runtime/verifier','question-paper','exam-standard','document renderer'],dataByHost.get('paper-host')],
 ['whiteboard-generation','画板模型生成/取消/保存',hostFile('learning-host','whiteboard-service.ts'),'generate(',hostFile('learning-host'),'new WhiteboardService','wired_in_source',['whiteboard model','canvas blob store','usage receipts'],['data:physicsos_whiteboard.accounts']],
 ['moderation-review','会话扫描/模型内容审核/人工队列',hostFile('auth-host','moderation/runtime.ts'),'ModerationRuntime',hostFile('auth-host'),'ModerationRuntime','wired_in_source',['session history','model router','account connections/runs','usage outbox'],['data:physicsos_auth.moderation_cases','data:physicsos_auth.moderation_cursors','data:physicsos_auth.moderation_settings']],
 ['usage-projector','会话/子代理用量投影与补偿',hostFile('learning-host','usage-runtime.ts'),'class UsageRuntime',hostFile('learning-host'),'UsageRuntime.create','wired_in_source',['session history','owner mapping','session subscriptions'],dataByHost.get('learning-host')],
 ['model-usage-outbox','试卷/审核模型 receipt 重试投递','packages/model-usage-outbox/src/index.ts','ModelUsageOutbox',hostFile('paper-host'),'new ModelUsageOutbox','wired_in_source',['paper/auth usage_receipts','physicsosUsage sink'],['data:physicsos_paper.usage_receipts','data:physicsos_auth.usage_receipts','data:physicsos_usage.receipts']],
 ['learning-sync','学习/最近场景前端补同步',`${U}sync-retry.ts`,'startSyncRetry',`${U}index.ts`,'startSyncRetry','wired_in_source',['account localStorage','learning API','surface/attempt stores'],['data:physicsos_learning.attempts','data:physicsos_learning.saved_scenes']],
 ['android-outbox','安卓 WorkManager 账号隔离离线队列',`${K}core/SyncWork.kt`,'class',`${K}core/DefaultSyncCoordinator.kt`,'scheduler.enqueue','needs_verification',['Room outbox','stable idempotency key','access lease/refresh','Windows runtime'],['android:Room.outbox']],
 ['shared-state','跨实例限流和一次性响应台账',hostFile('shared-state-host'),'ctx.provide',hostFile('auth-host'),'LIMITER_SERVICE','wired_in_source',['Redis or explicit memory backend','rate limiter','once ledger'],['redis:rate-limit-and-once']],
 ['account-erasure','分支特有跨域账号删除/撤销/附件引用清理',`worktree:${H}auth-host/src/account-erasure.ts`,'interface AccountErasure',`worktree:${H}auth-host/src/service.ts`,'async deleteMobileAccount(','needs_verification',['mobile facade erasure','attachments/reference barrier','class/learning/canvas erasure fences'],['data:physicsos_auth.mobile_grants','data:physicsos_auth.mobile_token_index','data:physicsos_auth.account_deletions','data:physicsos_class.erased_accounts','data:physicsos_learning.erased_accounts','data:physicsos_canvas.erased_accounts']],
];
for(const [id,name,file,anchor,cf,ca,status,deps,data] of background) add({id:`background:${id}`,kind:'background_task',name,entry:{source:file,trigger:'参见源文件与消费者；存在方法不等于定时调度已启动'},consumers:[consumer('真实调用/装配/导出',cf,ca,id==='root-task-store'?'export_only_no_runtime_caller_verified':'source_composition')],dependencies:deps,data,verification:files(posix.dirname(posix.dirname(file)),/\.(?:test|spec)\.[cm]?[jt]sx?$/).slice(0,20).map(f=>validation(f,`${name} 相关源码测试`)),required:[`${name}：运行触发、失败/取消、重启恢复、去重、迟到回调与 owner 检查；对外状态必须由同一持久事实产生。`],status,evidence:[E(file,anchor)]});

// Non-domain records and storage whose removal would strand retained data.
for(const [id,name,file,anchor,consumers,deps] of [
 ['session:event-log/projections','历史 Session 日志与投影重放',`${O}packages/session/session-persistence-jsonl/src/index.ts`,'export', ['Web 会话','Android chat','desktop sidecar','physicsScenes','usage/moderation'],['session format generations','attachments reference tracking','JSONL/SQLite persistence selected by profile']],
 ['session:physicsScenes','physics/scene → physicsScenes 与场景卡',hostFile('tool-physicsos'),'sessionProjections.register', ['scene card','turn tail','Lab mirror','regenerate ownership'],['sessionProjections','event catalog','scene revision/source digest']],
 ['session:physicsSolveTraces','physics/solve-trace → physicsSolveTraces',hostFile('tool-physicsos'),"register<'physicsSolveTraces'",['analysis/verification evidence','session history'],['session event catalog','runtime verifier']],
 ['local:attachments','附件文件/归属引用/擦除屏障',`${O}packages/attachment/attachment-local/src/reference-store.ts`,'export',['chat upload','paper images','official website feedback screenshots','account export/erase'],['attachments','reference barrier','file store','normalization/sharp/pdf']],
 ['legacy:workspaces','账号工作区/对话归档/排序/名称',`${O}packages/workspace/workspace/src/index.ts`,'export',['StudyProjects','WorkspacePanel','recent sessions','Android archive'],['workspace registry','storage backend','auth api_resources']],
 ['local:learning-checkpoints','大场景 checkpoint 文件',hostFile('learning-host','checkpoint-store.ts'),'export',['learning service','mobile scene restore'],['filesystem','owner scoped checkpoint references']],
 ['local:canvas-blobs','画布内容寻址对象与引用',hostFile('learning-host','canvas-blob-store.ts'),'export',['canvas service','whiteboard images'],['filesystem','digest verification','GC reservations and receipts']],
 ['local:code-packages','生成源码/独立 renderer/素材包',hostFile('experiment-host','question-code-service.ts'),'QuestionCodeArtifactService',['preview/source','validation worker','chat card'],['archives','content hashes','image-generation','artifact ownership']],
 ['root:agent-jobs.tasks','根任务表接口（不是已发现的生产表）','packages/agent-jobs/src/types.ts','interface JobTable',['TaskStore'],['durable adapter pending']],
 ['root:agent-jobs.events','根任务事件 outbox 接口（不是已发现的生产表）','packages/agent-jobs/src/types.ts','interface EventTable',['TaskStore.drain'],['atomic task/event transaction pending']],
 ['redis:rate-limit-and-once','限流桶/一次性响应记录',hostFile('shared-state-host','redis.ts'),'export',['auth policy','public website feedback','response ledger'],['Redis TTL/atomic script','memory fallback semantics']],
 ['local:desktop-storage','桌面数据目录/缓存','apps/desktop/src-tauri/src/platform.rs','storage_read',['platform-bridge','desktop UI'],['Tauri data dir','validated key']],
 ['local:sidecar-session','桌面子进程会话与恢复','apps/desktop/sidecar/bridge.mjs','class',['native sidecar','run resume'],['local host','legacy Session format']],
 ['android:Room','安卓本地数据与账号命名空间',`${K}core/CoreDatabase.kt`,'@Database',['RoomLocalStore','ChatPersistence','offline experiments','SyncWork'],['Room schema migration','EncryptedGrantStore','PrivateFiles']],
 ]) add({id,kind:'data_store',name,entry:{storage_file:file},consumers:consumers.map(name=>({name,relation:'named_retained_consumer',evidence:E(file,anchor)})),dependencies:deps,data:[id],status:id.startsWith('root:')?'in_development':'wired_in_source',evidence:[E(file,anchor)],required:['保存脱敏旧记录样本引用与摘要；验证读取/重放、账号隔离、版本与备份恢复后新记录可读；本次没有导出运行数据。']});
for(const m of source(`${K}core/CoreDatabase.kt`).matchAll(/tableName\s*=\s*"([^"]+)"/g)) add({id:`android:Room.${m[1]}`,kind:'data_table',name:`Android Room ${m[1]}`,entry:{database:'Android local Room',table:m[1]},consumers:[consumer('Room DAO/local store',`${K}core/CoreDatabase.kt`,m[0])],dependencies:['android:Room','AccountIsolation','Room migration'],data:[`android:Room.${m[1]}`],status:'needs_verification',evidence:[E(`${K}core/CoreDatabase.kt`,m[0])],required:['Windows 真机验证按 owner 分区、登出清理、升级迁移、离线同步与文件授权。']});

// Explicit hidden closures and upstream-only candidates are not interchangeable.
for(const [id,name,file,anchor,scope,status,reason] of [
 ['subagent','内部生成子代理',hostFile('tool-physicsos'),'subagents.start','generation','wired_in_source','代码生成真实调用 subagents.start；保留创建/取消/结果/子会话与模型路由直到等价受限任务替代。'],
 ['jobs','上游 jobs/子代理结算兼容（生成直接路径待核）',`${V}packages/subagent/tool-subagent/src/index.ts`,'jobs.start','generation','needs_verification','code-provider 直接用 subagent-in-process-driver；通用 tool-subagent 才有明确 jobs.start。运行装配与结算兼容核实前不整组删，也不把类型依赖冒充直接运行依赖。'],
 ['sandbox','生成隔离/浏览器 sandbox',workerServer,'Sandbox stays ON','validation','in_development','浏览器安全沙箱、iframe sandbox 和代码工具白名单是三种不同限制；通用 shell sandbox 是否可删另查。'],
 ['long-context','上下文压缩与恢复',`${V}packages/compaction/compaction-basic/src/index.ts`,'CompactionEngine','chat','needs_verification','主对话/长会话仍依赖旧 Loop 的请求组装、上下文与取消；未做长会话基准。'],
 ['plugin-manager','签名模块开关的管理依赖',hostFile('plugin-center'),'pluginManager','admin','wired_in_source','受控 enablement 实际消费 pluginInventory/pluginManager 与签名清单，不能删除整个通用插件底层后留下空后台。'],
 ['attachment','上传与文件引用',`${O}packages/client/file-upload/src/index.ts`,'bindPrompt','chat','wired_in_source','图片/PDF/原文件下载与删除关联引用仍被多端消费。'],
 ['document-export','试卷文档转换与题图',hostFile('paper-host','export.ts'),'exportPaper','paper','wired_in_source','保留 PDF/DOCX/图像/SVG/字体/外部转换资源的真实闭包；不能按体积删除。'],
 ['generic-shell','通用 shell/terminal/SSH/LSP','overlays/harness/prune.json','removed','upstream','upstream_only','学生预设只挂物理工具与澄清；未发现这些通用工具为学生显式授权，但内部/管理员/配置消费者须另核对。'],
 ['generic-workflow','上游通用 workflow/goal/schedule',`${V}packages/schedule/schedule/src/index.ts`,'@Remote','upstream','upstream_only','源码/接口附带不等于本站产品交付；动态装配、历史读写及管理员消费者仍待 T09 核实。'],
 ['upstream-electron','已裁剪的上游 Electron 链','overlays/harness/prune.json','electron','upstream','upstream_only','只以可复现 prune 清单为删除依据；根 apps/desktop 是另一套 Tauri 产品，不能混同删除。'],
 ]) add({id:`dependency:${id}`,kind:'runtime_dependency',name,entry:{scope},consumers:[consumer(reason,file,anchor,'dependency_evidence')],dependencies:[],data:[],status,evidence:[E(file,anchor)],notes:[reason]});

// Verification inventory: source presence only; every acceptance script is
// listed separately, including probes to avoid counting screenshots as tests.
for(const dir of ['tests/acceptance','tests/agent']) for(const file of files(dir,/\.mjs$/)) {
 const category=/(?:shot|probe|dump|promo|support|mock|bootstrap)/i.test(file)?'screenshot_or_probe':'acceptance_script';
 validation(file,posix.basename(file),undefined,category);
}
for(const dir of ['scripts/website','scripts/desktop','packages/agent-jobs/tests','packages/web-research/tests','packages/experiment-validation/tests',`${workerRoot}/tests`,'packages/agent-tools/tests','packages/model-usage-outbox/tests','packages/product-agent/tests','apps/web/tests','apps/api/tests'])
 for(const file of files(dir,/\.(?:test|spec)\.[cm]?[jt]sx?$/))validation(file,posix.basename(file));
for(const file of files('apps/android/app/src',/\.kt$/).filter(f=>/\/(?:test|androidTest)\//.test(f)))validation(file,posix.basename(file),undefined,'windows_android_test');
for(const file of ['scripts/android/build.sh','scripts/android/doctor.mjs','scripts/dev/plan-build.mjs','scripts/dev/check-workspace-dependencies.mjs','scripts/deploy/build-validation-workspace.mjs','scripts/deploy/validation-live-check.mjs','scripts/deploy/release-switch-teaching-tools.test.mjs','scripts/overlay/harness-overlay.test.mjs','scripts/deploy/harness-prune.test.mjs'])if(available(file))validation(file,posix.basename(file),undefined,/doctor|build\.sh|plan-build|check-workspace/.test(file)?'toolchain_or_plan':'acceptance_script');
for(const file of files('scripts',/\.mjs$/).filter(f=>/teaching-tools|courseware|validation-live-check|build-validation-workspace/.test(f)))validation(file,posix.basename(file),undefined,/helpers/.test(file)?'screenshot_or_probe':'acceptance_script');
for(const dir of [`${H}experiment-host/tests`,`${H}learning-host/tests`,`${H}model-pool-host/tests`,`${H}auth-host/tests`,`${U.replace('/src/client/','')}/tests`])for(const file of files(dir,/\.(?:test|spec)\.[jt]sx?$/).filter(f=>/material|generation|avatar|activity|courseware|assistant|experiment-run|product-state|magnetic|validation|research/.test(f)))validation(file,posix.basename(file));

function risk(id,severity,finding,impact,refs,action) { risks.push({id,severity,finding,impact,evidence:refs,action,production_verified:false}); }
risk('R01','blocker','生成 ready、任务 ready 与验收事实仍可能分离','不能将旧 physicsScenes 或 artifacts 的成功状态当成 worker 已通过。',[E(hostFile('tool-physicsos'),507),E(hostFile('tool-physicsos','code-generation.ts'),'ready'),E(hostFile('experiment-host','question-code-service.ts'),'preview(')],'T04 将发布、预览与会话投影统一由 digest/revision/epoch 绑定的验收事实驱动；保留旧产物读取。');
risk('R02','blocker','一次性验收票据在每次资源读取中消费','wrapper、index.html 与其图片/JS 的多次请求可能无法共享同一票据；真实浏览器链须先确认。',[E(hostFile('experiment-host','question-code-jobs.ts'),'this.tickets.delete(token)'),E(hostFile('experiment-host'),'redeemTicket',0)],'T04 验证最少 wrapper→entry→图片 的完整读取流程，约束票据作用域/有效期并防重放。');
risk('R03','high','默认 worker runtime loader 只列 mechanics','其他领域即使有引擎/前端模板，也不能推导浏览器验收覆盖。',[E(workerServer,272)],'按保留目录补真实域的 frame planner；无支持时明确失败/待补，不能旁路验收。');
risk('R04','high','两套任务存储：根 TaskStore 与 host QuestionCodeJobs','取消、租约、重试、validation 与持久 outbox 的保证并不相同，不能随便二选一删除。',[E('packages/agent-jobs/src/store.ts','class TaskStore'),E(hostFile('experiment-host','question-code-jobs.ts'),'class QuestionCodeJobs')],'T04 合并前对照语义与真实消费者，保留更强归属、通过条件和重启恢复。');
risk('R05','high','根 TaskStore 的 task 与 event 写入是两个 await，接口未提供事务','注释所称原子性不能仅从现有代码成立；ready 的 finish 也未强制持有 passed validation。',[E('packages/agent-jobs/src/store.ts','await this.options.tasks.put(task.id, task)'),E('packages/agent-jobs/src/store.ts','async finish('),E('packages/agent-jobs/src/store.ts','private async appendEvent(')],'T02/T04 明确事务仓储与验收约束并补故障/丢事件回归；当前不标已交付。');
risk('R06','high','host claim/stale/attempt 上限与注释保证不完全相符','running 不按时间重新 claim；stale 只返回列表；基础设施失败仍增加 attempts，恢复调度待确认。',[E(hostFile('experiment-host','question-code-jobs.ts'),111),E(hostFile('experiment-host','question-code-jobs.ts'),120),E(hostFile('experiment-host','question-code-jobs.ts'),283)],'补真实 scheduler 消费证据、取消/超时/重启及基础设施重试测试。');
risk('R07','high','Android mobile/v1 客户端与领域 mobile facade 之间的版本网关未定位','auth refresh、账号删除/导出、分页、学习/资源库、班级作业不能声称端到端接通。',[E(`${K}core/Protocol.kt`,155),E(hostFile('learning-host','mobile.ts')),E(hostFile('auth-host','mobile.ts'))],'由多端/API 负责人补网关与合同映射；保留所有 Android 期待路径与服务端 mobile 数据，不删除 WIP。');
risk('R08','high','class-host 代码注册存在，但默认产品装配未见明确启用证据','班级/作业 façade 与 Android 消费者是保留能力；未挂载不等于无需求。',[E(hostFile('class-host'),'webServer.register'),E(`${V}packages/bundle/web-app/cordis.patch.yml`)],'核对 T03/T06 目标入口及运行配置，不修改或删除班级数据。');
risk('R09','high','共享 /api 的鉴权同时覆盖 Gateway、旧代理与 WS lifetime','只迁 REST 登录会丢 owner/role/token scope、模型预算、一次响应 ledger、停用后的断连。',[E(hostFile('auth-host','api-policy.ts'),1),E(`${O}packages/client/connection/src/api-policy.ts`,4)],'把对应鉴权与流 admission 用例列为 T02/T03/T05 必须通过项。');
risk('R10','high','签名模块开关依赖 pluginInventory/pluginManager、可信公钥和摘要','清单、包摘要、签名与运行模块不同步会失效；不能误删整个插件设施。',[E(hostFile('plugin-center'),'pluginManager'),E(hostFile('plugin-center','manifest.ts')),E('scripts/plugin/sign-physicsos-manifest.mjs')],'T06/T09 保留验证材料与受控开关消费者；不重造生产密钥，不在基线导出签名材料。');
risk('R11','high','逻辑 domain version 与已有 Postgres unit 兼容有约束','盲目升级 version 或重建 schema 可能拒绝打开旧域；state 聚合行也不能当成独立 SQL 实体丢掉。',[E(`${O}packages/storage/storage-postgres/src/index.ts`,281),E(hostFile('experiment-host','question-code-domain.ts'),88),E(`${O}packages/storage/storage-postgres/src/schema.ts`,54)],'T02 使用隔离旧库样本验证兼容；保持 key、墓碑、内容摘要、revision、owner 和回滚后新数据可读。');
risk('R12','medium','record 面板实际走 UsageWorkspace，作答控制器仍在写入','不能把学习记录/错题/掌握度控制器存在当成原 UI 路径可用。',[E(`${U}LabWorkspace.tsx`,224),E(`${U}index.ts`,206)],'页面迁移前补作答历史的可达性和回归；不丢已有 attempts。');
risk('R13','medium','Web 模板与 Agent catalog 不是同一清单','Agent 七个物理工具共享的目录比 Web 产品实验入口窄，覆盖统计不能互相替代。',[E(templateFile),E(serverCatalog)],'按 JSON experiment_entry 的 agent_catalog 字段逐项验收，差异标待补。');
risk('R14','medium','physics_search_web 的 read 参数当前未传递到研究服务','schema 提供 read，但 execute 只将 query/signal 交给 present，用户的关闭读取意图可能不生效。',[E(hostFile('tool-physicsos'),548),E(hostFile('tool-physicsos'),554)],'搜索接线验收须验证 read=false、来源可核对、摘要/全文标记与失败回退；不要只看工具数。');
risk('R15','high','来源是未提交且可能并行变化的工作树','HEAD 不能代表本次源码闭包；overlay 与 vendor 可能不一致。',[E('AGENTS.md'),E('scripts/overlay/harness-overlay.mjs')],'保留 source_registry 哈希、WIP 路径与 mirror 差异；合并前重提取，本任务不 reset/capture/重签。');

if (baseRevision) {
 const revise=(id,finding,impact,refs,action)=>Object.assign(risks.find(r=>r.id===id),{finding,impact,evidence:refs,action,source_scope:'deployed_source_snapshot_compared_with_branch_and_wip'});
 revise('R01','部署快照区分 owner preview 与已验收发布；合并时必须保持 source/lease 绑定','不能用旧本地生成 ready 分支替换新 jobs.publishGeneration/冻结来源/验收证据检查。',[E(hostFile('tool-physicsos'),'A ready projection is only an owner preview'),E(hostFile('experiment-host','question-code-jobs.ts'),'async finish(')],'保留最新 epoch、scene digest/revision、sourceRef、非空全通过 checks 与 owner preview 语义，候选验收后才能声称交付。');
 revise('R02','部署快照已将一次激活票据与 active validation 多资源读取分开','旧本地每资源 redeemTicket 的实现会导致 wrapper/entry/图片链断裂，不能覆盖新实现。',[E(hostFile('experiment-host','question-code-jobs.ts'),'validationTicket(token'),E(hostFile('experiment-host','question-code-validation.ts'),'deps.jobs.redeemTicket')],'保留短生命周期 validation session、source fence、资源路径限制及结束撤销；重跑真实多资源浏览器验收。');
 revise('R03','正式 worker 位于 tools/validation-worker，已支持力学/静态薄透镜/受限匀强磁场 profile','根 packages/experiment-validation 是另一本地 WIP；其 mechanics-only loader 不能替代正式磁场/光学验收。更多域仍不可冒充全部支持。',[E(workerServer,'const modules:'),E(`${workerRoot}/src/planner.ts`,'prepareMagneticMotionValidation'),E(hostFile('experiment-host','question-code-validation-profile.ts'),'selectQuestionCodeValidationProfile')],'迁移保留按引擎/模板/版本选择 profile、几何/运动/语义/改参检查和 unsupported-runtime 明确拒绝。');
 revise('R06','部署快照已有重启恢复、validation-only retry 与不可变 validation_history','旧本地简化 claim/stale/attempt 模块不等价；正在合并的文件不能认作能力已经退出。',[E(hostFile('experiment-host','question-code-jobs.ts'),'async claimValidation'),E(hostFile('experiment-host','question-code-jobs.ts'),'private async archiveValidation'),E(hostFile('experiment-host','question-code-routes.ts'),'retryMatch')],'保留 lease CAS、历史归档成功后新判定、失败回排与有限重生成；禁止丢旧验收记录。');
 revise('R14','部署快照已接 read=false、研究运行时队列/缓存/取消与跨轮引用身份','旧本地 search 接线只有 sourceId/未传 read 的分支不能覆盖新 researchId/citationId/contentSha256 规则。',[E(hostFile('tool-physicsos'),'read: args.read !== false'),E(hostFile('tool-physicsos','research-service.ts'),'createResearchRuntime'),E(hostFile('tool-physicsos','research-service.ts'),'citationId:')],'保留并发/排队/单飞/缓存上限、SSRF reader、明确降级、取消和本轮引用校验；不能只验 9 工具数量。');
 revise('R15','本地 HEAD 与 origin/main 分叉，不能只按落后提交或文件删除做裁剪','协调方确认共同祖先 7b0a1ab0、恢复 66 个分支特有/合并文件且 8 处交叉冲突仍在合并；Android 分支交付能力与 WIP 必须保留。',[E('AGENTS.md'),E('scripts/overlay/harness-overlay.mjs')],'以 52807cf1 源码+分支特有能力+当前 WIP 三者并集复核；记录来源哈希和冲突，禁止 reset/capture 或直接整文件覆盖。');
 risk('R16','blocker','teaching-tools off/bridge/enabled 是数据兼容与回滚协议','canvas/whiteboard/courseware/personal-state 的 archive/delete/restore 及授课笔迹不能由旧只读页面或旧数据恢复覆盖。',[E('packages/teaching-tools-capabilities.json'),E(hostFile('learning-host'),'minimumRollbackCapability')],'保留 teaching-tools-bridge-v1、生命周期 schema、模式能力握手与 image-and-config-only-no-data-restore；逐模式端到端检查。');
 risk('R17','high','素材目录是独立规范化 PostgreSQL 六表+文件/配额/引用账本','不是 storageDomain state 的一行 JSON；通用存储域清单不足以保护素材复用、授权学校共享、恢复和来源归属。',[E(hostFile('experiment-host','visual-material-schema.ts'),'VISUAL_MATERIAL_TABLES'),E(hostFile('experiment-host','visual-material-host.ts'),'createVisualMaterialHost')],'保留 SQL migration/material/terms/refs/operations/quotas 与 durable blob/CAS/事务语义。');
 risk('R18','high','可视化代码与图片用途有独立 generation channels 配置/凭据/路由','不能只保留聊天号池；私有 code 子代理与素材入库保存 config revision/usage，凭据不能进浏览器或模型输入。',[E(hostFile('model-pool-host','generation-domain.ts'),'physicsos_generation_channels'),E(hostFile('tool-physicsos','code-model-routing.ts')),E(hostFile('experiment-host','question-code-image-channel.ts'),'createQuestionCodeImageAssets')],'保留 visualizationChannels 服务、code/image purpose、失败分类/回退/取消与配置版本绑定，验收独立通道。');
 risk('R19','high','头像为账号目录枚举+预期 owner fence 的 Cookie 写入','不能退回只写本地头像或接受前端任意 URL/旧账号异步回写；也不能把原始设备/头像私有信息写入基线。',[E(hostFile('auth-host','routes.ts'),"path === '/me/avatar'"),E(`${U}SidebarFooter.tsx`,'AvatarPicker')],'保留头像目录、users 持久化、owner header 与会话切换隔离，覆盖重载/多设备/旧响应。');
}

if(localMobileGateway){
 Object.assign(risks.find(r=>r.id==='R05'),{finding:'根 TaskStore 在部署快照与本地 WIP 的持久化/验收保证不同',impact:'52807cf1 根包仍将 tasks.put 与 appendEvent 分开；当前本地 WIP 已改带事件的单记录更新及更强 lease/profile 校验。不能把任一版本的注释当成实际集成的原子性保证。',evidence:[E('packages/agent-jobs/src/store.ts','await this.options.tasks.put(task.id, task)'),E('worktree:packages/agent-jobs/src/store.ts','withEvent('),E('worktree:packages/agent-jobs/src/types.ts','ValidationBinding')],action:'T04 以实际持久仓储的 commit/通知语义验收 WIP，保留宿主更强 source/lease/validation_history；通过候选崩溃/丢事件/重复投递后才统一旧机制。'});
 const r=risks.find(r=>r.id==='R07');Object.assign(r,{finding:'Android mobile/v1 网关已进入本地 WIP，仍有协议/分支匹配缺口',impact:'旧分支 DTO、真实 Android 请求与新 apps/api handler 不能仅凭同前缀视为接通。',evidence:[E('apps/api/src/runtime.ts',"path: '/physicsos/mobile/v1'"),E('apps/api/src/mobile-routes.ts','export function mobileApiRoutes'),E(`${K}core/Protocol.kt`,155)],action:'T03/T06 与 Windows 对照全部 client methods/response shape/paging；在候选验证前保留旧认证/RPC/附件路径。'});
 risk('R20','high','新 mobile handler 存在可见协议/路由分支差异','源码中 auth/login 在 login/2fa 前泛匹配；外层 classes 要求 parts.length>=2 使 GET /classes 不能进入；作业提交新 handler POST 与 Android queue PUT 不一致。',[E('apps/api/src/mobile-routes.ts',"action === 'login'"),E('apps/api/src/mobile-routes.ts',"parts[0] === 'classes' && parts.length >= 2"),E(`${K}feature/classes/ClassesViewModel.kt`,'graph.sync.enqueue("PUT"')],'在 T03/T06 按已有 Android wire 合并，覆盖二步登录、根班级列表、作业提交、密码重置和资源库；不把 handler 返回值当作兼容性验收。');
 risk('R21','high','apps/api 固定模块装配与旧 host 的退出条件尚需候选验证','最新 runtime 已采用 ProductHttpServer 与 ProductModules 的固定模块定义，保留 domain host；独立启动、实际依赖启停、身份失效与历史 Session 桥接仍未在本任务运行。',[E('apps/api/src/runtime.ts','const moduleDefinitions:'),E('apps/api/src/runtime.ts','ProductSessionBridge'),E('apps/api/src/runtime.ts',"http.register({ kind: 'prefix', path: PRODUCT_API_PREFIX")],'T03 在隔离候选完成 auth+真实业务读取/关闭及模块启停验证；保留 courseware/activity/personal-state/mobile/旧数据读取，不以文件装配替代验收。');
 risk('R22','high','新 product-agent candidate 工具尚未体现已部署素材搜索/复用与独立通道闭包','candidate.ts 限定 WRITE/METADATA/ASSET；不能因新生成循环存在就停用四项私有工具、素材 SQL/配额或 generation routing。',[E('packages/product-agent/src/candidate.ts','const tools = [WRITE, METADATA'),E(hostFile('tool-physicsos','code-child-tools.ts'),'registerMaterialTools'),E(hostFile('tool-physicsos','code-model-routing.ts'))],'T04/T05 接入同一生成/独立模型通道/素材复用/验收发布事实，先做等价端到端再移除旧 subagent provider。');
}
for(const [id,description,owner] of [
 ['production','本任务未连生产；协调方提供 origin/main 与运行 revision=52807cf17afaf720e048f96f3596e58c58050e12。仅据此定位源码，不把每项源码接入视为生产功能通过。','main/T00/T11'],
 ['branch-integration','协调方确认 HEAD 分叉、共同祖先 7b0a1ab0，66 文件已按分支恢复、8 处交叉冲突合并中。Android 已明确交付能力须与本次 WIP 一并保留；集成结果仍待复采。','main/T02/T06/Windows'],
 ['snapshot-scope','只读快照未含 tools；正式 tools/validation-worker 通过本地已取回 52807cf1 Git 对象补读，未联网。vendor 子模块仍是本地旧副本，不能认定与部署 revision 相同。','main/T03/T09'],
 ['history-samples','未提取历史会话、场景修订、产物和业务数据样本；待授权服务器隔离流程生成脱敏引用与摘要。','T01/T10'],
 ['baseline-results','没有执行本机测试、安装、构建、真实模型或浏览器验收；脚本存在不等于通过。','T10'],
 ['mobile-gateway',localMobileGateway?'本地 WIP apps/api 已注册 mobile/v1；仍须逐客户端期待路径核对 method/字段/分页/鉴权，当前不能认定 Android 端到端通过。':'mobile/v1 版本网关尚未定位，客户端期待路径与服务器注册接口分开记录。','T03/T06/Windows'],
 ['dynamic-config','未读取私有 profile、环境、数据文件；实际动态装配与插件启用状态待服务器只读核对。','main/T03/T09'],
 ['new-runtime','apps/web、product-agent/product-contracts 等并行 WIP 仅记录文件/类型/消费者证据，不能把目标目录或接口声明当作替代已完成。','T03/T05/T07'],
 ['method-level-tests','现有验证以脚本/包为索引，不假定每个 REST 已有对应断言；逐接口运行覆盖和结果待补。','T10'],
 ['rpc-aliases','Gateway 服务命名与旧 api-policy 别名需对照生成元数据，个别 method 的真实 UI 调用尚待核实。','T02/T05'],
 ])gaps.push({id:`gap:${id}`,description,owner,status:'pending',deletion_allowed:false});

// Machine-readable module declarations and actual imports, without environment,
// string payloads, private fixtures, model prompts, credentials or data exports.
const apiPolicySets=[];
const policyFile=hostFile('auth-host','api-policy.ts');
const signedManifestFile=`${H}plugin-center/plugins/manifest.json`;
const signedModules=JSON.parse(source(signedManifestFile)).entries.map(({id,name,version,harnessRange,capabilities,entry,publisher})=>({id,name,version,harnessRange,capabilities,entry,publisher,evidence:E(signedManifestFile,`\"id\": \"${id}\"`),private_material_exported:false}));
for(const m of source(policyFile).matchAll(/const ([A-Z][A-Z_]+)[^=\n]*= new Set(?:<[^>]+>)?\(\[([\s\S]*?)\]\)/g))apiPolicySets.push({name:m[1],methods_or_namespaces:[...m[2].matchAll(/'([^']+)'/g)].map(x=>x[1]),evidence:E(policyFile,`const ${m[1]}`),runtime_checked:false});
const wiring=[];
const backgroundHooks=[];
for(const file of files(H,/\.ts$/).filter(f=>!f.includes('/tests/'))) {
 const text=source(file);
 for(const m of text.matchAll(/ctx\.(get|provide|inject)\(\s*['"]([^'"]+)['"]/g))wiring.push({operation:m[1],service:m[2],evidence:E(file,m[0])});
 for(const m of text.matchAll(/ctx\.inject\(\[([^\]]+)\]/g))for(const n of m[1].matchAll(/'([^']+)'/g))wiring.push({operation:'conditional_injection',service:n[1],evidence:E(file,m[0])});
 for(const m of text.matchAll(/\b(setInterval|setTimeout)\s*\(/g))backgroundHooks.push({kind:m[1],evidence:E(file,{baseLine:text.slice(0,m.index).split('\n').length}),classification:'timer_or_timeout_not_automatically_a_scheduler'});
 for(const m of text.matchAll(/ctx\.on\(\s*'([^']+)'/g))backgroundHooks.push({kind:'event_subscription',event:m[1],evidence:E(file,m[0])});
 for(const m of text.matchAll(/export const inject\s*=\s*\[([^\]]+)\]/g)) for(const s of m[1].matchAll(/'([^']+)'/g))wiring.push({operation:'required_injection',service:s[1],evidence:E(file,m[0])});
}
const packages=[];
for(const dir of [H,`${O}packages/client/ui-physicsos`,'packages/product-ui',workerRoot,'packages/agent-jobs','packages/web-research','packages/experiment-validation','packages/agent-tools','packages/product-agent','packages/product-contracts','packages/model-usage-outbox','packages/platform-bridge','apps/web','apps/api','apps/desktop']) {
 const candidates=dir===H?files(dir,/package\.json$/):[`${dir}/package.json`];
 for(const file of candidates) {
  if(!available(file))continue;
  const j=JSON.parse(source(file)); const dependencies=[];
  for(const field of ['dependencies','peerDependencies','optionalDependencies'])for(const [name,range]of Object.entries(j[field]??{}))dependencies.push({name,range,kind:field});
  packages.push({name:j.name,file,evidence:E(file,'"name"'),dependencies});
 }
}
const newRuntimeSources=[...files('apps/web/src'),...files('apps/api/src'),...files('packages/product-agent/src'),...files('packages/product-contracts/src')];
const productUiWipFiles=files('packages/product-ui/src');
const productUiWip={file_count:productUiWipFiles.length,files:productUiWipFiles,source_selection:available('apps/web/vite.config.ts')?E('apps/web/vite.config.ts','transitional ='):null,compatibility_edges:['experiments/QuestionCodeCanvas.tsx','experiments/question-code-api.ts'],status:'source copy/independent product entry WIP; do not infer deployment or completed legacy exit'};
const newRuntimeExports=[];
for(const file of newRuntimeSources) {
 const text=source(file);
 for(const m of text.matchAll(/export\s+(?:declare\s+)?(?:async\s+)?(?:class|function|interface|type|const)\s+(\w+)/g))newRuntimeExports.push({symbol:m[1],evidence:E(file,m[0]),implementation_status:/interface|type/.test(m[0])?'type_or_contract_only':'source_implementation_unverified'});
}
const mirrors=[];
for(const [file,record]of cache)if(file.startsWith(O)&&file.endsWith('.ts')) {
 const mirror=`${V}${file.slice(O.length)}`;
 if(existsSync(resolve(root,mirror))) {
  const otherHash=hash(readFileSync(resolve(root,mirror)));
  if(otherHash!==record.sha256)mirrors.push({overlay:file,vendor:mirror,overlay_sha256:record.sha256,vendor_sha256:otherHash,status:'different_do_not_overwrite_either'});
 }
}
const wipVariants=[];
for(const w of wip) {
 if(!/^(?:packages\/|apps\/(?:api|web|android|desktop)\/|overlays\/harness\/files\/packages\/|scripts\/)/.test(w.path) || !/\.(?:ts|tsx|mjs|kt|rs)$/.test(w.path) || /\.(?:d\.ts|test\.mjs)$/.test(w.path) || !existsSync(resolve(root,w.path)) || statSync(resolve(root,w.path)).size>800_000)continue;
 const local=source(`worktree:${w.path}`),primary=source(w.path);
 if(local===primary)continue;
 wipVariants.push({file:w.path,git_status:w.status,primary_source_plane:cache.get(w.path)?.source_plane,primary_sha256:hash(primary),worktree_sha256:hash(local),worktree_source_key:`worktree:${w.path}`,decision:'retain_and_merge_semantically_never_overwrite_deployed_features',exports:[...local.matchAll(/export\s+(?:async\s+)?(?:class|function|interface|type|const)\s+(\w+)/g)].map(m=>({symbol:m[1],evidence:E(`worktree:${w.path}`,m[0])}))});
}
for(const cap of capabilities)cap.source_planes=[...new Set(cap.evidence.map(e=>e.source_plane).filter(Boolean))];
const frozenSources=[...cache].map(([key,s])=>({file:s.file,source_key:key,source_plane:s.source_plane,revision:s.source_plane.startsWith('coordinator_deployed_')?baseRevision:s.source_plane==='branch_head_not_deployed'?branchHead:null,sha256:s.sha256,line_count:s.lines,bytes:s.bytes,git_status:wip.find(w=>w.path===s.file)?.status??(s.file.startsWith(V)?'vendor_effective_source':tracked.has(s.file)?'tracked':'untracked_or_ignored')})).sort((a,b)=>a.source_key.localeCompare(b.source_key));
const changedDuringCapture=[...cache].filter(([,s])=>s.path && (!existsSync(s.path)||hash(readFileSync(s.path))!==s.sha256)).map(([key])=>key);
const sourceRefs=[];
for(const c of capabilities)sourceRefs.push(...c.evidence,...c.consumers.map(v=>v.evidence));
for(const r of risks)sourceRefs.push(...r.evidence);
const unresolved=sourceRefs.filter(e=>e&&(e.missing||e.line===null));
const ids=new Set(capabilities.map(c=>c.id));
const duplicateIds=capabilities.map(c=>c.id).filter((id,i,a)=>a.indexOf(id)!==i);
const dataReferences=[...new Set(capabilities.flatMap(c=>c.data))];
const danglingData=dataReferences.filter(id=>!ids.has(id));
// Session-only reference groups have explicit record ownership, no invented table.
const sessionRecords=danglingData.filter(s=>s.startsWith('session:')).map(id=>({id,storage:'retained session event log; not a separate SQL table',status:'needs_schema_replay_verification'}));
const routeSourceFiles=[...files(H,/routes\.ts$/),...files('apps/api/src',/routes\.ts$/)];
const coveredRouteFiles=new Set(capabilities.filter(c=>['rest','asset_http'].includes(c.kind)).flatMap(c=>c.evidence.map(e=>e.file)));
const uncoveredRouteFiles=routeSourceFiles.filter(f=>!coveredRouteFiles.has(f));
const summary={};
for(const c of capabilities) summary[c.kind]=(summary[c.kind]??0)+1;
const statusCounts={};for(const c of capabilities)statusCounts[c.status.implementation]=(statusCounts[c.status.implementation]??0)+1;
const report={
 schema_version:1,task:'T01 product capability baseline',snapshot:{manifest_evidence:{teaching_tools:available('packages/teaching-tools-capabilities.json')?JSON.parse(source('packages/teaching-tools-capabilities.json')):null,branch_integration_receipt:available('docs/reports/2026-11-20-source-baseline-integration.json')?(()=>{const r=JSON.parse(source('docs/reports/2026-11-20-source-baseline-integration.json'));return {baseRevision:r.baseRevision,releasedRevision:r.releasedRevision,commonAncestor:r.commonAncestor,delegatedGenerationPathsExcluded:r.delegatedGenerationPathsExcluded,branchAndIndexUnchanged:r.branchAndIndexUnchanged,branchAwareIntegration:r.branchAwareIntegration,branchConflicts:r.branchConflicts,unresolved:r.unresolved}})():null},started_at:startedAt,finished_at:new Date().toISOString(),date:'2026-11-20',branch:git('branch','--show-current'),head:git('rev-parse','HEAD'),repository_root:'.',authority:'coordinator-provided deployed-source snapshot and local Git objects at 52807cf1, plus branch-specific source and explicit WIP; no direct network/production access',primary_snapshot_root:baseRoot===root?null:baseRoot,primary_revision:baseRevision,coordinator_reported_runtime_revision:baseRevision,version_evidence:'coordinator message; not directly verified in this task',branch_lineage:{relationship:'diverged; HEAD is not ancestor of origin/main',merge_base:'7b0a1ab0',branch_files_restored_by_main:66,cross_conflicts_under_integration:8,android_capabilities:'explicitly delivered per coordinator; retained independently of deployment snapshot'},production_checked:false,remote_main_checked:false,local_tests_run:false,installs_run:false,deployments_run:false,source_changed_during_capture:changedDuringCapture},
 status_legend:{wired_in_source:'已接线（只证明源码注册/调用；待运行验收）',in_development:'明确开发中/当前 WIP，必须保留',upstream_only:'仅上游附带候选，消费者/退出条件核实前不删除',needs_verification:'状态待核实，不能默认为可删',not_checked:'上线/生产状态未核对'},
 summary:{capabilities:capabilities.length,by_kind:summary,by_implementation_status:statusCounts,verification_files:validations.length,source_files:frozenSources.length,product_tool_count:capabilities.filter(c=>c.kind==='agent_tool'&&c.entry.visibility==='student PhysicsOS preset').length,private_physics_tool_count:capabilities.filter(c=>c.kind==='agent_tool'&&c.entry.visibility==='first-level code child only').length},
 scope:{written_files:['docs/reports/2026-11-20-product-capability-baseline.md','docs/reports/2026-11-20-product-capability-baseline.json','scripts/dev/product-capabilities.mjs'],not_done:['production/SSH/remote fetch','local test/build/install','source/config/lock/compose edits','raw private-data extraction','engine algorithm audit'],retention:'all existing user WIP is included, never reset or discarded'},
 coverage:{route_source_files:routeSourceFiles,uncovered_route_files:uncoveredRouteFiles,duplicate_capability_ids:duplicateIds,unresolved_evidence:unresolved,missing_source_files:missing,unresolved_data_references:danglingData.filter(s=>!s.startsWith('session:')),consumer_mapping_pending_ids:capabilities.filter(c=>c.consumers.length===0).map(c=>c.id),verification_mapping_pending_ids:capabilities.filter(c=>c.verification.existing.length===0).map(c=>c.id),data_mapping_precision:'REST/page data sets are module candidates; exact per-handler SQL and transaction mapping pending',method_level_runtime_results:'pending',old_data_samples:'pending',engine_algorithm_depth:'entry/runtime/consumer only'},
 capabilities,session_record_groups:sessionRecords,verification_catalog:validations,risks,gaps,api_policy_sets:apiPolicySets,signed_product_modules:signedModules,module_wiring:wiring,background_hooks:backgroundHooks,package_dependencies:packages,worktree_variants:wipVariants,branch_integration_status:{coordinator_reported:{merge_base:'7b0a1ab0',restored_branch_files:66,cross_file_conflicts_in_progress:8,android_scope:'explicitly delivered and must be preserved'},directly_checked:{head:branchHead,origin_main:git('rev-parse','origin/main'),merge_head:git('rev-parse','-q','--verify','MERGE_HEAD'),unmerged_paths:git('diff','--name-only','--diff-filter=U').split('\n').filter(Boolean)}},new_runtime_wip:{files:newRuntimeSources,exports:newRuntimeExports,product_ui:productUiWip,delivery:'not_verified',concurrent_source_note:'WIP files are being updated by other authorized agents; snapshot SHA256/finished_at fixes this inventory; remap implementation status only after a new capture and runtime evidence.'},overlay_vendor_differences:mirrors,worktree_at_start:wip,source_registry:frozenSources,
};

function markdown(data) {
 const out=[];const put=s=>out.push(s);const cell=s=>String(s??'待补').replace(/\|/g,'\\|').replace(/\n/g,' ');
 const ref=e=>e?.line?`[${e.file}:${e.line}](../../${e.file}#L${e.line})${e.source_plane==='coordinator_deployed_source_snapshot'||e.revision===data.snapshot.primary_revision?' @52807cf1':e.source_plane==='branch_head_not_deployed'?' @本地分支HEAD':e.source_plane==='local_wip'?' @WIP':e.source_plane==='old_local_vendor_fallback_not_deployed_revision'?' @旧vendor':''}`:`${e?.file??'待补'}（锚点待补）`;
 const evidenceText=list=>list.slice(0,3).map(ref).join('<br>');
 const status=c=>data.status_legend[c.status.implementation].split('（')[0];
 const table=(heads,rows)=>{put(`| ${heads.join(' | ')} |`);put(`| ${heads.map(()=>'---').join(' | ')} |`);for(const row of rows)put(`| ${row.map(cell).join(' | ')} |`);put('');};
 put('# T01 产品能力、接口与数据基线');put('');
 put(`快照日期：${data.snapshot.date}。分支：\`${data.snapshot.branch}\`，HEAD：\`${data.snapshot.head}\`。采集开始：${data.snapshot.started_at}；结束：${data.snapshot.finished_at}。`);put('');
 put(`主基线为协调方提供的部署源码快照与本地已取回 Git 对象 \`${data.snapshot.primary_revision??'未指定'}\`，叠加本地分支 HEAD 能力和明确 WIP。协调方报告 origin/main 与运行 revision 一致；本任务没有直接连接生产核实。HEAD 与 origin/main 分叉，共同祖先为 7b0a1ab0；协调方已按共同祖先恢复 66 个分支特有/合并文件，8 处交叉冲突仍在集成，不能将中间删除视为能力退出。所有快照来源、分支来源和工作树差异在 JSON 以不同 source_plane/内容哈希标注。`);put('');
 put('只读提取入口、消费者、依赖、数据定义和验证脚本，不执行安装/构建/本机测试、不部署。所有“已接线”仅指源码证据；没有任何条目因源码接入就被认定已上线或已通过运行验收。Android 已明确交付的说明按协调证据保留；本任务没有替代 Windows 运行/真机验收。T01 的历史数据脱敏样本与关键路径结果仍待补。');put('');
 put('证据的 @52807cf1 表示部署版本源码，@WIP 表示本地工作树，@旧vendor 表示快照未覆盖的旧本地子模块，不能混作同一版本。相对源码链接用于合并后定位；精确来源与内容 SHA-256 以 JSON source_registry 为准。快照本身未被修改。');put('');
 put('机器可读主清单为同名 JSON。每项均有 id、入口、消费者及行号、依赖、数据引用、已有验证索引、必要验收、状态与退出条件。页面/REST 的 data 集合是 host/module 相关表候选，data_mapping 明示还需逐 handler 收窄；不能将候选集合当作每个端点的精确 SQL 依赖。源码定义与实际 table 访问消费者在 data_table 条目单列。Markdown 保留逐项入口和关键证据；详细关联以 JSON 为准。');put('');
 put('复采命令（提取器自身只读，仅向 stdout 输出；重定向只更新指定报告）');put('');
 put('```sh');put(`node scripts/dev/product-capabilities.mjs --base-root=${data.snapshot.primary_snapshot_root??'.'} --base-revision=${data.snapshot.primary_revision??'HEAD'} --format=json > docs/reports/2026-11-20-product-capability-baseline.json`);put('node scripts/dev/product-capabilities.mjs --format=markdown --from-json=docs/reports/2026-11-20-product-capability-baseline.json > docs/reports/2026-11-20-product-capability-baseline.md');put('```');put('');
 put('注意两次执行各自记录采集时间；若要求完全同一快照，以 JSON 为准并由 `--format=markdown --from-json=<同名 JSON>` 渲染。提取器不执行产品代码；路由矩阵为人工复核索引，并非完整语法分析器。新路由文件、未定位消费者、失效锚点和并行变更会显式留在 coverage 中。');put('');
 put('## 数量与状态');put('');table(['类别','条目数'],Object.entries(data.summary.by_kind));
 table(['源码状态','条目数'],Object.entries(data.summary.by_implementation_status).map(([s,n])=>[data.status_legend[s],n]));
 put(`产品物理工具 ${data.summary.product_tool_count} 项，私有物理生成工具 ${data.summary.private_physics_tool_count} 项；另外保留 structured_output 与 ask_user_question。验证源码 ${data.summary.verification_files} 个，读取源文件 ${data.summary.source_files} 个。数量不表示运行覆盖率。`);put('');
 put('## 给 main 的关键风险与禁止误删的依赖');put('');
 table(['风险','级别','当前源码发现与影响','下一步/证据'],data.risks.map(r=>[r.id,r.severity,`${r.finding}。${r.impact}`,`${r.action}<br>${evidenceText(r.evidence)}`]));
 put('## 页面、后台子页与公开官网');put('');
 table(['能力 id','页面/入口','消费者证据','状态/数据'],data.capabilities.filter(c=>c.kind==='page').map(c=>[c.id,`${c.name}<br>\`${c.entry.value??c.entry.kind}\``,evidenceText([...c.evidence,...c.consumers.map(x=>x.evidence)]),`${status(c)}<br>${c.data.slice(0,6).join(', ')}${c.data.length>6?` …（共 ${c.data.length} 个 host/module 相关表；精确读写待核）`:''}`]));
 put('## 产品 REST、资源与内部 HTTP：逐方法路径');put('');
 put('`:id` 等为路径参数，`*` 为受服务端约束的剩余路径。internal_http/worker_http 是不同监听器，不能拼到正式公网入口宣称可用。消费者列匹配到路径表达式时不推断 HTTP 方法；没有精确消费者的条目明确待查。');put('');
 for(const kind of ['rest','asset_http','internal_http','worker_http','transport']) {
  put(`### ${kind}`);put('');
  table(['能力 id / 方法路径','用途','handler/注册证据','消费者与状态'],data.capabilities.filter(c=>c.kind===kind).map(c=>[`${c.id}<br>\`${c.entry.method} ${c.entry.path}\``,c.name,evidenceText(c.evidence),`${c.consumers.length?evidenceText(c.consumers.map(x=>x.evidence)):'精确客户端消费者待补'}<br>${status(c)}`]));
 }
 put('## 会话、工作区、设置与上游 RPC');put('');
 put('下表区分服务声明的 Gateway namespace 与 auth api-policy 里的旧逻辑别名。STREAM 经 remote.mux；准确对外生成元数据及客户端调用仍须候选验收。附带接口不能因出现在源码中视作本站交付，也不能仅凭字符串零引用删除内部依赖。');put('');
 table(['能力 id','接口','消费者/声明证据','状态'],data.capabilities.filter(c=>c.kind==='session_rpc').map(c=>[c.id,`${c.entry.method} ${c.entry.path??'namespace 待核实'}`,evidenceText(c.consumers.length?c.consumers.map(x=>x.evidence):c.evidence),status(c)]));
 put('## 共享 /api 策略与签名产品模块');put('');
 put('策略由 auth-host/api-policy 对 Gateway/旧 HTTP/WS admission 共同执行；下表为源码闭集，read token、角色、资源 owner、模型预算、一次响应 ledger 与 credential lifetime 必须在新入口逐项保留。');put('');
 table(['策略集','方法/namespace','来源'],data.api_policy_sets.map(s=>[s.name,s.methods_or_namespaces.join(', '),ref(s.evidence)]));
 table(['签名模块 id','名称/版本','声明能力/来源'],data.signed_product_modules.map(s=>[s.id,`${s.name} ${s.version}`,`${JSON.stringify(s.capabilities)}<br>${ref(s.evidence)}`]));
 put('仅列公开模块标识和能力，不导出签名、公私钥、配置值或凭据；受控开关仍依赖 pluginInventory/pluginManager 与 manifest 校验。');put('');
 put('## 模型工具与私有生成工具');put('');
 table(['能力 id','可见范围','真实消费者/来源','依赖与数据'],data.capabilities.filter(c=>c.kind==='agent_tool').map(c=>[c.id,c.entry.visibility,evidenceText([...c.evidence,...c.consumers.map(x=>x.evidence)]),`${c.dependencies.join(', ')}<br>${c.data.join(', ')}`]));
 put('## 后台任务、数据投影与保留运行依赖');put('');
 table(['能力 id','触发/消费者','依赖及数据','状态/证据'],data.capabilities.filter(c=>['background_task','runtime_dependency'].includes(c.kind)).map(c=>[`${c.id}<br>${c.name}`,c.consumers.map(x=>x.name).join('; '),`${c.dependencies.join(', ')}<br>${c.data.join(', ')}`,`${status(c)}<br>${evidenceText(c.evidence)}`]));
 put('## 数据 domain/table 与非 domain 存储');put('');
 put('domain/table 是源码逻辑 KV 表，不假冒已连库核实的 SQL 清单。物理命名由 storage-postgres/schema.ts 的 recordTableName 派生；当前 schema 名、记录数、实际落库版本与私有样本均未读取。merge-schools 的相同 domain 声明是维护适配，不另算生产数据库。');put('');
 table(['能力 id','数据定义','读写消费者/来源','状态'],data.capabilities.filter(c=>['data_table','data_store'].includes(c.kind)).map(c=>[c.id,c.name,evidenceText([...c.evidence,...c.consumers.filter(x=>x.relation==='direct_source_reference').map(x=>x.evidence)]),status(c)]));
 put('## 实验入口逐项与 Agent 目录差异');put('');
 put('仅盘点目录、运行时消费者与验收需求，不重新审计算法。Web 入口与 Agent catalog 分开标记；comingSoon 不计为已交付。');put('');
 table(['模板 id','领域/学段','Web / Agent','来源与状态'],data.capabilities.filter(c=>c.kind==='experiment_entry').map(c=>[c.entry.template_id,`${c.entry.domain} / ${c.entry.stage??'待查'}`,`${c.entry.hash??'无 Web 目录'} / ${c.entry.agent_catalog?'Agent 有':'Agent 无'}`,`${evidenceText(c.evidence)}<br>${status(c)}`]));
 put('## 场景操作命令逐项');put('');
 table(['能力 id','操作/领域','工具消费者与定义'],data.capabilities.filter(c=>c.kind==='scene_command').map(c=>[c.id,`${c.name}<br>${c.entry.domains}`,evidenceText(c.evidence)]));
 put('## 安卓页面与 API 期待清单');put('');
 put('以下为 Android 客户端期待路径，和上面的真实服务端 handler 分列。本地并行 WIP 已加入 apps/api/mobile-routes.ts 与 runtime 挂载，但逐项 method/字段/分页/状态映射仍未验收；部分分支顺序及 PUT/POST 差异见风险 R20。领域 mobile.ts、grant 和原始分支能力必须保留。HTTP 方法未可靠静态提取时不猜测，具体调用/队列方法见消费者证据；验收由 Windows 与隔离服务端完成。');put('');
 table(['能力 id','页面/客户端期待接口','消费者证据','状态'],data.capabilities.filter(c=>['android_page','android_api'].includes(c.kind)).map(c=>[c.id,c.entry.path??c.entry.route,evidenceText(c.consumers.map(x=>x.evidence)),status(c)]));
 put('## 桌面原生与 sidecar API');put('');
 table(['能力 id','协议','消费者/来源','状态'],data.capabilities.filter(c=>c.kind==='desktop_api').map(c=>[c.id,`${c.entry.protocol} ${c.entry.command??c.entry.method}`,evidenceText([...c.evidence,...c.consumers.map(x=>x.evidence)]),status(c)]));
 put('## 关键验收脚本与用例源码索引');put('');
 put('所有下列条目均未在本任务执行。assertion_markers 仅供快速筛选；没有逐接口通过结论。截图、宣传、探针和 dump 单列，不算行为回归；包含真实模型、创建账号/业务数据或导出日志的脚本须在既有服务器/隔离与脱敏流程使用。');put('');
 table(['验证 id / 文件','类别','描述 / 静态断言标记'],data.verification_catalog.map(v=>[`${v.id}<br>${ref(v.evidence)}`,v.category,`${v.description}; markers=${v.assertion_markers}; 未执行`]));
 put('## WIP、复现与待补项');put('');
 put(`开始快照记录工作树改动 ${data.worktree_at_start.length} 个路径。JSON 的 worktree_at_start 保留所有路径与 Git 状态，source_registry 保留本次读取的内容 SHA-256/行数；不使用 HEAD 覆盖未提交源码。并行变化文件 ${data.snapshot.source_changed_during_capture.length} 个，overlay/vendor 差异 ${data.overlay_vendor_differences.length} 个。`);put('');
 table(['待补 id','缺口','负责衔接'],data.gaps.map(g=>[g.id,g.description,g.owner]));
 table(['静态覆盖项','结果'],[['未覆盖 route 文件',data.coverage.uncovered_route_files.join(', ')||'无；仅保证文件已纳入，新增分支仍需复核'],['未定位源文件',data.coverage.missing_source_files.join(', ')||'无'],['失效/缺失证据锚点',data.coverage.unresolved_evidence.length],['重复能力 id',data.coverage.duplicate_capability_ids.join(', ')||'无'],['未解析数据引用',data.coverage.unresolved_data_references.join(', ')||'无'],['消费者映射待补',data.coverage.consumer_mapping_pending_ids.length],['已有验证映射待补',data.coverage.verification_mapping_pending_ids.length],['逐 handler 数据读写映射','相关表候选已列，精确 SQL/事务路径仍待补'],['采集期间变化',data.snapshot.source_changed_during_capture.join(', ')||'未检测到已读取文件变化']] );
 put('新增运行时 WIP 的文件/导出与 package 依赖完整保存在 JSON 的 new_runtime_wip / package_dependencies；仅类型声明的接口不代表已完成替代。未提取历史私有会话/数据样本，本报告没有密钥、Cookie、完整环境或原始私有业务记录。');put('');
 put('T01 离线源码清单交付；运行证据、历史数据样本、生产状态和逐方法验收保持待办。后续裁剪必须同时满足真实消费者迁移、数据可读与等价验收，不因未提交、未上线、无页面或无字符串引用而删除。');put('');
 return out.join('\n');
}
const args=process.argv.slice(2);
const format=args.find(a=>a.startsWith('--format='))?.slice(9)??'json';
const from=args.find(a=>a.startsWith('--from-json='))?.slice(12);
const input=from?JSON.parse(readFileSync(resolve(root,from),'utf8')):report;
if(format==='json')process.stdout.write(`${JSON.stringify(input,null,2)}\n`);
else if(format==='markdown')process.stdout.write(markdown(input));
else throw new Error('Use --format=json or --format=markdown');
