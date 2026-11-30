// The product's card covers are generated picture plates. The film paints each cover with the experiment's own 3D renderer
// instead: this stand-in leaves a <canvas> seat that js/pages.js fills.
import { resolveArtKey, artTemplateIdOfSceneId as templateOfScene } from '@client/physics/experiment-artwork.tsx?real'
export { TEMPLATE_ART, resolveArtKey } from '@client/physics/experiment-artwork.tsx?real'
/** The film names its stand-in scenes "<template>-film"; real scene ids resolve as in the product. */
export const artTemplateIdOfSceneId = (sceneId: string): string | undefined => templateOfScene(sceneId) ?? (sceneId.endsWith('-film') ? sceneId.slice(0, -5) : undefined)
export type { ExperimentArtProps } from '@client/physics/experiment-artwork.tsx?real'

export function ExperimentArt({ templateId, kind, className }: { templateId?: string | undefined; kind?: 'experiment' | 'question' | undefined; fit?: 'contain' | 'cover' | undefined; className?: string | undefined }) {
  return <canvas className={className} data-film-art={resolveArtKey(templateId, kind)} data-template={templateId ?? ''} aria-hidden="true" />
}
