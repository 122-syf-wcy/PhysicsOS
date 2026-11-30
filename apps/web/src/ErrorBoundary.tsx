import { Component, type ReactNode, type ErrorInfo } from 'react'
import { finishStartup } from './startup.tsx'

/** A failed product chunk remains actionable and cannot silently hide a page. */
export class ErrorBoundary extends Component<{ children: ReactNode }, { error?: Error; revision: number }> {
  override state: { error?: Error; revision: number } = { revision: 0 }
  static getDerivedStateFromError(error: Error) { return { error } }
  override componentDidCatch(error: Error, info: ErrorInfo): void {
    finishStartup(true)
    console.error('Product screen failed', error, info.componentStack)
  }
  override render(): ReactNode {
    if (this.state.error) return <main role="alert" style={{ maxWidth: 720, margin: '10vh auto', padding: 24 }}><h1>页面暂时无法打开</h1><p>{this.state.error.message}</p><button type="button" onClick={() => this.setState(state => ({ error: undefined, revision: state.revision + 1 }))}>重试页面</button><button type="button" onClick={() => location.reload()}>刷新应用</button></main>
    return <div key={this.state.revision} style={{ display: 'contents' }}>{this.props.children}</div>
  }
}
