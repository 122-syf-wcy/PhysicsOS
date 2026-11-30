import { lazy, Suspense, type ReactElement } from 'react'
import type { SceneChatCardProps, SceneCardBodyProps } from './SceneChatCard.tsx'
import { LoadingState } from './LoadingState.tsx'

/** Static build chunks are addressed by product-owned import paths, never by a plugin module table. */
const SceneChatCard = lazy(async () => ({ default: (await import('./SceneChatCard.tsx')).SceneChatCard }))
const SceneCardBody = lazy(async () => ({ default: (await import('./SceneChatCard.tsx')).SceneCardBody }))
const Loading = (): ReactElement => <LoadingState />
export function OptionalSceneChatCard(props: SceneChatCardProps) { return <Suspense fallback={<Loading />}><SceneChatCard {...props} /></Suspense> }
/** The turn-tail only mounts this after a published scene is present. */
export function OptionalSceneCardBody(props: SceneCardBodyProps) { return <Suspense fallback={<Loading />}><SceneCardBody {...props} /></Suspense> }
