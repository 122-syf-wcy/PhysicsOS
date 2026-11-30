// Offline, create-only snapshots of the product sources; never archive local credentials or caches.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, writeFileSync, readFileSync, existsSync, lstatSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
const phase = process.argv[2]
if (!/^(?:before|p[012](?:-candidate-[1-9]\d*)?)$/.test(phase)) throw Error('Expected before, a delivery phase, or a numbered candidate')
const root = execFileSync('git', ['rev-parse', '--show-toplevel'], {encoding:'utf8'}).trim()
const head = execFileSync('git', ['rev-parse', 'HEAD'], {cwd:root,encoding:'utf8'}).trim()
const out = resolve(root,'dist','agent-quality-v1',phase)
if (existsSync(out)) throw Error('Frozen source snapshot already exists: '+phase)
const roots = ['services/api/src','services/api/migrations','services/api/tests','services/api/scripts','apps/web/src','apps/web/tests','packages','tools/physics-compute','tools/validation-worker']
const names = execFileSync('git',['ls-files','-co','--exclude-standard','-z','--',...roots],{cwd:root,encoding:'utf8',maxBuffer:32<<20}).split('\0').filter(Boolean)
const files = [...new Set([...names,'services/api/Dockerfile','services/api/alembic.ini','services/api/pyproject.toml','services/api/uv.lock','apps/web/package.json','apps/web/tsconfig.json','apps/web/vite.config.ts','package.json','pnpm-lock.yaml','pnpm-workspace.yaml'])].filter(p => /\.(?:py|tsx?|mts|m?js|css|json|lock|toml|ini|ya?ml)$|\/Dockerfile$/.test(p) && !p.split('/').some(s=>s.startsWith('.')||['node_modules','dist','__pycache__','coverage','vendor'].includes(s)) && existsSync(resolve(root,p)) && lstatSync(resolve(root,p)).isFile()).sort()
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const entries = files.map(p => [p,hash(readFileSync(resolve(root,p)))])
mkdirSync(dirname(out),{recursive:true,mode:0o700}); mkdirSync(out,{mode:0o700})
execFileSync('tar',['-czf',resolve(out,'sources.tar.gz'),'-C',root,'-T','-'],{input:files.join('\n')+'\n'})
const fingerprint=hash(JSON.stringify(entries))
writeFileSync(resolve(out,'manifest.json'),JSON.stringify({phase,head,fingerprint,files:Object.fromEntries(entries)},null,2)+'\n',{flag:'wx',mode:0o600})
console.log(JSON.stringify({phase,head,files:files.length,fingerprint,archive:resolve(out,'sources.tar.gz')}))
