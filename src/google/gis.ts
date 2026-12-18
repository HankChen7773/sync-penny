export const GOOGLE_DRIVE_FILE_SCOPE = 'https://www.googleapis.com/auth/drive.file'

interface TokenResponse {
  access_token?: string
  expires_in?: number
  error?: string
  error_description?: string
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
          }) => TokenClient
          revoke: (token: string, done?: () => void) => void
        }
      }
    }
  }
}

export interface AuthSession {
  accessToken: string
  expiresAt: number
}

export function requestGoogleAccessToken(clientId: string): Promise<AuthSession> {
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

    const client = oauth2.initTokenClient({
      client_id: trimmedId,
      scope: GOOGLE_DRIVE_FILE_SCOPE,
      callback: (response) => {
        if (response.error || !response.access_token) {
          reject(
            new Error(
              response.error_description || response.error || 'Google 授權未完成',
            ),
          )
          return
        }

        const expiresInSec = response.expires_in ?? 3600
        resolve({
          accessToken: response.access_token,
          expiresAt: Date.now() + expiresInSec * 1000,
        })
      },
    })

    client.requestAccessToken({ prompt: 'consent' })
  })
}

export function revokeGoogleAccessToken(accessToken: string): void {
  const oauth2 = window.google?.accounts?.oauth2
  if (oauth2 && accessToken) {
    oauth2.revoke(accessToken)
  }
}
