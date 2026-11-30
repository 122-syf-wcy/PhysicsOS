import { useEffect, useState } from 'react'
import { IconCopyOutlineRegular, writeClipboard } from '@physicsos/ui-kit'
import { visualizationError, type PythonLearningApi, type VisualizationSource, type VisualizationWork } from '../api/python-learning.ts'
import { visualizationHref } from '../navigation.ts'
import css from './VisualizationSourceView.module.css'

export const visualizationSourceHref = (versionId: string): string => `${visualizationHref(versionId)}?view=source`

export function VisualizationSourceView({ api, work }: { api: PythonLearningApi; work: VisualizationWork }) {
  const [source, setSource] = useState<VisualizationSource>()
  const [selected, setSelected] = useState('')
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [copy, setCopy] = useState<'done' | 'manual'>()
  const code = work.code
  useEffect(() => {
    if (!code?.canReadSource) return
    const request = new AbortController()
    void api.visualizationSource(work.versionId, request.signal).then(result => {
      if (request.signal.aborted) return
      if (result.workId !== code.workId || result.parentVersionId !== code.parentVersionId) {
        setError('源码版本不匹配，请重新打开。'); return
      }
      setSelected(Object.keys(result.files).sort()[0] ?? '')
      setSource(result)
    }).catch(reason => { if (!request.signal.aborted) setError(visualizationError(reason)) })
    return () => request.abort()
  }, [api, work.versionId, code, attempt])

  const prompt = `修改这个 Three.js 作品：${visualizationHref(work.versionId)}\n修改要求：`
  const files = Object.keys(source?.files ?? {}).sort()
  return <section className={css.source} aria-label="作品源码">
    <header className={css.header}>
      <div className={css.heading}><h2>{work.title}</h2><span>Three.js 源码 · 只读</span></div>
      <a href={visualizationHref(work.versionId)}>返回演示</a>
    </header>
    {error ? <div role="alert" className={css.notice}>{error}{' '}<button type="button" onClick={() => { setError(''); setSource(undefined); setAttempt(n => n + 1) }}>重新读取</button></div>
      : !source ? <p role="status" className={css.notice}>正在读取私有源码…</p>
        : <>
          <div className={css.versions}>
            <span>当前版本 <code>{work.versionId}</code></span>
            {source.parentVersionId && <a href={visualizationSourceHref(source.parentVersionId)}>上一版本源码</a>}
          </div>
          <div className={css.reader}>
            {files.length ? <>
              <label className={css.files}>源码文件<select value={selected} onChange={event => setSelected(event.currentTarget.value)}>
                {files.map(path => <option key={path} value={path}>{path}</option>)}
              </select></label>
              <pre tabIndex={0} aria-label={selected}><code>{source.files[selected]}</code></pre>
            </> : <p className={css.notice}>此版本没有可读的源码文件。</p>}
          </div>
          <footer className={css.footer}>
            <strong>继续修改</strong>
            <p>在原对话选择 Three.js 作品或使用 /visualize-code，附上本版私有链接或版本 ID。</p>
            <button type="button" onClick={() => { void writeClipboard(prompt).then(ok => setCopy(ok ? 'done' : 'manual')) }}>
              <IconCopyOutlineRegular size={14} />{copy === 'done' ? '已复制修改请求' : '复制修改请求'}
            </button>
            {copy === 'manual' && <label className={css.manual}>修改请求<textarea readOnly value={prompt} onFocus={event => event.currentTarget.select()} /></label>}
          </footer>
        </>}
  </section>
}
