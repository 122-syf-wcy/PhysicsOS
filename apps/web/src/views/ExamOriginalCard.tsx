import { Fragment, useCallback, useId, useLayoutEffect, useState, type ReactNode } from 'react'
import { IconDeliverDocRegular, IconInspectOutlineRegular, IconRefreshOutlineRegular, IconSearchOutlineRegular } from '@physicsos/ui-kit'
import { MathText } from '@product/physics/MathText.tsx'
import { isExamOriginalUnavailable, type ExamOriginalDescriptor, type ExamOriginalDetail, type ExamOriginalRef, type PythonLearningApi } from '../api/python-learning.ts'
import { ExamOriginalPdf } from './ExamOriginalPdf.tsx'
import css from './ExamOriginal.module.css'

type OriginalApi = Pick<PythonLearningApi, 'examOriginal' | 'examOriginalFile'>
type Figure = NonNullable<ExamOriginalDetail['question']>['figures'][number]

// Keep the original prose verbatim. Only explicit TeX delimiters have meaning;
// Markdown images, links, HTML, and autolinks are treated as plain text.
function OriginalText({ text }: { text: string }) {
  const parts: ReactNode[] = []
  const formulas = /(?<!\\)(?:\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]|\\\(([^\n]+?)\\\)|\$([^$\n]+?)(?<!\\)\$)/g
  let offset = 0
  for (const match of text.matchAll(formulas)) {
    if (match.index > offset) parts.push(text.slice(offset, match.index))
    const expression = match[1] ?? match[2] ?? match[3] ?? match[4]!
    parts.push(<span key={match.index} className={match[1] !== undefined || match[2] !== undefined ? css.displayMath : undefined}>
      <MathText expression={expression} />
    </span>)
    offset = match.index + match[0].length
  }
  parts.push(text.slice(offset))
  return <div className={css.originalText}>{parts}</div>
}

function OriginalFigure({ api, sessionId, eventId, figure, onUnavailable }: ExamOriginalRef & {
  api: OriginalApi; figure: Figure; onUnavailable: () => void
}) {
  const [url, setUrl] = useState<string>()
  const [failed, setFailed] = useState(false)
  useLayoutEffect(() => {
    const controller = new AbortController()
    let visibleUrl: string | undefined
    void api.examOriginalFile({ sessionId, eventId }, figure.id, controller.signal).then(file => {
      if (controller.signal.aborted) return
      visibleUrl = URL.createObjectURL(file)
      setUrl(visibleUrl)
    }).catch(reason => {
      if (controller.signal.aborted) return
      if (isExamOriginalUnavailable(reason)) onUnavailable()
      else setFailed(true)
    })
    return () => {
      controller.abort()
      if (visibleUrl) URL.revokeObjectURL(visibleUrl)
    }
  }, [api, sessionId, eventId, figure.id, onUnavailable])
  return <figure className={css.figure}>
    {failed ? <p role="status">{figure.alt}（原图加载失败）</p>
      : url ? <img src={url} alt={figure.alt} onError={() => { URL.revokeObjectURL(url); setFailed(true); setUrl(undefined) }} />
        : <p role="status">正在加载原图…</p>}
  </figure>
}

type DetailState = { status: 'loading' | 'unavailable' | 'error' } | { status: 'ready'; detail: ExamOriginalDetail }
type FollowupProps = { onFollowup?: () => void; followupDisabled: boolean }
type OriginalCardProps = ExamOriginalRef & FollowupProps & { api: OriginalApi; kind: ExamOriginalDescriptor['kind'] }

export function ExamFollowupButton({ onClick, disabled }: { onClick: () => void; disabled: boolean }) {
  return <button type="button" className={css.action} onClick={onClick} disabled={disabled}>
    <IconSearchOutlineRegular size={16} />继续找题
  </button>
}

function OriginalDetail({ api, sessionId, eventId, kind, onFollowup, followupDisabled }: OriginalCardProps) {
  const [state, setState] = useState<DetailState>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const [pdfOpen, setPdfOpen] = useState(false)
  const onUnavailable = useCallback(() => { setPdfOpen(false); setState({ status: 'unavailable' }) }, [])
  useLayoutEffect(() => {
    const controller = new AbortController()
    const signal = controller.signal
    void api.examOriginal({ sessionId, eventId }, signal).then(detail => {
      if (signal.aborted) return
      if ((kind === 'question') !== Boolean(detail.question)) { setState({ status: 'error' }); return }
      setState({ status: 'ready', detail })
    }).catch(reason => {
      if (!signal.aborted) setState({ status: isExamOriginalUnavailable(reason) ? 'unavailable' : 'error' })
    })
    return () => controller.abort()
  }, [api, kind, sessionId, eventId, attempt])

  if (state.status === 'loading') return <p className={css.notice} role="status">正在加载原件…</p>
  if (state.status === 'unavailable') return <OriginalUnavailable kind={kind} />
  if (state.status !== 'ready') return <div className={css.actions}>
    <p className={css.notice} role="alert">原件加载失败。</p>
    <button type="button" className={css.action} onClick={() => { setState({ status: 'loading' }); setAttempt(n => n + 1) }}>
      <IconRefreshOutlineRegular size={15} />重试加载原件
    </button>
  </div>

  const { detail } = state
  const question = detail.question
  return <Fragment>
    <div className={css.identity}>
      <strong className={css.paperTitle}>{detail.title}</strong>
      <p className={css.metadata}>
        {detail.year != null && <span>{detail.year} 年</span>}
        {detail.edition && <span>{detail.edition}</span>}
        {question ? <span>第 {question.page} 页</span> : detail.pageCount ? <span>共 {detail.pageCount} 页</span> : null}
        <span>{detail.synthetic ? '合成样卷' : '授权展示'}</span>
      </p>
    </div>
    {question && <div className={css.question}>
      <h4>第 {question.number} 题</h4>
      <OriginalText text={question.stem} />
      {question.figures.length > 0 && <div className={css.figures}>
        {question.figures.map(figure => <OriginalFigure key={figure.id} api={api} sessionId={sessionId} eventId={eventId} figure={figure} onUnavailable={onUnavailable} />)}
      </div>}
      {question.choices.length > 0 && <ul className={css.choices} aria-label="原题选项">
        {question.choices.map(choice => <li key={choice.label}><strong>{choice.label}</strong><OriginalText text={choice.text} /></li>)}
      </ul>}
    </div>}
    <div className={css.cardFooter}>
      {detail.originUrl && <p className={css.source}><strong>原件来源：</strong><span>{detail.originUrl}</span></p>}
      {detail.canPreviewPdf
        ? <button type="button" className={`${css.action} ${css.previewButton}`} aria-haspopup="dialog" onClick={() => setPdfOpen(true)}>
          <IconInspectOutlineRegular size={16} />预览原卷 PDF
        </button>
        : <p className={css.notice}>原卷 PDF 不可预览。</p>}
      {onFollowup && <ExamFollowupButton onClick={onFollowup} disabled={followupDisabled} />}
    </div>
    {pdfOpen && <ExamOriginalPdf api={api} sessionId={sessionId} eventId={eventId} title={detail.title}
      initialPage={question?.page ?? 1} onUnavailable={onUnavailable} onClose={() => setPdfOpen(false)} />}
  </Fragment>
}

function OriginalUnavailable({ kind }: { kind: ExamOriginalDescriptor['kind'] }) {
  return <p className={css.notice} role="status">{kind === 'question' ? '原题' : '原卷'}当前不可用。</p>
}

export function ExamOriginalCard({ original, api, ...followup }: FollowupProps & { original: ExamOriginalDescriptor & ExamOriginalRef; api: OriginalApi }) {
  const heading = useId()
  const { sessionId, eventId, kind, status } = original
  return <section className={css.card} aria-labelledby={heading}>
    <div className={css.cardHeader}>
      <IconDeliverDocRegular size={18} />
      <h3 id={heading}>{kind === 'question' ? '试卷原题' : '试卷原卷'}</h3>
    </div>
    {status === 'available'
      ? <OriginalDetail key={JSON.stringify([sessionId, eventId, kind])} api={api} sessionId={sessionId} eventId={eventId} kind={kind} {...followup} />
      : <OriginalUnavailable kind={kind} />}
  </section>
}
