/** Presentation-only compatibility types. Ordinary React composition in apps/web supplies these props. */
import type { ComponentType, ReactNode } from 'react'
import type { PhysicsosKey } from './client/locales.ts'
import type { ObservableSnapshot, SnapshotSelectorHook, StoreHandle, StoreInstance } from './store.ts'
import type { ProductSessionListState, ProductWorkspaceSnapshot } from './client/session-view-types.ts'
import type { PhysicsSceneCardData } from './client/physics-scene-card.ts'
export type { ObservableSnapshot, SnapshotSelectorHook }
export interface SlotMap {}
export interface SlotFactoryMap {}
export interface LocaleNamespaceMap { physicsos: PhysicsosKey }
export type TranslateNS<_N = 'physicsos'> = (key: PhysicsosKey, params?: Record<string, unknown>) => string
export type PropsLocale<_N = 'physicsos'> = { readonly t: TranslateNS }
export type UseSessions = SnapshotSelectorHook<ProductSessionListState>
export type MainPanelId = string
export interface ProductPanel { readonly id: string; readonly label: string; readonly icon?: ReactNode }
type HookValue<S> = S extends ObservableSnapshot<infer T> ? T : never
type Hooks<H> = { readonly [K in keyof H & string as `use${Capitalize<K>}`]: SnapshotSelectorHook<HookValue<H[K]>> }
type KeyedHooks<H> = { readonly [K in keyof H & string as `use${Capitalize<K>}`]: H[K] extends (key: string) => infer R ? { (key: string): HookValue<NonNullable<R>> | undefined; <S>(key: string, selector: (value: HookValue<NonNullable<R>> | undefined) => S): S } : never }
export type InjectFace<I> = Omit<I, 'hooks' | 'keyedHooks'> & (I extends { readonly hooks: infer H } ? Hooks<H> : object) & (I extends { readonly keyedHooks: infer H } ? KeyedHooks<H> : object)
export interface ProductReadSeats { readonly useSessions: UseSessions; readonly useWorkspaces: SnapshotSelectorHook<ProductWorkspaceSnapshot> }
export type PropsRuntime<K extends string, _EntryKey extends string = string> =
  K extends 'main' ? ProductReadSeats :
  K extends 'sidebar.nav' ? { readonly panels: readonly ProductPanel[]; readonly selectPanel: (id: string) => void; readonly wide?: boolean } :
  K extends 'sidebar.workspaces' ? ProductReadSeats & { readonly wide: boolean } :
  K extends 'sidebar.brand.name' ? { readonly wide?: boolean } :
  K extends 'sidebar.brand.mark' | 'conversation.hero.brand.mark' ? { readonly size?: number; readonly className?: string } :
  K extends 'physicsos.canvas.frame' ? SlotMap extends { 'physicsos.canvas.frame': { owner: infer P } } ? P : object :
  K extends 'conversation.chat.node' ? { readonly node: { readonly key: string; readonly data: PhysicsSceneCardData }; readonly useSession: <S>(selector: (value: { readonly running: boolean }) => S) => S | undefined; readonly useChat: <S>(selector: (value: never) => S) => S | undefined } :
  object
export type BoundActions<H> = H extends StoreHandle<infer T, infer A> ? StoreInstance<T, A>['actions'] : never
export type PropsStore<H> = H extends StoreHandle<infer T, infer A> ? { readonly useStore: SnapshotSelectorHook<T>; readonly actions: StoreInstance<T, A>['actions'] } : object
export interface PropsRenderFactories {
  renderFactorySlot<N extends keyof SlotFactoryMap & string>(name: N, owner: SlotFactoryMap[N] extends { props: infer P } ? P : object, options?: object): ReactNode
}
type FactorySpec<N extends keyof SlotFactoryMap> = SlotFactoryMap[N]
type FactoryProps<N extends keyof SlotFactoryMap> = FactorySpec<N> extends { props: infer P } ? P : object
type FactoryStore<N extends keyof SlotFactoryMap> = FactorySpec<N> extends { store: infer H } ? PropsStore<H> : object
type FactoryInject<N extends keyof SlotFactoryMap> = FactorySpec<N> extends { inject: infer I } ? InjectFace<I> : object
type FactorySlots<N extends keyof SlotFactoryMap> = FactorySpec<N> extends { slots: infer S } ? S : never
export type FactoryInjectParams<N extends keyof SlotFactoryMap> = [FactorySpec<N> extends { store: infer H } ? BoundActions<H> : never]
type FactoryBase<N extends keyof SlotFactoryMap> = ProductReadSeats & PropsLocale & FactoryStore<N> & FactoryInject<N> & PropsRenderFactories
export type FactoryLocalSlotPropsOf<N extends keyof SlotFactoryMap, K extends string> = FactorySlots<N> extends infer S ? K extends keyof S ? S[K] extends { props: infer P } ? P : object : object : object
export type FactoryLocalComponentPropsOf<N extends keyof SlotFactoryMap, K extends string> = FactoryBase<N> & FactoryLocalSlotPropsOf<N, K>
export type FactoryComponentPropsOf<N extends keyof SlotFactoryMap> = FactoryBase<N> & FactoryProps<N> & {
  useFactorySlot<K extends keyof FactorySlots<N> & string>(name: K, component: ComponentType<FactoryLocalComponentPropsOf<N, K>>): ComponentType<FactoryLocalSlotPropsOf<N, K>>
  renderSlot(name: string, owner: object): ReactNode
}
