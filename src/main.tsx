import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { initStorage } from './storage'

// 先載入 IndexedDB 快取（遷移舊 localStorage 大資料）再渲染；逾時退回 localStorage 模式
await Promise.race([
  initStorage().catch(() => undefined),
  new Promise((resolve) => window.setTimeout(resolve, 3000)),
])

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)


// PWA 更新檢查：已安裝的 PWA 從背景回來不算重新導覽，
// Service Worker 不會自己檢查新版，導致要滑掉重開好幾次才吃到部署。
// 回到前景/取得焦點/每 5 分鐘主動檢查；新版接管後自動重新載入一次。
if ('serviceWorker' in navigator) {
  const hadController = Boolean(navigator.serviceWorker.controller)
  let reloading = false
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || reloading) return
    reloading = true
    window.location.reload()
  })
  const checkForUpdate = () => {
    navigator.serviceWorker
      .getRegistration()
      .then((reg) => reg?.update())
      .catch(() => undefined)
  }
  window.addEventListener('focus', checkForUpdate)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') checkForUpdate()
  })
  window.setInterval(checkForUpdate, 5 * 60 * 1000)
  checkForUpdate()
}
