import './polyfills.ts'
import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import './styles.css'
import Shell from './views/Shell.tsx'
import { createProductRuntime } from './product-runtime.ts'
import type { ProductRuntime } from './product-runtime.ts'
import { ErrorBoundary } from './ErrorBoundary.tsx'

function Application() {
  const [runtime] = useState<ProductRuntime>(() => createProductRuntime())
  const [started, setStarted] = useState(false), [failure, setFailure] = useState<Error>()
  useEffect(() => {
    let active = true
    void runtime.start().then(() => { if (active) setStarted(true) }, reason => {
      if (active) setFailure(reason instanceof Error ? reason : new Error(String(reason)))
    })
    return () => { active = false; void runtime.dispose() }
  }, [runtime])
  if (failure) throw failure
  return <Shell runtime={runtime} started={started} />
}

const root = document.getElementById('root')
if (!root) throw new Error('PhysicsOS Web 缺少根节点。')
createRoot(root).render(<ErrorBoundary><Application /></ErrorBoundary>)
