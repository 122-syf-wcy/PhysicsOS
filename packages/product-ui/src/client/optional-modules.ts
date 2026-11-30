/** Product-owned dynamic imports become ordinary Vite chunks; they never go through a Harness module table. */
export function loadWorkspaceModule(): Promise<typeof import('./optional/workspace.ts')> { return import('./optional/workspace.ts') }
export function loadCanvasModule(): Promise<typeof import('./optional/canvas.ts')> { return import('./optional/canvas.ts') }
export function loadAdminModule(): Promise<typeof import('./optional/admin.ts')> { return import('./optional/admin.ts') }
export function loadPdfModule(): Promise<typeof import('./optional/pdf.ts')> { return import('./optional/pdf.ts') }
export function loadOptics3DModule(): Promise<typeof import('./optional/optics3d.ts')> { return import('./optional/optics3d.ts') }
export function loadGemini3DModule(): Promise<typeof import('./optional/gemini3d.ts')> { return import('./optional/gemini3d.ts') }
