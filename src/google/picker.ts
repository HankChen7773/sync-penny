/**
 * Google Picker：讓家人挑選已被分享（編輯權限）的家庭共享試算表。
 * 在 drive.file 最小權限下，使用者透過 Picker 選取檔案即授予 App 該檔案存取權；
 * 未被分享、或只有檢視權限的檔案，後續以 Drive capabilities.canEdit 檢查擋下。
 * 需要 Google Cloud 的 API key（啟用 Google Picker API、限制 HTTP referrer）。
 */

interface PickerDoc {
  id: string
  name: string
  mimeType: string
}

interface PickerResponse {
  action: string
  docs?: PickerDoc[]
}

interface PickerWindow {
  gapi?: { load: (name: string, callback: () => void) => void }
  google?: {
    picker?: {
      ViewId: { SPREADSHEETS: string }
      Action: { PICKED: string; CANCEL: string }
      DocsView: new (viewId: string) => {
        setMimeTypes: (mimeTypes: string) => unknown
        setIncludeFolders: (include: boolean) => unknown
        setOwnedByMe: (ownedByMe: boolean) => unknown
      }
      PickerBuilder: new () => PickerBuilderLike
    }
  }
}

const pickerWindow = window as unknown as PickerWindow

interface PickerBuilderLike {
  addView: (view: unknown) => PickerBuilderLike
  setOAuthToken: (token: string) => PickerBuilderLike
  setDeveloperKey: (key: string) => PickerBuilderLike
  setAppId: (appId: string) => PickerBuilderLike
  setTitle: (title: string) => PickerBuilderLike
  setCallback: (cb: (data: PickerResponse) => void) => PickerBuilderLike
  build: () => { setVisible: (visible: boolean) => void }
}

let pickerLoadPromise: Promise<void> | null = null

function loadPickerApi(): Promise<void> {
  if (pickerWindow.google?.picker) return Promise.resolve()
  if (pickerLoadPromise) return pickerLoadPromise
  pickerLoadPromise = new Promise<void>((resolve, reject) => {
    const script = document.createElement('script')
    script.src = 'https://apis.google.com/js/api.js'
    script.async = true
    script.onload = () => {
      if (!pickerWindow.gapi) {
        reject(new Error('Google Picker 載入失敗'))
        return
      }
      pickerWindow.gapi.load('picker', () => resolve())
    }
    script.onerror = () => reject(new Error('Google Picker 載入失敗，請確認網路連線'))
    document.head.appendChild(script)
  })
  return pickerLoadPromise
}

/** 從 OAuth Client ID 取出專案編號作為 Picker App ID */
export function appIdFromClientId(clientId: string): string {
  return clientId.split('-')[0] || ''
}

export async function pickFamilySpreadsheet(options: {
  accessToken: string
  apiKey: string
  appId: string
}): Promise<{ spreadsheetId: string; spreadsheetTitle: string } | null> {
  await loadPickerApi()
  const picker = pickerWindow.google?.picker
  if (!picker) throw new Error('Google Picker 尚未載入，請稍後再試')
  return new Promise((resolve) => {
    const view = new picker.DocsView(picker.ViewId.SPREADSHEETS)
    view.setMimeTypes('application/vnd.google-apps.spreadsheet')
    // 家庭共享表是別人建立、分享給我的，必須包含「與我共用」，否則 Picker 只列自己擁有的檔案
    view.setOwnedByMe(false)
    const instance = new picker.PickerBuilder()
      .addView(view)
      .setOAuthToken(options.accessToken)
      .setDeveloperKey(options.apiKey)
      .setAppId(options.appId)
      .setTitle('選擇家庭共享試算表')
      .setCallback((data) => {
        if (data.action === picker.Action.PICKED && data.docs?.[0]) {
          resolve({
            spreadsheetId: data.docs[0].id,
            spreadsheetTitle: data.docs[0].name,
          })
        } else if (data.action === picker.Action.CANCEL) {
          resolve(null)
        }
      })
      .build()
    instance.setVisible(true)
  })
}
