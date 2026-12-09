// 启动/恢复相关的纯判断（2026-12-09）
// 背景两条：
//   1) auth-js 在切回前台时会重发 SIGNED_IN（supabase/auth-js#579，官方明确不建议当作「刚登录」），
//      原代码在该事件里跳首页 →「去别的 App 待一会儿回来就回首页」。
//   2) Android 回收后台进程后 WebView 重载，hash 丢失，HashRouter 从 / 开始。
// 这里只放纯判断方便单测，平台判断与读写留在调用方。

export const LAST_ROUTE_KEY = 'property-manager-last-route'

/** 回前台恢复会话（不是登录）：authReady 已为 true 说明不是冷启动，hadUser 说明之前已有用户 */
export function isSessionResume(event: string | null, authReady: boolean, hadUser: boolean): boolean {
  return event === 'SIGNED_IN' && authReady && hadUser
}

/** 冷启动要恢复的页面：没存过、或当前已有 hash（网页深链）都不恢复 */
export function routeToRestore(saved: string | null, currentHash: string): string | null {
  return saved && !currentHash ? saved : null
}
