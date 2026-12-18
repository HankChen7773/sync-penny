import type { AuthSession } from '../types'

export const GOOGLE_DRIVE_FILE_SCOPE = 'https://www.googleapis.com/auth/drive.file'

interface TokenResponse {
  access_token?: string
  expires_in?: number
  error?: string
  error_description?: string
}

interface TokenClientError {
  type?: string
  message?: string
}

interface TokenClient {
  requestAccessToken: (overrideConfig?: { prompt?: string }) => void
}

declare global {
  interface Window {
    google?: {
      accounts?: {
        oauth2?: {
          initTokenClient: (config: {
            client_id: string
            scope: string
            callback: (response: TokenResponse) => void
            error_callback?: (err: TokenClientError) => void
          }) => TokenClient
          revoke: (token: string, done?: () => void) => void
        }
      }
    }
  }
}

export type { AuthSession }

export function isGisLoaded(): boolean {
  return Boolean(window.google?.accounts?.oauth2)
}

export function requestGoogleAccessToken(
  clientId: string,
  options?: { silent?: boolean },
): Promise<AuthSession> {
  const silent = options?.silent ?? false

  return new Promise((resolve, reject) => {
    const trimmedId = clientId.trim()
    if (!trimmedId) {
      reject(new Error('請先填入 Google OAuth Client ID'))
      return
    }

    const oauth2 = window.google?.accounts?.oauth2
    if (!oauth2) {
      reject(new Error('Google 登入模組尚未載入，請確認網路連線後重新整理頁面'))
      return
    }

    let settled = false
    const timer = silent
      ? window.setTimeout(() => {
          if (settled) return
          settled = true
          reject(new Error('靜默續約逾時'))
        }, 6000)
      : undefined

    const finish = (fn: () => void) => {
      if (settled) return
      settled = true
      if (timer !== undefined) window.clearTimeout(timer)
      fn()
    }

    const client = oauth2.initTokenClient({
      client_id: trimmedId,
      scope: GOOGLE_DRIVE_FILE_SCOPE,
      callback: (response) => {
        if (response.error || !response.access_token) {
          finish(() =>
            reject(
              new Error(
                response.error_description || response.error || 'Google 授權未完成',
              ),
            ),
          )
          return
        }

        const expiresInSec = response.expires_in ?? 3600
        finish(() =>
          resolve({
            accessToken: response.access_token!,
            expiresAt: Date.now() + expiresInSec * 1000,
          }),
        )
      },
      error_callback: (err) => {
        finish(() => reject(new Error(err.message || err.type || 'Google 授權視窗未完成')))
      },
    })

    client.requestAccessToken({ prompt: '' })
  })
}

export function revokeGoogleAccessToken(accessToken: string): void {
  const oauth2 = window.google?.accounts?.oauth2
  if (oauth2 && accessToken) {
    oauth2.revoke(accessToken)
  }
}
