import { useLayoutEffect, useRef, useState } from 'react'
import { IconChevronLeftOutlineRegular, IconChevronRightOutlineRegular, IconRefreshOutlineRegular, Modal } from '@physicsos/ui-kit'
import { loadPdfModule } from '@product/optional-modules.ts'
import type { PDFDocumentLoadingTask, PDFDocumentProxy, RenderTask } from 'pdfjs-dist'
import { isExamOriginalUnavailable, type ExamOriginalRef, type PythonLearningApi } from '../api/python-learning.ts'
import css from './ExamOriginal.module.css'

type PdfReaderProps = ExamOriginalRef & {
  api: Pick<PythonLearningApi, 'examOriginalFile'>
  initialPage: number
  onUnavailable: () => void
}

function PdfPage({ pdf, pageNumber, zoom, width }: { pdf: PDFDocumentProxy; pageNumber: number; zoom: number; width: number }) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  useLayoutEffect(() => {
    const canvas = canvasRef.current!
    let disposed = false, render: RenderTask | undefined
    setStatus('loading')
    void (async () => {
      const page = await pdf.getPage(pageNumber)
      if (disposed) return
      const natural = page.getViewport({ scale: 1 })
      const scale = Math.min(width / natural.width * zoom, 4096 / Math.max(natural.width, natural.height))
      const viewport = page.getViewport({ scale })
      const outputScale = Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(12_000_000 / (viewport.width * viewport.height)))
      canvas.width = Math.ceil(viewport.width * outputScale)
      canvas.height = Math.ceil(viewport.height * outputScale)
      canvas.style.width = `${viewport.width}px`
      canvas.style.height = `${viewport.height}px`
      // AnnotationMode.DISABLE: no annotation actions, form fields, links, or viewer layers.
      render = page.render({ canvas, viewport, annotationMode: 0, transform: [outputScale, 0, 0, outputScale, 0, 0], background: '#fff' })
      await render.promise
      if (!disposed) setStatus('ready')
    })().catch(() => { if (!disposed) setStatus('error') })
    return () => {
      disposed = true
      render?.cancel()
      canvas.width = canvas.height = 0
    }
  }, [pdf, pageNumber, zoom, width])

  return <>
    {status === 'loading' && <p className={css.pdfNotice} role="status">正在渲染第 {pageNumber} 页…</p>}
    {status === 'error' && <p className={css.pdfNotice} role="alert">第 {pageNumber} 页无法显示。</p>}
    <canvas ref={canvasRef} hidden={status !== 'ready'} className={css.pdfCanvas} role="img" aria-label={`原卷第 ${pageNumber} 页`} />
  </>
}

const zoomLevels = [0.75, 1, 1.25, 1.5, 2]

function PdfPages({ pdf, initialPage }: { pdf: PDFDocumentProxy; initialPage: number }) {
  const [pageNumber, setPageNumber] = useState(initialPage)
  const [zoom, setZoom] = useState(1)
  const [width, setWidth] = useState(640)
  const scrollRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const region = scrollRef.current!
    const resize = () => { if (region.clientWidth > 24) setWidth(region.clientWidth - 24) }
    resize()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(resize)
    observer.observe(region)
    return () => observer.disconnect()
  }, [])

  const changePage = (page: number) => {
    if (!Number.isInteger(page) || page < 1 || page > pdf.numPages) return
    if (scrollRef.current) { scrollRef.current.scrollTop = 0; scrollRef.current.scrollLeft = 0 }
    setPageNumber(page)
  }

  return <>
    <div className={css.pdfToolbar} role="group" aria-label="原卷预览控制">
      <div className={css.pdfControl}>
        <button type="button" className={css.action} disabled={pageNumber === 1} aria-label="上一页" title="上一页" onClick={() => changePage(pageNumber - 1)}>
          <IconChevronLeftOutlineRegular size={17} />
        </button>
        <label>页码 <select value={pageNumber} onChange={event => changePage(Number(event.currentTarget.value))}>
          {Array.from({ length: pdf.numPages }, (_, index) => <option key={index + 1} value={index + 1}>{index + 1}</option>)}
        </select></label>
        <span className={css.pageCount}>/ {pdf.numPages}</span>
        <button type="button" className={css.action} disabled={pageNumber === pdf.numPages} aria-label="下一页" title="下一页" onClick={() => changePage(pageNumber + 1)}>
          <IconChevronRightOutlineRegular size={17} />
        </button>
      </div>
      <label className={css.pdfControl}>缩放 <select value={zoom} onChange={event => {
        const scale = Number(event.currentTarget.value)
        if (zoomLevels.includes(scale)) setZoom(scale)
      }}>
        {zoomLevels.map(scale => <option key={scale} value={scale}>{scale === 1 ? '适合宽度' : `${scale * 100}%`}</option>)}
      </select></label>
    </div>
    <div className={css.pdfReader} ref={scrollRef} role="region" aria-label="原卷页面" tabIndex={0}>
      <PdfPage pdf={pdf} pageNumber={pageNumber} zoom={zoom} width={width} />
    </div>
  </>
}

function PdfReader({ api, sessionId, eventId, initialPage, onUnavailable }: PdfReaderProps) {
  const [pdf, setPdf] = useState<PDFDocumentProxy>()
  const [error, setError] = useState(false)
  const [attempt, setAttempt] = useState(0)
  useLayoutEffect(() => {
    const controller = new AbortController()
    let task: PDFDocumentLoadingTask | undefined
    const destroy = () => { if (task) { void task.destroy().catch(() => {}); task = undefined } }
    void (async () => {
      const file = await api.examOriginalFile({ sessionId, eventId }, 'paper', controller.signal)
      if (controller.signal.aborted) return
      const [{ getDocument, GlobalWorkerOptions }, data] = await Promise.all([loadPdfModule(), file.arrayBuffer()])
      if (controller.signal.aborted) return
      GlobalWorkerOptions.workerSrc = '/physicsos/pdfjs/pdf.worker.min.js'
      // Bytes already passed the authenticated no-store fetch. No URL, viewer, or scripting manager is supplied.
      const options = {
        data, cMapUrl: '/physicsos/pdfjs/cmaps/', cMapPacked: true, standardFontDataUrl: '/physicsos/pdfjs/standard_fonts/',
        wasmUrl: '/physicsos/pdfjs/wasm/', useWasm: false, enableXfa: false, isEvalSupported: false, enableScripting: false, verbosity: 0,
      }
      task = getDocument(options)
      const document = await task.promise
      if (controller.signal.aborted) return
      if (!Number.isInteger(document.numPages) || document.numPages < initialPage || document.numPages > 60) throw new Error('Invalid PDF pages')
      setPdf(document)
    })().catch(reason => {
      if (controller.signal.aborted) return
      destroy()
      if (isExamOriginalUnavailable(reason)) onUnavailable()
      else setError(true)
    })
    return () => { controller.abort(); destroy() }
  }, [api, sessionId, eventId, initialPage, attempt, onUnavailable])

  if (pdf) return <PdfPages pdf={pdf} initialPage={initialPage} />
  return <div className={`${css.pdfReader} ${css.pdfWaiting}`}>
    {error ? <>
      <p role="alert">原卷 PDF 无法加载。</p>
      <button type="button" className={css.action} onClick={() => { setError(false); setAttempt(n => n + 1) }}>
        <IconRefreshOutlineRegular size={15} />重试加载 PDF
      </button>
    </> : <p role="status">正在加载原卷 PDF…</p>}
  </div>
}

export function ExamOriginalPdf({ title, onClose, ...reader }: PdfReaderProps & { title: string; onClose: () => void }) {
  return <Modal open title="原卷 PDF" closeLabel="关闭原卷 PDF" onClose={onClose} className={css.pdfDialog} contentClassName={css.pdfDialogContent}>
    <p className={css.pdfTitle}>{title}</p>
    <PdfReader {...reader} />
  </Modal>
}
