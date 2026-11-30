// @vitest-environment jsdom
import { fireEvent, screen, within } from '@testing-library/react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { AuthGate } from '@product/AuthGate.tsx'
import type { RegisterOutcome } from '@product/auth-api.ts'
import type { AuthState } from '@product/auth-store.ts'
import { en, zh } from '@product/locales.ts'
import { bindSource, Cell } from '../src/kernel/observable.ts'

let root: Root | undefined

async function visit(language: 'zh' | 'en' = 'en') {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  const copy = language === 'en' ? en : zh
  const auth = new Cell<AuthState>({ status: 'guest' })
  const register = vi.fn(async (): Promise<RegisterOutcome> => { throw new Error('Unexpected registration') })
  await act(async () => {
    root!.render(<AuthGate language={language} t={key => copy[key]} useAuth={bindSource(auth)}
      login={async () => { throw new Error('Unexpected login') }} register={register}
      searchSchools={async () => ({ schools: [] })} forgotPassword={async () => ({ ok: true })}
      decoration={<div data-auth-water-backdrop="" aria-hidden="true"><canvas data-workspace-water="" /></div>}
    />)
  })
  return { copy, auth, register }
}

const button = (name: string) => screen.getByRole('button', { name })
const click = (node: HTMLElement) => act(async () => { fireEvent.click(node) })

afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = undefined
  document.body.replaceChildren()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

it('keeps one decorative sibling behind the auth scroller and retains recovery and role help', async () => {
  const { copy, auth } = await visit()
  const gate = document.querySelector<HTMLElement>('[data-physicsos-auth-gate]')!
  const scroll = gate.querySelector('[data-auth-scroll]')!
  const decoration = gate.querySelector('[data-auth-water-backdrop][aria-hidden="true"]')!
  expect(scroll.parentElement).toBe(gate)
  expect(decoration.parentElement).toBe(gate)
  expect(gate.querySelectorAll('canvas[data-workspace-water]')).toHaveLength(1)
  expect(scroll.querySelector('[data-auth-artwork="welcome"]')).not.toBeNull()
  expect(scroll.textContent).not.toContain('One entrance for students, teachers and administrators')

  await click(button(copy['auth.forgot.link']))
  expect(scroll.querySelector('[data-physicsos-auth-view="forgot"]')).not.toBeNull()
  expect(gate.querySelector('[data-auth-water-backdrop]')).toBe(decoration)
  await click(button(copy['auth.forgot.toLogin']))
  await click(button(copy['auth.login.toRegister']))
  const roles = button(copy['auth.welcome.teacherHelp'])
  await click(roles)
  expect(screen.getByRole('dialog').textContent).toContain(copy['auth.welcome.roles'])
  await click(button(copy['auth.welcome.close']))
  expect(document.activeElement).toBe(roles)

  await act(async () => { auth.set({ status: 'authed', user: { id: 'student', username: 'student', displayName: 'Student', schoolId: 'school', schoolName: 'School', role: 'STUDENT' } }) })
  expect(gate.isConnected).toBe(false)
})

it.each([['production', true], ['auth-policy-review', false]] as const)(
  'preserves current copy in mode %s with PROD=%s', async (mode, prod) => {
    vi.stubEnv('MODE', mode)
    vi.stubEnv('PROD', prod)
    const { copy, register } = await visit()
    await click(button(copy['auth.welcome.privacy']))
    expect(screen.getByRole('dialog').textContent).toContain(copy['auth.welcome.privacyBody'])
    expect(document.querySelector('[data-auth-legal-draft]')).toBeNull()
    await click(button(copy['auth.welcome.close']))
    await click(button(copy['auth.login.toRegister']))
    await click(button(copy['auth.terms.read']))
    expect(screen.getByRole('dialog').textContent).toContain(copy['auth.welcome.termsBody'])
    expect(document.querySelector('[data-auth-legal-draft]')).toBeNull()
    await click(button(copy['auth.welcome.close']))
    expect((screen.getByRole('checkbox', { name: copy['auth.terms'] }) as HTMLInputElement).checked).toBe(false)
    expect(register).not.toHaveBeenCalled()
  },
)

it.each([
  ['zh', '隐私政策', '使用条款', '审阅草稿 · 尚未生效'],
  ['en', 'Privacy Policy', 'Terms of Use', 'Review draft · not in effect'],
] as const)('opens the %s drafts in a focusable native reader without accepting them', async (language, privacyTitle, termsTitle, badge) => {
  vi.stubEnv('MODE', 'auth-policy-review')
  vi.stubEnv('PROD', true)
  const { copy, register } = await visit(language)
  const privacyTrigger = button(copy['auth.welcome.privacy'])
  await click(privacyTrigger)
  const privacy = screen.getByRole('dialog', { name: privacyTitle })
  const reader = within(privacy).getByRole('region', { name: privacyTitle })
  expect(privacy.matches('dialog[open][data-auth-legal-draft="privacy"]')).toBe(true)
  expect(privacy.textContent).toContain(badge)
  expect(reader.tabIndex).toBe(0)
  expect(reader.querySelectorAll('section')).toHaveLength(10)
  expect(within(reader).getByRole('link').getAttribute('href')).toBe('https://physicsos.dongsiwei.com/')
  expect(document.activeElement).toBe(within(privacy).getByRole('button', { name: copy['auth.welcome.close'] }))
  await act(async () => { privacy.dispatchEvent(new Event('cancel', { cancelable: true })) })
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(document.activeElement).toBe(privacyTrigger)

  await click(button(copy['auth.welcome.terms']))
  expect(screen.getByRole('dialog', { name: termsTitle }).matches('dialog[open][data-auth-legal-draft="terms"]')).toBe(true)
  await click(button(copy['auth.welcome.close']))

  await click(button(copy['auth.login.toRegister']))
  const termsTrigger = button(copy['auth.terms.read'])
  await click(termsTrigger)
  const terms = screen.getByRole('dialog', { name: termsTitle })
  expect(terms.matches('dialog[open][data-auth-legal-draft="terms"]')).toBe(true)
  expect(terms.textContent).toContain(copy['auth.welcome.termsBody'])
  expect(terms.textContent).toContain(badge)
  expect(terms.querySelectorAll('[data-auth-legal-scroll] section').length).toBeGreaterThan(6)
  await click(within(terms).getByRole('button', { name: copy['auth.welcome.close'] }))
  expect(document.activeElement).toBe(termsTrigger)
  expect((screen.getByRole('checkbox', { name: copy['auth.terms'] }) as HTMLInputElement).checked).toBe(false)
  expect(register).not.toHaveBeenCalled()
})
