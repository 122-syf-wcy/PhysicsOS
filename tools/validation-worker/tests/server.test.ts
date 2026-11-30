import { afterEach, describe, expect, it, vi } from 'vitest'
import { chromium } from '@playwright/test'
import { constants, type BigIntStats } from 'node:fs'
import fsPromises from 'node:fs/promises'
import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readValidationToken, startValidationWorker } from '../src/server.ts'

const token = 'v'.repeat(32)

describe('validation worker authentication sources', () => {
  const roots: string[] = []
  const secret = async (contents: string | Buffer = token): Promise<{ root: string; filename: string }> => {
    // macOS tmpdir() may contain /var -> /private/var; configure a real path.
    const root = await fs.mkdtemp(join(await fs.realpath(tmpdir()), 'validation-token-'))
    roots.push(root)
    const filename = join(root, 'token')
    await fs.writeFile(filename, contents, { mode: 0o400 })
    return { root, filename }
  }
  const fromFile = (filename: string): Promise<string> => readValidationToken({ PHYSICSOS_VALIDATION_TOKEN_FILE: filename })

  afterEach(async () => {
    vi.restoreAllMocks()
    await Promise.all(roots.splice(0).map(root => fs.rm(root, { recursive: true, force: true })))
  })

  it('preserves the existing environment token without trimming or reading files', async () => {
    const open = vi.spyOn(fsPromises, 'open')
    for (const value of [token, 'x'.repeat(24), ` ${token} `]) {
      expect(await readValidationToken({ PHYSICSOS_VALIDATION_TOKEN: value })).toBe(value)
    }
    expect(open).not.toHaveBeenCalled()
  })

  it.each([{}, { PHYSICSOS_VALIDATION_TOKEN: '' }, { PHYSICSOS_VALIDATION_TOKEN: 'short' }])('rejects missing or invalid environment tokens: %j', async env => {
    await expect(readValidationToken(env)).rejects.toThrow(/required|at least 24/)
  })

  it.each([token, `${token}\n`, `${token}\r\n`])('reads a private worker-owned token file with optional terminal newline (%j)', async contents => {
    const { filename } = await secret(contents)
    expect(await fromFile(filename)).toBe(token)
    expect((await fs.stat(filename)).mode & 0o7777).toBe(0o400)
  })

  it('rejects a missing token file and never falls back to an open worker', async () => {
    const { root } = await secret()
    await expect(fromFile(join(root, 'missing'))).rejects.toThrow('PHYSICSOS_VALIDATION_TOKEN_FILE')
  })

  it.each(['', 'relative/token', '/run/secrets/../token', '/run//secrets/token', '/run/secrets/token/', '/run/secrets/\0token'])('rejects an invalid secret path (%j)', async filename => {
    await expect(fromFile(filename)).rejects.toThrow('PHYSICSOS_VALIDATION_TOKEN_FILE')
  })

  it.each([0o000, 0o200, 0o440, 0o444, 0o600, 0o640, 0o644, 0o4400])('requires exact mode 0400, rejecting %i', async mode => {
    const { filename } = await secret()
    await fs.chmod(filename, mode)
    await expect(fromFile(filename)).rejects.toThrow('PHYSICSOS_VALIDATION_TOKEN_FILE')
  })

  it.each(['geteuid', 'getegid'] as const)('requires the effective worker identity (%s)', async key => {
    const { filename } = await secret()
    const getter = process[key]
    if (getter === undefined) {
      await expect(fromFile(filename)).rejects.toThrow('PHYSICSOS_VALIDATION_TOKEN_FILE')
      return
    }
    vi.spyOn(process, key).mockReturnValue(getter.call(process) + 1)
    await expect(fromFile(filename)).rejects.toThrow('PHYSICSOS_VALIDATION_TOKEN_FILE')
  })

  it('rejects a directory as the token file', async () => {
    const { root } = await secret()
    await expect(fromFile(root)).rejects.toThrow('PHYSICSOS_VALIDATION_TOKEN_FILE')
  })

  it('rejects a final-component symlink', async () => {
    const { root, filename } = await secret()
    const linked = join(root, 'linked-token')
    await fs.symlink(filename, linked)
    await expect(fromFile(linked)).rejects.toThrow('PHYSICSOS_VALIDATION_TOKEN_FILE')
  })

  it('rejects an intermediate symlink, including one hidden by dot-dot', async () => {
    const { root, filename } = await secret()
    const linked = join(root, 'linked-directory')
    await fs.symlink(root, linked)
    await expect(fromFile(`${linked}/token`)).rejects.toThrow('PHYSICSOS_VALIDATION_TOKEN_FILE')
    await expect(fromFile(`${linked}/../${root.split('/').at(-1)}/token`)).rejects.toThrow('PHYSICSOS_VALIDATION_TOKEN_FILE')
    expect(await fromFile(filename)).toBe(token)
  })

  it('rejects a multiply-linked token inode through either name', async () => {
    const { root, filename } = await secret()
    const linked = join(root, 'hard-linked-token')
    await fs.link(filename, linked)
    await expect(fromFile(filename)).rejects.toThrow('PHYSICSOS_VALIDATION_TOKEN_FILE')
    await expect(fromFile(linked)).rejects.toThrow('PHYSICSOS_VALIDATION_TOKEN_FILE')
  })

  it.each(['', 'short', ' '.repeat(32), `${token}\nextra`, `${token}\0`, 'x'.repeat(4097), Buffer.from([0xff, ...Buffer.from(token)])])('rejects invalid or oversized secret contents (%#)', async contents => {
    const { filename } = await secret(contents)
    await expect(fromFile(filename)).rejects.toThrow('PHYSICSOS_VALIDATION_TOKEN_FILE')
  })

  it('accepts the bounded maximum file size', async () => {
    const value = 'x'.repeat(4096)
    const { filename } = await secret(value)
    expect(await fromFile(filename)).toBe(value)
  })

  it.each([
    { PHYSICSOS_VALIDATION_TOKEN: token, PHYSICSOS_VALIDATION_TOKEN_FILE: '/missing' },
    { PHYSICSOS_VALIDATION_TOKEN: '', PHYSICSOS_VALIDATION_TOKEN_FILE: '/missing' },
    { PHYSICSOS_VALIDATION_TOKEN: token, PHYSICSOS_VALIDATION_TOKEN_FILE: '' },
    { PHYSICSOS_VALIDATION_TOKEN: '', PHYSICSOS_VALIDATION_TOKEN_FILE: '' },
  ])('rejects both sources even if either value is empty (%#)', async env => {
    const open = vi.spyOn(fsPromises, 'open')
    await expect(readValidationToken(env)).rejects.toThrow('only one')
    expect(open).not.toHaveBeenCalled()
  })

  it('opens read-only nonblocking descriptors, bounds the read, and closes every descriptor', async () => {
    const { filename } = await secret()
    const originalOpen = fsPromises.open
    const opened: { handle: fs.FileHandle; close: ReturnType<typeof vi.spyOn>; read: ReturnType<typeof vi.spyOn> }[] = []
    const open = vi.spyOn(fsPromises, 'open').mockImplementation(async (path, flags, mode) => {
      const handle = await originalOpen(path, flags, mode)
      opened.push({ handle, close: vi.spyOn(handle, 'close'), read: vi.spyOn(handle, 'read') })
      return handle
    })
    expect(await fromFile(filename)).toBe(token)
    for (const [, flags] of open.mock.calls) {
      expect(typeof flags).toBe('number')
      expect(Number(flags) & (constants.O_WRONLY | constants.O_RDWR | constants.O_CREAT | constants.O_TRUNC)).toBe(0)
      expect(Number(flags) & constants.O_NOFOLLOW).toBe(constants.O_NOFOLLOW)
      expect(Number(flags) & constants.O_NONBLOCK).toBe(constants.O_NONBLOCK)
    }
    expect(opened.filter(item => item.read.mock.calls.length > 0)).toHaveLength(1)
    const file = opened.at(-1)!
    for (const call of file.read.mock.calls) {
      expect((call[0] as Buffer).length).toBe(Buffer.byteLength(token) + 1)
    }
    expect(opened.every(item => item.close.mock.calls.length === 1 && item.handle.fd === -1)).toBe(true)
  })

  it('rejects metadata changes on the descriptor and closes handles on failure', async () => {
    const { filename } = await secret()
    const originalOpen = fsPromises.open
    const closed: ReturnType<typeof vi.spyOn>[] = []
    vi.spyOn(fsPromises, 'open').mockImplementation(async (path, flags, mode) => {
      const handle = await originalOpen(path, flags, mode)
      closed.push(vi.spyOn(handle, 'close'))
      const info = await handle.stat({ bigint: true })
      if (info.isFile()) {
        vi.spyOn(handle, 'stat').mockResolvedValueOnce(info)
          .mockResolvedValueOnce({ ...info, ctimeNs: info.ctimeNs + 1n } as BigIntStats)
      }
      return handle
    })
    await expect(fromFile(filename)).rejects.toThrow('PHYSICSOS_VALIDATION_TOKEN_FILE')
    expect(closed.every(close => close.mock.calls.length === 1)).toBe(true)
  })

  it('does not expose token contents or the configured path in failures', async () => {
    const { root } = await secret()
    const filename = join(root, token)
    const error = await fromFile(filename).catch((cause: unknown) => cause)
    expect(error).toBeInstanceOf(Error)
    expect(String(error)).not.toContain(token)
    expect(String(error)).not.toContain(root)
    expect((error as Error).cause).toBeUndefined()
  })
})

describe('validation worker boundary', () => {
  it('explicitly enables the Chromium sandbox before starting any worker listener', async () => {
    const refusal = new Error('sandbox launch probe')
    const launch = vi.spyOn(chromium, 'launch').mockRejectedValueOnce(refusal)
    try {
      await expect(startValidationWorker({ token, screenshots: false })).rejects.toBe(refusal)
      expect(launch).toHaveBeenCalledWith(expect.objectContaining({ chromiumSandbox: true }))
    } finally {
      launch.mockRestore()
    }
  })

  it('refuses to start without a long enough token', async () => {
    await expect(startValidationWorker({ token: 'short' })).rejects.toThrow('at least 24')
  }, 60_000)

  it('rejects unauthenticated requests and unknown routes before touching the browser', async () => {
    const worker = await startValidationWorker({ token, screenshots: false })
    try {
      const unauthorized = await fetch(`http://127.0.0.1:${worker.port}/validate`, { method: 'POST', body: '{}' })
      expect(unauthorized.status).toBe(401)
      const health = await fetch(`http://127.0.0.1:${worker.port}/healthz`, { headers: { authorization: `Bearer ${token}` } })
      expect(health.status).toBe(200)
      expect(await health.json()).toEqual({ ok: true })
      const notFound = await fetch(`http://127.0.0.1:${worker.port}/other`, { headers: { authorization: `Bearer ${token}` } })
      expect(notFound.status).toBe(404)
      const malformed = await fetch(`http://127.0.0.1:${worker.port}/validate`, {
        method: 'POST', headers: { authorization: `Bearer ${token}` }, body: JSON.stringify({ hostUrl: 'x' }),
      })
      expect(malformed.status).toBe(400)
    } finally {
      await worker.close()
    }
  }, 120_000)
})
