import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { Capacitor } from '@capacitor/core'
import { LAST_ROUTE_KEY, routeToRestore } from './lib/app-lifecycle'
import { AuthProvider } from './lib/auth-context'
import { CloudSyncProvider } from './lib/cloud-sync-context'
import ErrorBoundary from './components/ErrorBoundary'
import { installGlobalErrorHandlers } from './lib/bug-report/collector'
import { installBugActionObserver } from './lib/bug-report/actions'
import { installModalScrollLock } from './lib/scroll-lock'
import App from './App'
import './index.css'

// 在 React 渲染前安装：登录页、Provider、App 主体之外的原生错误也能进诊断队列。
installGlobalErrorHandlers()
installBugActionObserver()
installModalScrollLock()

// APK 冷启动恢复上次页面：Android 回收后台进程后 WebView 重载会丢掉 hash。
// 必须赶在 HashRouter 首次渲染前写回（网页版刷新本来就保留页面，不做）。
if (Capacitor.isNativePlatform()) {
  const route = routeToRestore(localStorage.getItem(LAST_ROUTE_KEY), window.location.hash)
  // 用 location.hash 而非 replaceState：多一条根历史，返回键才有"上一页"可回
  // （replaceState 后 canGoBack 为 false，深层页按返回键会没反应）
  if (route) window.location.hash = route
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <AuthProvider>
        <CloudSyncProvider>
          <App />
        </CloudSyncProvider>
      </AuthProvider>
    </ErrorBoundary>
  </StrictMode>,
)
