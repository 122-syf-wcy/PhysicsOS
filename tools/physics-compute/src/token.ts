import { createHash, timingSafeEqual } from 'node:crypto'
import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { isAbsolute } from 'node:path'

const MAX_TOKEN_BYTES = 4096
const tokenDigest = (token: string): Buffer => createHash('sha256').update(token, 'utf8').digest()

export async function readTokenDigest(filename: string | undefined): Promise<Buffer> {
  try {
    if (filename === undefined || !isAbsolute(filename)) throw new Error()
    const file = await open(filename, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const info = await file.stat()
      if (!info.isFile() || (info.mode & 0o077) !== 0 || info.size < 24 || info.size > MAX_TOKEN_BYTES) {
        throw new Error()
      }
      const bytes = Buffer.alloc(MAX_TOKEN_BYTES + 1)
      let length = 0
      while (length < bytes.length) {
        const { bytesRead } = await file.read(bytes, length, bytes.length - length, length)
        if (bytesRead === 0) break
        length += bytesRead
      }
      if (length !== info.size) throw new Error()
      const token = bytes.toString('utf8', 0, length).replace(/\r?\n$/, '')
      if (token.length < 24 || /[^\x21-\x7e]/.test(token)) throw new Error()
      return tokenDigest(token)
    } finally {
      await file.close()
    }
  } catch {
    throw new Error('PHYSICSOS_PHYSICS_TOKEN_FILE must name an absolute private regular file with a 24–4096 byte bearer token')
  }
}

export function authorizationMatches(headers: string[] | undefined, expected: Buffer): boolean {
  const header = headers?.[0]
  if (headers?.length !== 1 || header === undefined || !/^Bearer /i.test(header)) return false
  return timingSafeEqual(tokenDigest(header.slice(7)), expected)
}
