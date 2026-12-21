import { useCallback, useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import type { Session } from '@supabase/supabase-js'
import { cloudConfigured } from './supabaseClient'
import {
  fetchMyProfile,
  getCurrentSession,
  signInWithUsername,
  signOutAccount,
  signUpWithUsername,
  subscribeAuthState,
  translateAuthError,
} from './auth'
import type { AuthProfile } from './auth'
import App from './App'
import './cloud-gate.css'

type AuthMode = 'login' | 'register'

const legacyDisplayIdStorageKey = 'chosen-staff-display-id'

export default function CloudGate() {
  const [session, setSession] = useState<Session | null>(null)
  const [sessionReady, setSessionReady] = useState(!cloudConfigured)
  const [profile, setProfile] = useState<AuthProfile | null>(null)
  const [profileErrorState, setProfileErrorState] = useState<{ userId: string; message: string } | null>(null)
  const [profileAttempt, setProfileAttempt] = useState(0)

  const [mode, setMode] = useState<AuthMode>('login')
  const [username, setUsername] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [authError, setAuthError] = useState('')

  useEffect(() => {
    try {
      localStorage.removeItem(legacyDisplayIdStorageKey)
    } catch {
      return
    }
  }, [])

  useEffect(() => {
    if (!cloudConfigured) return
    let active = true
    void getCurrentSession()
      .then((initialSession) => {
        if (!active) return
        setSession(initialSession)
        setSessionReady(true)
      })
      .catch((cause: unknown) => {
        if (!active) return
        setAuthError(translateAuthError(cause))
        setSessionReady(true)
      })

    const unsubscribe = subscribeAuthState((nextSession) => {
      setSession(nextSession)
      if (!nextSession) {
        setProfile(null)
        setProfileErrorState(null)
      }
      setSessionReady(true)
    })

    return () => {
      active = false
      unsubscribe()
    }
  }, [])

  const sessionUserId = session?.user.id ?? null

  useEffect(() => {
    if (!cloudConfigured || !sessionUserId) return
    let cancelled = false
    void fetchMyProfile(sessionUserId)
      .then((loaded) => {
        if (cancelled) return
        setProfile(loaded)
        setProfileErrorState(null)
      })
      .catch((cause: unknown) => {
        if (cancelled) return
        setProfileErrorState({ userId: sessionUserId, message: translateAuthError(cause) })
      })
    return () => {
      cancelled = true
    }
  }, [sessionUserId, profileAttempt])

  const handleSignOut = useCallback(async () => {
    try {
      await signOutAccount()
      setProfile(null)
      setProfileErrorState(null)
      setAuthError('')
      setPassword('')
      setConfirmPassword('')
    } catch (cause: unknown) {
      setAuthError(translateAuthError(cause))
    }
  }, [])

  const switchMode = (nextMode: AuthMode) => {
    setMode(nextMode)
    setAuthError('')
  }

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (submitting) return
    setAuthError('')
    if (mode === 'register' && password !== confirmPassword) {
      setAuthError('两次输入的密码不一致。')
      return
    }
    setSubmitting(true)
    try {
      const signedProfile = mode === 'login'
        ? await signInWithUsername(username, password)
        : await signUpWithUsername(username, password, displayName)
      setProfile(signedProfile)
      setProfileErrorState(null)
      setPassword('')
      setConfirmPassword('')
    } catch (cause: unknown) {
      setAuthError(translateAuthError(cause))
    } finally {
      setSubmitting(false)
    }
  }

  if (!cloudConfigured) {
    return (
      <main className="auth-screen">
        <section className="auth-panel">
          <p className="eyebrow">CLOUD LINK · NOT CONFIGURED</p>
          <h1>尚未连接云端</h1>
          <p>设置 Supabase 项目环境变量后，才能启用账户认证与多人实时协作。</p>
          <code>VITE_SUPABASE_URL<br />VITE_SUPABASE_ANON_KEY</code>
          <p className="auth-footnote">只使用 anon / publishable key。切勿将 service-role key 放入前端。</p>
        </section>
      </main>
    )
  }

  const activeProfile = profile && profile.userId === sessionUserId ? profile : null
  const activeProfileError = profileErrorState && profileErrorState.userId === sessionUserId
    ? profileErrorState.message
    : ''

  if (!sessionReady || (sessionUserId && !activeProfile && !activeProfileError)) {
    return <main className="loading-screen"><span className="staff-mark">✦</span>正在校验身份…</main>
  }

  if (sessionUserId && activeProfileError && !activeProfile) {
    return (
      <main className="auth-screen">
        <section className="auth-panel">
          <div className="auth-mark">CS<span>—</span>01</div>
          <p className="eyebrow">PROFILE · SYNC ERROR</p>
          <h1>无法载入账号档案</h1>
          <p className="auth-error" role="alert">{activeProfileError}</p>
          <div className="auth-actions">
            <button
              className="button button-primary"
              onClick={() => {
                setProfileErrorState(null)
                setProfileAttempt((n) => n + 1)
              }}
              type="button"
            >
              重试载入
            </button>
            <button className="button button-outline" onClick={() => void handleSignOut()} type="button">退出登录</button>
          </div>
          <p className="auth-footnote">若为新部署项目，请确认已在 Supabase SQL Editor 执行最新的 schema.sql。</p>
        </section>
      </main>
    )
  }

  if (sessionUserId && activeProfile) {
    return (
      <App
        key={activeProfile.userId}
        user={activeProfile}
        onProfileUpdated={setProfile}
        onSignOut={handleSignOut}
      />
    )
  }

  return (
    <main className="auth-screen">
      <section className="auth-panel">
        <div className="auth-mark">CS<span>—</span>01</div>
        <p className="eyebrow">SUPABASE AUTH · NO 2FA</p>
        <h1>{mode === 'login' ? '登录冒险团' : '注册新账号'}</h1>
        <p>{mode === 'login' ? '使用用户名和密码进入共享协作空间。' : '创建账号后默认身份为普通成员，管理员可在设置中授权。'}</p>
        <div className="auth-tabs" role="tablist" aria-label="登录或注册">
          <button
            aria-selected={mode === 'login'}
            className={`auth-tab ${mode === 'login' ? 'active' : ''}`}
            onClick={() => switchMode('login')}
            role="tab"
            type="button"
          >
            登录
          </button>
          <button
            aria-selected={mode === 'register'}
            className={`auth-tab ${mode === 'register' ? 'active' : ''}`}
            onClick={() => switchMode('register')}
            role="tab"
            type="button"
          >
            注册账号
          </button>
        </div>
        <form className="auth-form" onSubmit={(event) => void handleSubmit(event)}>
          <label htmlFor="auth-username">用户名</label>
          <input
            autoCapitalize="none"
            autoComplete="username"
            autoFocus
            id="auth-username"
            maxLength={24}
            onChange={(event) => setUsername(event.target.value)}
            placeholder="例如：alex_01（3-24 位小写字母/数字）"
            required
            value={username}
          />
          {mode === 'register' && (
            <>
              <label htmlFor="auth-display-name">显示昵称（必填）</label>
              <input
                autoComplete="nickname"
                id="auth-display-name"
                maxLength={32}
                onChange={(event) => setDisplayName(event.target.value)}
                placeholder="请输入昵称（1-32 个字符）"
                required
                value={displayName}
              />
            </>
          )}
          <label htmlFor="auth-password">密码</label>
          <input
            autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
            id="auth-password"
            maxLength={128}
            minLength={mode === 'register' ? 8 : 1}
            onChange={(event) => setPassword(event.target.value)}
            placeholder={mode === 'register' ? '至少 8 位字符' : '请输入密码'}
            required
            type="password"
            value={password}
          />
          {mode === 'register' && (
            <>
              <label htmlFor="auth-confirm-password">确认密码</label>
              <input
                autoComplete="new-password"
                id="auth-confirm-password"
                maxLength={128}
                minLength={8}
                onChange={(event) => setConfirmPassword(event.target.value)}
                placeholder="再次输入密码"
                required
                type="password"
                value={confirmPassword}
              />
              <span className="auth-field-hint">当前版本不启用 2FA，请勿使用与其他重要平台相同的密码。</span>
            </>
          )}
          <button className="button button-primary" disabled={submitting} type="submit">
            {submitting ? '正在提交…' : mode === 'login' ? '登录并进入' : '注册并进入'}
          </button>
        </form>
        {authError && <p className="auth-error" role="alert">{authError}</p>}
        <p className="auth-footnote">身份凭证由项目连接的远程 Supabase Auth 托管验证。会话仅保存在当前浏览器并自动刷新。</p>
      </section>
    </main>
  )
}
