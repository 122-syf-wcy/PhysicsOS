import type { PhysicsSceneRef } from '../surface-store.ts'
import type { AddCanvasExperiment } from './types.ts'
import { createSceneObject, readInstanceSource } from '@physicsos/physics-workbench/codec'
import { copyJsonObject, record, text } from '@physicsos/physics-workbench/json'

/** A scene handover retains source conditions and annotations without inventing another physical result. */
export function canvasExperimentOf(ref: PhysicsSceneRef): AddCanvasExperiment {
  const scene = createSceneObject(ref.scene).scene
  const origin = ref.originScene === undefined ? undefined : createSceneObject(ref.originScene).scene
  const release = scene.metadata.experimentRelease
  const metadata = copyJsonObject(scene.metadata)
  const visualization = metadata.questionCodeVisualization === undefined ? undefined
    : record(metadata.questionCodeVisualization, '/scene/metadata/questionCodeVisualization')
  const questionCode = visualization?.status === 'ready' || visualization?.status === 'generating' || visualization?.status === 'failed'
  const artifactId = visualization?.artifactId === undefined ? undefined : text(visualization.artifactId, '/scene/metadata/questionCodeVisualization/artifactId', true)
  const questionId = scene.metadata.sourceQuestionId ?? scene.metadata.lineage?.originQuestionId
  const source = ref.canvasSource === undefined ? readInstanceSource(copyJsonObject({
    kind: questionCode ? 'question-code' : questionId !== undefined ? 'question' : release !== undefined && release.kind !== 'official' ? 'community'
      : ref.buildMode === true ? 'free-build' : 'import',
    id: ref.sceneId,
    ...(questionId === undefined ? {} : { questionId }),
    ...(artifactId === undefined ? {} : { artifactId }),
    ...(scene.metadata.title === undefined ? {} : { title: scene.metadata.title }),
    ...(release === undefined ? {} : { release }),
    metadata: { handover: 'physics-scene', sourceSceneId: ref.sceneId,
      ...(questionCode && visualization !== undefined ? { questionCodeVisualization: copyJsonObject(visualization) } : {}),
      ...(ref.hasVerifiedSolution === undefined ? {} : { hasVerifiedSolution: ref.hasVerifiedSolution }) },
  })) : readInstanceSource(copyJsonObject({ ...ref.canvasSource,
    ...(artifactId === undefined ? {} : { artifactId }),
    ...(release === undefined ? {} : { release }),
    metadata: { ...(ref.canvasSource.metadata ?? {}), handover: 'physics-scene', sourceSceneId: ref.sceneId,
      ...(ref.hasVerifiedSolution === undefined ? {} : { hasVerifiedSolution: ref.hasVerifiedSolution }),
      ...(questionCode && visualization !== undefined ? { questionCodeVisualization: copyJsonObject(visualization) } : {}) },
  }))
  return { scene, source,
    ...(ref.canvasTemplateId === undefined ? {} : { templateId: text(ref.canvasTemplateId, '/scene/templateId', true) }),
    ...(ref.canvasTemplateRelease === undefined ? {} : { templateRelease: ref.canvasTemplateRelease }), ...(origin === undefined ? {} : { originScene: origin }),
    ...(scene.metadata.title === undefined ? {} : { title: scene.metadata.title }),
    ...(release === undefined ? {} : { rendererRelease: release }),
    buildMode: ref.buildMode === true ? 'construct' : 'inspect' }
}
