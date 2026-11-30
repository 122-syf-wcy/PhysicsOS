import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { IconChevronLeftOutlineRegular, IconChevronRightOutlineRegular, IconCloseOutlineRegular, IconFullscreenOutlineRegular } from '@physicsos/ui-kit'
import { coursewareCoverUrl } from './api.ts'
import type { CoursewareController } from './controller.ts'
import { ActivityDisplayed } from '../ActivityDisplayed.tsx'
import { CoursewarePlayer, type CoursewarePlayerHandle } from './CoursewarePlayer.tsx'
import { CoursewareAnnotations } from './CoursewareAnnotations.tsx'
import { fitCoursewareStage } from './geometry.ts'
import { loadSoundPropertiesSample, SOUND_PROPERTIES_SAMPLE } from './sample-client.ts'
import type { CoursewareCommand, CoursewareLifecycle, CoursewareSummary, CoursewareTool } from './types.ts'
import css from './Courseware.module.css'

export interface CoursewareSurfaceProps { readonly controller: CoursewareController; readonly deckId?: string | undefined; readonly onOpenDeck?: ((id?: string) => void) | undefined; readonly onClose?: (() => void) | undefined }
type Modal = { readonly type: 'import'; readonly replace: boolean } | { readonly type: 'versions' } | { readonly type: 'draft'; readonly text: string } | { readonly type: 'confirm'; readonly title: string; readonly message: string; readonly run: () => Promise<void> }
const lifecycleText: Record<CoursewareLifecycle, string> = { active: '正常', archived: '已归档', deleted: '已删除' }
const tools: readonly { id: CoursewareTool; title: string; hint: string; symbol: string }[] = [
  { id: 'interaction', title: '交互', hint: '操作课件按钮、滑块和试听', symbol: '↖' },
  { id: 'pen', title: '画笔', hint: '保留原始压力采样', symbol: '✎' },
  { id: 'highlighter', title: '荧光', hint: '半透明整笔划', symbol: '▰' },
  { id: 'eraser', title: '橡皮', hint: '移除整笔划或整形状，不拆分采样', symbol: '⌫' },
  { id: 'line', title: '直线', hint: '拖动绘制直线', symbol: '╱' },
  { id: 'arrow', title: '箭头', hint: '拖动绘制箭头', symbol: '↗' },
  { id: 'rectangle', title: '矩形', hint: '拖动绘制矩形', symbol: '▭' },
  { id: 'ellipse', title: '椭圆', hint: '拖动绘制椭圆', symbol: '○' },
  { id: 'laser', title: '激光', hint: '临时光点，不保存', symbol: '•' },
  { id: 'spotlight', title: '聚光', hint: '移动聚光位置，可调整半径；不保存', symbol: '⊙' },
]
const date = (text: string): string => new Date(text).toLocaleString('zh-CN', { hour12: false })
const size = (bytes: number): string => `${(bytes / 1024 / 1024).toFixed(2)} MiB`
const pngSignature = [137, 80, 78, 71, 13, 10, 26, 10] as const
function Dialog(props: { readonly title: string; readonly onClose: () => void; readonly children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null); const titleId = useId()
  useLayoutEffect(() => { const focus = document.activeElement as HTMLElement | null; dialog.current?.showModal(); return () => { dialog.current?.close(); focus?.focus({ preventScroll: true }) } }, [])
  return <dialog ref={dialog} className={css.dialog} aria-labelledby={titleId} onCancel={event => { event.preventDefault(); props.onClose() }} onClick={event => { if (event.target === event.currentTarget) { const r = event.currentTarget.getBoundingClientRect(); if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) props.onClose() } }}>
    <header className={css.dialogHeader}><h2 id={titleId}>{props.title}</h2><button type="button" onClick={props.onClose} aria-label="关闭对话框">关闭</button></header>{props.children}
  </dialog>
}
function ImportForm(props: { readonly replace: boolean; readonly initialTitle: string; readonly initialDescription: string; readonly maxCoverBytes?: number | undefined; readonly controller: CoursewareController; readonly onDone: (id: string) => void }) {
  const [title, setTitle] = useState(props.initialTitle); const [description, setDescription] = useState(props.initialDescription); const [file, setFile] = useState<File>(); const [busy, setBusy] = useState(false); const [error, setError] = useState<string>()
  const [coverFile, setCoverFile] = useState<File>()
  const [preview, setPreview] = useState<{ readonly file: File; readonly url: string } | { readonly file: File; readonly error: string }>()
  const coverInput = useRef<HTMLInputElement>(null); const coverHintId = useId()
  const maxCoverBytes = props.maxCoverBytes ?? 0
  const canPickCover = Number.isSafeInteger(maxCoverBytes) && maxCoverBytes > 0
  const cover = canPickCover ? coverFile : undefined
  const sizeError = cover && (cover.size < 1 || cover.size > maxCoverBytes) ? `请选择不超过 ${size(maxCoverBytes)} 的非空 PNG。` : undefined
  const currentPreview = preview?.file === cover ? preview : undefined
  const coverError = sizeError ?? (currentPreview && 'error' in currentPreview ? currentPreview.error : undefined)
  const coverUrl = currentPreview && 'url' in currentPreview ? currentPreview.url : undefined
  const coverBlocked = !!cover && (!coverUrl || !!coverError)

  useEffect(() => {
    if (!cover || sizeError) return
    let active = true
    let url: string | undefined
    const decode = async (): Promise<void> => {
      const header = new Uint8Array(await cover.slice(0, pngSignature.length).arrayBuffer())
      if (!active) return
      if (!pngSignature.every((byte, index) => header[index] === byte)) throw new Error('Invalid PNG signature')
      const image = new Image()
      url = URL.createObjectURL(cover)
      image.src = url
      await image.decode()
      if (active) setPreview({ file: cover, url })
    }
    void decode().catch(() => { if (active) setPreview({ file: cover, error: '无法预览封面，请选择有效的 PNG。' }) })
    return () => { active = false; if (url) URL.revokeObjectURL(url) }
  }, [cover, sizeError])

  return <form className={css.importForm} onSubmit={event => { event.preventDefault(); if (!file || !title.trim() || busy || coverBlocked) return; setBusy(true); setError(undefined); void props.controller.importFile(file, title, description, props.replace, cover).then(id => { if (id) props.onDone(id) }, reason => setError(reason instanceof Error ? reason.message : '导入未完成。')).finally(() => setBusy(false)) }}>
    <p>仅支持 UTF-8、自包含 HTML，单文件不超过 16 MiB。图片、字体和程序须内嵌；服务端静态检查，不执行文件或下载外部依赖。原始字节与摘要会保留。</p>
    {props.replace ? <p className={css.notice}>替换使用当前版本的 CAS 校验；旧授课与批注继续绑定旧版本，不会挪到新页。</p> : null}
    <label>HTML 文件<input type="file" accept=".html,.htm,text/html" required disabled={busy} onChange={event => { const chosen = event.target.files?.[0]; setFile(chosen); if (chosen && !title) setTitle(chosen.name.replace(/\.html?$/i, '')); if (chosen && chosen.size > 16 * 1024 * 1024) setError('文件超过 16 MiB，未上传或截断。'); else setError(undefined) }} /></label>
    <label>课件名称<input value={title} maxLength={200} required disabled={busy} onChange={event => setTitle(event.target.value)} /></label>
    <label>简介<textarea value={description} maxLength={2000} rows={3} disabled={busy} onChange={event => setDescription(event.target.value)} /></label>
    {canPickCover ? <div className={css.coverField}>
      <label>封面（可选）<input ref={coverInput} type="file" accept="image/png,.png" aria-describedby={coverHintId} aria-invalid={!!coverError} disabled={busy} onChange={event => { setCoverFile(event.target.files?.[0]); setPreview(undefined) }} /></label>
      <p id={coverHintId} className={css.muted}>PNG · 不超过 {size(maxCoverBytes)}</p>
      {coverError ? <p className={css.error} role="alert">{coverError}</p> : coverUrl ? <div className={css.coverPreview}><img src={coverUrl} alt="封面预览" /></div> : cover ? <p className={css.muted} role="status">正在检查封面…</p> : null}
      {cover ? <button type="button" disabled={busy} onClick={() => { if (coverInput.current) coverInput.current.value = ''; setCoverFile(undefined); setPreview(undefined) }}>移除封面</button> : null}
    </div> : null}
    <p className={css.muted}>首次导入默认私有。学校共享需要导入后明确发布，学生仅能读取当前授权版本。未适配的 HTML 作为单文档显示，不猜测 DOM 或 hash 中的页码；在单文档滚动离开起点时暂停批注。</p>
    {error ? <p className={css.error} role="alert">{error}</p> : null}
    <button className={css.primary} type="submit" disabled={busy || !file || file.size > 16 * 1024 * 1024 || !title.trim() || coverBlocked}>{busy ? '静态校验与保存中…' : props.replace ? '安全导入新版本' : '安全导入课件'}</button>
  </form>
}
function CardCover({ item }: { readonly item: CoursewareSummary }) {
  const [status, setStatus] = useState<'loading' | 'ready' | 'failed'>('loading')
  return <div className={css.cardCover} aria-hidden="true">
    {status !== 'ready' || !item.cover ? <span className={css.fileMark}>HTML</span> : null}
    {item.cover && status !== 'failed' ? <img className={status === 'loading' ? css.coverLoading : undefined} src={coursewareCoverUrl(item.id, item.activeVersionId)} width={item.cover.width} height={item.cover.height} alt="" loading="lazy" decoding="async" onLoad={() => setStatus('ready')} onError={() => setStatus('failed')} /> : null}
  </div>
}
export function CoursewareSurface(props: CoursewareSurfaceProps) {
  const { controller } = props; const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot)
  const root = useRef<HTMLElement>(null); const stageArea = useRef<HTMLDivElement>(null); const player = useRef<CoursewarePlayerHandle>(null)
  const sampleRequest = useRef<AbortController>(); const sampleSequence = useRef(0)
  const [sampleBusy, setSampleBusy] = useState(false)
  useEffect(() => { sampleSequence.current++; sampleRequest.current?.abort(); sampleRequest.current = undefined; setSampleBusy(false); return () => { sampleSequence.current++; sampleRequest.current?.abort(); sampleRequest.current = undefined } }, [state.epoch, state.accountKey, props.deckId])
  const [area, setArea] = useState({ width: 1920, height: 1080 }); const [modal, setModal] = useState<Modal>(); const [search, setSearch] = useState(''); const [resume, setResume] = useState(''); const [presenting, setPresenting] = useState(false); const [confirmBusy, setConfirmBusy] = useState(false)
  const presentButton = useRef<HTMLButtonElement>(null); const wasPresenting = useRef(false)
  useEffect(() => { void controller.initialize() }, [controller, state.epoch])
  useEffect(() => { if (props.deckId) void controller.open(props.deckId); else controller.close(); setModal(undefined); setResume('') }, [controller, props.deckId, state.epoch])
  useEffect(() => {
    const target = stageArea.current; if (!target) return
    let width = -1; let height = -1
    const resize = (): void => { const r = target.getBoundingClientRect(); if (r.width > 0 && r.height > 0 && (width !== r.width || height !== r.height)) { width = r.width; height = r.height; setArea({ width, height }); const current = controller.getSnapshot(); if (current.presentation && !current.lesson?.blankPages.includes(current.activeSlideId ?? '')) { controller.freezePlayer(); void player.current?.command('state').catch(controller.reportError) } else controller.cancelGestureGeneration() } }
    resize(); const observer = new ResizeObserver(resize); observer.observe(target); return () => observer.disconnect()
  }, [controller, !!state.record])
  useEffect(() => {
    const element = root.current
    let nativeFullscreen = false
    const change = (): void => {
      const next = !!element && document.fullscreenElement === element
      if (nativeFullscreen && !next) setPresenting(false)
      nativeFullscreen = next
    }
    setPresenting(false)
    document.addEventListener('fullscreenchange', change)
    return () => {
      document.removeEventListener('fullscreenchange', change)
      if (element && document.fullscreenElement === element) void document.exitFullscreen().catch(() => {})
    }
  }, [props.deckId, state.epoch])
  useEffect(() => {
    if (presenting) root.current?.focus({ preventScroll: true })
    else if (wasPresenting.current) presentButton.current?.focus({ preventScroll: true })
    wasPresenting.current = presenting
  }, [presenting])
  useEffect(() => { const warn = (event: BeforeUnloadEvent): void => { if (controller.getSnapshot().pendingOperationCount || controller.getSnapshot().unsafeDraftCount) { event.preventDefault(); event.returnValue = '' } }; window.addEventListener('beforeunload', warn); return () => window.removeEventListener('beforeunload', warn) }, [controller])
  const run = (task: () => Promise<void>): void => { void task().catch(controller.reportError) }
  const command = async (name: CoursewareCommand, slideId?: string): Promise<void> => { controller.freezePlayer(); if (state.lesson?.blankPages.includes(state.activeSlideId ?? '')) await controller.returnToSlides(); if (!player.current) throw new Error('课件播放器尚未连接。'); await player.current.command(name, slideId) }
  const exitPresentation = (): void => {
    setPresenting(false)
    if (root.current && document.fullscreenElement === root.current) void document.exitFullscreen().catch(() => {})
  }
  const enterPresentation = (): void => {
    const element = root.current
    if (!element) return
    controller.setTool('interaction')
    setPresenting(true)
    // A denied native request still leaves a full-window presentation.
    if (document.fullscreenEnabled) void element.requestFullscreen?.().catch(() => {})
  }
  const openDeck = (id: string): void => { if (props.onOpenDeck) props.onOpenDeck(id); else run(() => controller.open(id)) }
  const importSample = (): void => {
    if (sampleRequest.current || state.capabilities?.canImport !== true) return
    const request = new AbortController(), sequence = ++sampleSequence.current, owner = state.accountKey
    sampleRequest.current = request; setSampleBusy(true)
    void loadSoundPropertiesSample({ signal: request.signal }).then(async file => {
      const current = controller.getSnapshot()
      if (request.signal.aborted || sampleSequence.current !== sequence || current.epoch !== state.epoch || current.accountKey !== owner || current.record || current.capabilities?.canImport !== true) return
      const id = await controller.importFile(file, SOUND_PROPERTIES_SAMPLE.title, SOUND_PROPERTIES_SAMPLE.description)
      if (id && !request.signal.aborted && sampleSequence.current === sequence && controller.getSnapshot().accountKey === owner) props.onOpenDeck?.(id)
    }).catch(error => {
      if (!request.signal.aborted && sampleSequence.current === sequence) controller.reportError(error)
    }).finally(() => {
      if (sampleSequence.current === sequence) { sampleRequest.current = undefined; setSampleBusy(false) }
    })
  }
  const closeDeck = (): void => { controller.close(); props.onOpenDeck?.() }
  const confirm = (title: string, message: string, task: () => Promise<void>): void => setModal({ type: 'confirm', title, message, run: task })
  const deck = state.record?.deck; const version = state.record?.versions.find(v => v.id === state.versionId)
  const documentMode = version?.mode === 'document'
  const blank = !!state.lesson?.blankPages.includes(state.activeSlideId ?? '')
  const stage = blank ? fitCoursewareStage(area.width, area.height, version?.width, version?.height) : state.presentation?.stage
  const editable = !!controller.editOwner(); const page = state.page
  const saveText = !state.lesson ? '只读播放 · 开始授课后保存批注' : !state.playerReady && !blank ? `${documentMode ? '课件' : '分页'}状态未确认 · 批注已暂停` : !page ? '正在载入本页批注' : page.status === 'saving' ? '正在保存…' : page.status === 'offline' ? '离线草稿 · 尚未确认' : page.status === 'conflict' ? '版本冲突 · 草稿保留' : page.status === 'readonly' ? '只读 · 草稿仅供导出' : page.status === 'draft-error' ? '本机草稿未完整写入' : page.status === 'loading' ? '正在读取…' : page.pendingCount ? `待保存 ${page.pendingCount} 项操作` : '批注已保存'
  return <main ref={root} tabIndex={-1} data-courseware-classroom data-courseware-presenting={presenting && deck && deck.lifecycle !== 'deleted' ? '' : undefined} data-active-slide={state.activeSlideId} data-lesson-session={state.lesson?.id} data-deck-version={state.versionId} className={`${css.surface} ${deck || props.deckId ? css.classroom : css.library}`} aria-label={presenting ? '课件全屏演示' : 'HTML 课件与授课'} onKeyDown={event => {
    const target = event.target as HTMLElement
    if (!modal && presenting && event.key === 'Escape') { event.preventDefault(); exitPresentation(); return }
    if (target.closest('input,textarea,select,[contenteditable="true"],[role="slider"]') || modal) return
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z' && editable) { event.preventDefault(); event.shiftKey ? controller.redo() : controller.undo(); return }
    if (event.ctrlKey || event.metaKey || event.altKey || !presenting && target.closest('button,a')) return
    if (event.key === 'Escape') { controller.setTool('interaction'); return }
    if (event.key.toLowerCase() === 'f' && deck && (presenting || state.presentation || blank)) { event.preventDefault(); if (presenting) exitPresentation(); else enterPresentation(); return }
    if (documentMode || !state.presentation || blank) return
    if (['ArrowRight', 'PageDown'].includes(event.key)) { event.preventDefault(); run(() => command('next')) }
    if (['ArrowLeft', 'PageUp'].includes(event.key)) { event.preventDefault(); run(() => command('prev')) }
    if (event.key === 'Home') { event.preventDefault(); run(() => command('goto', state.presentation!.slides[0]!.id)) }
    if (event.key === 'End') { event.preventDefault(); run(() => command('goto', state.presentation!.slides.at(-1)!.id)) }
  }}>
    {state.accountKey && state.displayEntryId && state.status === 'ready' && !state.busy && !state.error && ((!deck && !props.deckId) || state.presentation) ? <ActivityDisplayed module="courseware" accountKey={state.accountKey} entryId={state.displayEntryId} /> : null}
    <header className={css.header}><div><p className={css.eyebrow}>PHYSICSOS · 教学工具</p><h1>{deck?.title ?? '课件库'}</h1><p className={css.subtitle}>{deck ? `${lifecycleText[deck.lifecycle]} · ${deck.sharing === 'school' ? '学校共享' : '私有'} · ${version ? `v${version.number} / ${version.mode === 'slides' ? `${version.slideIds.length} 页` : '单文档'}` : ''}` : '安全导入本地 HTML，在同一课堂里互动、书写与演示。'}</p></div><div className={css.headerActions}>
      {deck && deck.lifecycle !== 'deleted' ? <button ref={presentButton} className={`${css.primary} ${css.fullscreenButton}`} type="button" disabled={!state.presentation && !blank} onClick={enterPresentation}><IconFullscreenOutlineRegular size={15} aria-hidden="true" />全屏演示</button> : null}
      {deck ? <button type="button" onClick={closeDeck}>返回课件库</button> : null}{!deck && state.capabilities?.canImport ? <><button type="button" className={css.primary} disabled={sampleBusy || state.busy} onClick={() => setModal({ type: 'import', replace: false })}>导入 HTML 课件</button><button type="button" disabled={sampleBusy || state.busy} onClick={importSample}>{sampleBusy ? '校验并导入示例中…' : '导入 31 页声音课件'}</button></> : null}{props.onClose ? <button type="button" onClick={props.onClose}>返回实验</button> : null}</div></header>
    {!state.capabilities?.writesEnabled && state.capabilities ? <p className={css.notice} role="status">当前为兼容只读模式，已存课件与授课可读取；导入、发布及新笔迹不会写入。</p> : null}
    {state.unsafeDraftCount ? <div className={css.error} role="alert"><span>{state.unsafeDraftCount} 页草稿尚未完整写入本机，切页不会丢弃，但关闭标签页可能丢失。请先导出所有未提交草稿。</span><button type="button" onClick={() => { const text = controller.exportAllDrafts(); if (text) setModal({ type: 'draft', text }) }}>导出全部未提交草稿</button></div> : null}
    {state.error ? <div className={css.error} role="alert"><span>{state.error}</span><button type="button" onClick={() => controller.reportError('')}>收起提示</button></div> : null}
    {!deck && props.deckId ? <div className={css.empty} role="status"><h2>{state.error ? '课件未能打开' : '正在载入课件…'}</h2><p>只有服务器授权的资源才能显示；本机草稿不会替代权限与生命周期状态。</p><button type="button" onClick={closeDeck}>返回课件库</button></div> : !deck ? <>
      <section className={css.libraryTools} aria-label="课件筛选"><form className={css.search} onSubmit={event => { event.preventDefault(); run(() => controller.list({ search })) }}><input aria-label="搜索课件" value={search} maxLength={200} placeholder="搜索名称与简介" onChange={event => setSearch(event.target.value)} /><button type="submit">搜索</button></form><label>状态<select aria-label="课件状态" value={state.filter.lifecycle} onChange={event => run(() => controller.list({ lifecycle: event.target.value as CoursewareLifecycle }))}>{Object.entries(lifecycleText).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label><label>范围<select aria-label="课件范围" value={state.filter.scope} onChange={event => run(() => controller.list({ scope: event.target.value as 'all' | 'mine' | 'school' }))}><option value="all">全部已授权</option><option value="mine">我的课件</option><option value="school">学校共享</option></select></label></section>
      {state.status === 'loading' ? <p role="status" className={css.empty}>正在读取课件库…</p> : null}
      <section className={css.libraryGrid} aria-label="课件列表">{state.items.map(item => <article className={css.card} key={item.id}>
        <CardCover key={item.activeVersionId} item={item} />
        <div className={css.cardTop}><span className={css.tag}>{item.sharing === 'school' ? '学校共享' : '私有'}</span><span className={css.tag}>{lifecycleText[item.lifecycle]}</span></div>
        <h2>{item.title}</h2><p>{item.description || '自包含 HTML 课件'}</p>
        <footer><span>{item.versionCount} 个授权版本 · {date(item.updatedAt)}</span><button type="button" className={css.primary} onClick={() => openDeck(item.id)}>{item.lifecycle === 'deleted' ? '查看与恢复' : '打开课件'}</button></footer>
      </article>)}</section>
      {!state.busy && state.status !== 'loading' && !state.items.length ? <div className={css.empty}><h2>{state.filter.lifecycle === 'deleted' ? '没有已删除课件' : '暂时没有符合条件的课件'}</h2><p>{state.capabilities?.canImport ? '导入自包含 HTML，校验通过后即可在这里授课。' : '当前账号可阅读已向本校明确发布的课件。'}</p></div> : null}
      {state.nextCursor ? <button type="button" className={css.more} disabled={state.busy} onClick={() => run(() => controller.list(undefined, true))}>继续加载</button> : null}
      <p className={css.muted}>适配课件使用独立翻页协议，批注按课件版本、授课实例与稳定页标识保存。普通 HTML 明确作为单文档，不自动猜页。归档/删除均可恢复，不清理旧授课或原始文件。</p>
    </> : <>
      <section className={css.deckActions} aria-label="课件版本与管理"><label>查看版本<select aria-label="课件版本" value={state.versionId ?? ''} disabled={state.busy || deck.lifecycle === 'deleted'} onChange={event => run(() => controller.open(deck.id, event.target.value))}>{state.record!.versions.map(v => <option key={v.id} value={v.id}>v{v.number}{v.id === deck.activeVersionId ? ' · 当前发布' : ' · 历史版本'}</option>)}</select></label><button type="button" onClick={() => setModal({ type: 'versions' })}>版本与来源</button>{deck.canManage ? <><button type="button" disabled={deck.lifecycle !== 'active'} onClick={() => setModal({ type: 'import', replace: true })}>替换新版本</button>{version && version.id !== deck.activeVersionId ? <button type="button" disabled={deck.lifecycle !== 'active'} onClick={() => confirm('回退当前版本', '当前发布指针将以 CAS 校验切换到此版本。其它版本及旧课笔迹保持不变。', () => controller.activateVersion(version.id))}>将此版本设为当前</button> : null}{deck.lifecycle === 'active' ? <><button type="button" onClick={() => confirm(deck.sharing === 'school' ? '取消学校共享' : '发布到本校', deck.sharing === 'school' ? '取消后其它账号不能再访问；原有授课草稿不会赋予访问权限。' : '本校已登录学生和教师将能只读当前发布版本。原始文件、历史版本和本人笔迹不会随之公开。', () => controller.manage(deck.sharing === 'school' ? 'unpublish' : 'publish'))}>{deck.sharing === 'school' ? '取消共享' : '发布到本校'}</button><button type="button" onClick={() => confirm('归档课件', '归档将停止发布与新保存；所有版本和授课实例保留，可恢复。', () => controller.manage('archive'))}>归档</button></> : null}{deck.lifecycle === 'archived' ? <button type="button" onClick={() => run(() => controller.manage('unarchive'))}>恢复正常</button> : null}{deck.lifecycle === 'deleted' ? <button type="button" className={css.primary} onClick={() => run(() => controller.manage('restore'))}>恢复课件</button> : <button type="button" className={css.dangerText} onClick={() => confirm('删除课件', '课件进入可恢复的已删除列表，不永久清空。旧自动保存与离线重试不能复活它；未提交草稿可先导出。', () => controller.manage('delete'))}>删除</button>}</> : null}</section>
      {deck.lifecycle !== 'deleted' ? <>
        <section className={css.lessonBar} aria-label="授课实例"><span>{state.lesson ? `本堂课 · ${date(state.lesson.createdAt)}` : '只读预览，不计为已完成授课'}</span>{state.lessons.length ? <><select aria-label="恢复已有授课" value={resume} onChange={event => setResume(event.target.value)}><option value="">选择已有授课</option>{state.lessons.map(lesson => <option key={lesson.id} value={lesson.id}>{date(lesson.createdAt)} · {lesson.blankPages.length} 张临时白板</option>)}</select><button type="button" disabled={!resume || state.busy} onClick={() => run(() => controller.startLesson(resume))}>继续这堂课</button></> : null}{deck.canTeach ? <button type="button" className={css.primary} disabled={state.busy} onClick={() => state.lesson ? confirm('新开一堂课', '新堂课拥有独立笔迹；旧堂课及其草稿会保留。', () => controller.startLesson()) : run(() => controller.startLesson())}>新开一堂课</button> : null}<span className={css.saveState} role="status" data-save-status={page?.status ?? 'preview'}>{saveText}</span></section>
        {documentMode ? <p className={css.notice}>单文档模式：不推测第三方 HTML 的分页。导入视口 {version.width}×{version.height}；滚动离开起点或打开课件弹层时暂停批注，请返回起点后继续书写。</p> : null}
        <section className={css.toolStrip} aria-label="课堂工具">
          <div className={css.toolModes} role="group" aria-label="批注工具">
            {tools.map(tool => <button key={tool.id} type="button" title={`${tool.title}：${tool.hint}`} aria-label={`${tool.title}：${tool.hint}`} aria-pressed={state.tool === tool.id} disabled={tool.id !== 'interaction' && !editable} onClick={() => controller.setTool(tool.id)}><span aria-hidden="true">{tool.symbol}</span></button>)}
          </div>
          <div className={css.toolSettings}>
            <label>颜色<input type="color" aria-label="笔迹颜色" value={state.color} onChange={event => controller.setColor(event.target.value)} /></label>
            <label>粗细<input type="range" aria-label="笔迹粗细" min={1} max={20} step={1} value={state.width} onChange={event => controller.setWidth(Number(event.target.value))} /><output>{state.width}</output></label>
            {state.tool === 'spotlight' ? <label>光圈<input type="range" aria-label="聚光灯半径" min={40} max={600} step={10} value={state.spotlightRadius} onChange={event => controller.setSpotlightRadius(Number(event.target.value))} /></label> : null}
          </div>
          <div className={css.toolActions}>
            <button type="button" className={css.iconButton} title="撤销" aria-label="撤销" disabled={!editable || !page?.canUndo} onClick={() => controller.undo()}><span aria-hidden="true">↶</span></button>
            <button type="button" className={css.iconButton} title="重做" aria-label="重做" disabled={!editable || !page?.canRedo} onClick={() => controller.redo()}><span aria-hidden="true">↷</span></button>
            <button type="button" disabled={!editable || !page?.scene.primitives.length} onClick={() => { const owner = controller.editOwner(); if (owner) confirm('清空本页批注', '只清空当前页；可撤销，不影响其它页或其它堂课。', async () => controller.clear(owner)) }}>清空本页</button>
            <button type="button" disabled={!state.lesson || !deck.canTeach} onClick={() => run(async () => { await player.current?.command('stop-audio').catch(() => {}); await controller.addBlankPage() })}>＋ 空白板页</button>
          </div>
        </section>
        {page?.message ? <div className={page.status === 'conflict' || page.status === 'draft-error' ? css.error : css.notice} role="status"><span>{page.message}</span>{['offline', 'draft-error'].includes(page.status) ? <button type="button" onClick={() => run(() => controller.retry())}>重试保存</button> : null}{page.status === 'conflict' ? <><button type="button" onClick={() => confirm('重放本机操作', '在最新服务器批注上逐项重放。若同一图元已被修改，将停止而不覆盖它。', () => controller.replayConflict())}>安全重放</button><button type="button" onClick={() => controller.enterReadonly()}>只读保留</button></> : null}{['conflict', 'readonly', 'draft-error'].includes(page.status) ? <button type="button" onClick={() => confirm('重新读取服务器', '将丢弃本页未提交操作，请先导出草稿。服务器墓碑和权限状态始终优先。', () => controller.discardLocal())}>放弃本机并重载</button> : null}<button type="button" onClick={() => { const text = controller.exportDraft(); if (text) setModal({ type: 'draft', text }) }}>导出草稿</button></div> : null}
        <div ref={stageArea} className={css.stageArea} data-testid="courseware-stage-area">{state.ticket ? <CoursewarePlayer ref={player} ticket={state.ticket} hidden={blank} onState={controller.setPresentation} onError={error => { controller.freezePlayer(); controller.reportError(error) }} onDisconnected={controller.freezePlayer} onFullscreenRequest={() => controller.reportError('请点击课堂工具栏的「全屏」按钮，浏览器要求直接用户操作。')} /> : <div className={css.connecting}>正在获取私有课件票据…</div>}{blank && stage ? <div className={css.blankStage} data-testid="courseware-blank-page" style={{ left: stage.rect.x, top: stage.rect.y, width: stage.rect.width, height: stage.rect.height }} /> : null}{stage ? <CoursewareAnnotations controller={controller} stage={stage} scene={page?.scene ?? { schemaVersion: 1, primitives: [] }} generation={state.generation} tool={state.tool} color={state.color} width={state.width} spotlightRadius={state.spotlightRadius} enabled={editable && (blank || state.playerReady && state.presentation?.interactive === true)} visible={blank || state.playerReady && state.presentation?.interactive === true} /> : null}</div>
        <footer className={css.navigation} aria-label={documentMode ? '课件导航' : '课件翻页'}>
          {!documentMode ? <><button type="button" disabled={!state.presentation || !blank && state.presentation.index === 0} onClick={() => run(() => command('prev'))}>上一页</button>
            <label>课件页<select aria-label="跳转课件页" disabled={!state.presentation} value={blank ? '' : state.presentation?.slideId ?? ''} onChange={event => run(() => command('goto', event.target.value))}>{blank ? <option value="">正在临时白板</option> : null}{state.presentation?.slides.map((slide, index) => <option key={slide.id} value={slide.id}>{index + 1}. {slide.title}</option>)}</select></label></> : null}
          <span>{blank ? `临时白板 ${state.lesson!.blankPages.indexOf(state.activeSlideId!) + 1}` : documentMode ? '单文档' : state.presentation ? `${state.presentation.index + 1} / ${state.presentation.total}` : '等待分页协议'}</span>
          {!documentMode ? <><button type="button" disabled={!state.presentation || !blank && state.presentation.index === state.presentation.total - 1} onClick={() => run(() => command('next'))}>下一页</button>
            <button type="button" disabled={!state.presentation || version?.mode !== 'slides'} onClick={() => run(() => command('outline'))}>目录</button>
            <button type="button" disabled={!state.presentation || version?.mode !== 'slides'} onClick={() => run(() => command('notes'))}>备注</button>
            <button type="button" disabled={!state.presentation || version?.mode !== 'slides'} onClick={() => run(() => command('motion'))}>动画开关</button></> : null}
          {state.lesson?.blankPages.length ? <label>临时白板<select aria-label="选择临时白板页" value={blank ? state.activeSlideId : ''} onChange={event => { if (event.target.value) run(async () => { await player.current?.command('stop-audio').catch(() => {}); await controller.selectBlank(event.target.value) }); else run(() => controller.returnToSlides()) }}><option value="">返回课件</option>{state.lesson.blankPages.map((id, index) => <option key={id} value={id}>空白板 {index + 1}</option>)}</select></label> : null}
          <button type="button" disabled={!page} onClick={() => { const text = controller.exportDraft(); if (text) setModal({ type: 'draft', text }) }}>草稿</button>
          <button type="button" onClick={() => run(() => controller.renewTicket())}>重连</button>
        </footer>
        {presenting ? <footer className={css.presentationBar} aria-label="全屏演示控件">
          <div className={css.presentationPages}>
            {blank ? <button type="button" onClick={() => run(() => controller.returnToSlides())}>返回课件</button> : !documentMode && state.presentation ? <>
              <button type="button" aria-label="上一页" title="上一页" disabled={state.presentation.index === 0} onClick={() => run(() => command('prev'))}><IconChevronLeftOutlineRegular size={18} aria-hidden="true" /></button>
              <span aria-live="polite">{state.presentation.index + 1} / {state.presentation.total}</span>
              <button type="button" aria-label="下一页" title="下一页" disabled={state.presentation.index === state.presentation.total - 1} onClick={() => run(() => command('next'))}><IconChevronRightOutlineRegular size={18} aria-hidden="true" /></button>
            </> : null}
          </div>
          <button type="button" className={css.presentationExit} aria-label="退出全屏演示" title="退出全屏演示" onClick={exitPresentation}><IconCloseOutlineRegular size={18} aria-hidden="true" /></button>
        </footer> : null}
      </> : <div className={css.empty}><h2>课件已删除</h2><p>原始文件、版本和授课记录已保留。恢复后可继续读取；旧自动保存不会使它重新出现。</p>{page ? <button type="button" onClick={() => { const text = controller.exportDraft(); if (text) setModal({ type: 'draft', text }) }}>导出本机未提交草稿</button> : null}</div>}
    </>}
    {modal ? <Dialog title={modal.type === 'import' ? modal.replace ? '导入替换版本' : '安全导入 HTML 课件' : modal.type === 'versions' ? '版本与来源' : modal.type === 'draft' ? '导出本页草稿' : modal.title} onClose={() => { if (!confirmBusy) setModal(undefined) }}>
      {modal.type === 'import' ? <ImportForm replace={modal.replace} initialTitle={modal.replace ? deck?.title ?? '' : ''} initialDescription={modal.replace ? deck?.description ?? '' : ''} maxCoverBytes={state.capabilities?.limits.maxCoverBytes} controller={controller} onDone={id => { setModal(undefined); props.onOpenDeck?.(id) }} /> : modal.type === 'versions' ? <div className={css.versionList}>{state.record?.versions.map(v => <article key={v.id}><h3>v{v.number} {v.id === deck?.activeVersionId ? '· 当前发布版本' : ''}</h3><p>{date(v.createdAt)} · 原文件 {size(v.source.bytes)} · 适配文件 {size(v.content.bytes)}</p><p>适配器：<code>{v.adapterVersion}</code> · {v.mode === 'slides' ? `${v.slideIds.length} 个稳定页标识` : '单文档，无推测页码'}</p><p>原始 SHA-256：<code>{v.source.digest}</code></p><p>适配 SHA-256：<code>{v.content.digest}</code></p>{deck?.mine && deck.lifecycle !== 'deleted' ? <a href={`/physicsos/courseware/${encodeURIComponent(deck.id)}/source/${encodeURIComponent(v.id)}`}>下载不可变原始 HTML</a> : null}</article>)}</div> : modal.type === 'draft' ? <div className={css.draftExport}><p>此 JSON 包含当前账号、版本、授课、页标识、原始压力采样和未确认操作。可全选复制保存；不要公开其中的课堂笔迹。</p><textarea aria-label="完整课件批注草稿 JSON" readOnly rows={14} value={modal.text} onFocus={event => event.currentTarget.select()} /></div> : <div className={css.confirmBody}><p>{modal.message}</p><div className={css.confirmActions}><button type="button" disabled={confirmBusy} onClick={() => setModal(undefined)}>取消</button><button type="button" className={css.primary} disabled={confirmBusy} onClick={() => { setConfirmBusy(true); void modal.run().then(() => setModal(undefined), controller.reportError).finally(() => setConfirmBusy(false)) }}>{confirmBusy ? '处理中…' : '确认'}</button></div></div>}
    </Dialog> : null}
  </main>
}
