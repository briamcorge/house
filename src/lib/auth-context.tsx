import { createContext, useContext, useState, useEffect, ReactNode } from 'react'
import { getSupabase, isSupabaseConfigured } from './supabase'

type AuthEvent = 'INITIAL_SESSION' | 'SIGNED_IN' | 'SIGNED_OUT' | 'PASSWORD_RECOVERY' | 'TOKEN_REFRESHED' | 'USER_UPDATED'

interface AuthContextValue {
  user: any | null
  ready: boolean
  /** 最近一次 auth 事件，App.tsx 中用来触发数据加载等副作用 */
  lastEvent: AuthEvent | null
  /** 本次启动（冷启动/重载）时是否已有登录会话；登出后重置为 false，用于区分「恢复会话」和「真正登录」 */
  hadSessionAtStart: boolean
}

const AuthContext = createContext<AuthContextValue>({ user: null, ready: false, lastEvent: null, hadSessionAtStart: false })

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<any | null>(null)
  const [ready, setReady] = useState(false)
  const [lastEvent, setLastEvent] = useState<AuthEvent | null>(null)
  const [hadSessionAtStart, setHadSessionAtStart] = useState(false)

  useEffect(() => {
    if (!isSupabaseConfigured()) {
      setReady(true)
      return
    }

    const sb = getSupabase()
    if (!sb) { setReady(true); return }

    const { data: { subscription } } = sb.auth.onAuthStateChange((event, session) => {
      const ev = event as AuthEvent
      setUser(session?.user || null)
      setLastEvent(ev)

      if (ev === 'INITIAL_SESSION') {
        setHadSessionAtStart(!!session?.user)
        setReady(true)
      }
      if (ev === 'SIGNED_OUT') {
        setHadSessionAtStart(false)
      }
    })

    return () => { subscription.unsubscribe() }
  }, [])

  return (
    <AuthContext.Provider value={{ user, ready, lastEvent, hadSessionAtStart }}>
      {children}
    </AuthContext.Provider>
  )
}

export function useAuth() {
  return useContext(AuthContext)
}
