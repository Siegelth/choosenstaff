import { useState } from 'react'
import type { FormEvent } from 'react'
import { cloudConfigured } from './cloud'
import App from './App'
import './cloud-gate.css'

const displayIdStorageKey = 'chosen-staff-display-id'

function getSavedDisplayId(): string {
  try {
    return localStorage.getItem(displayIdStorageKey) ?? ''
  } catch {
    return ''
  }
}

export default function CloudGate() {
  const [displayId, setDisplayId] = useState(getSavedDisplayId)
  const [idInput, setIdInput] = useState('')
  const [error, setError] = useState('')

  const enter = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const enteredId = idInput.trim()
    if (!enteredId || enteredId.length > 32) {
      setError('ID 不能为空，最多 32 个字符。')
      return
    }
    try {
      localStorage.setItem(displayIdStorageKey, enteredId)
      setDisplayId(enteredId)
      setError('')
    } catch (cause) {
      setError(cause instanceof Error ? `无法在此浏览器保存 ID：${cause.message}` : '无法在此浏览器保存 ID。')
    }
  }

  if (!cloudConfigured) {
    return (
      <main className="auth-screen">
        <section className="auth-panel">
          <p className="eyebrow">CLOUD LINK · NOT CONFIGURED</p>
          <h1>尚未连接云端</h1>
          <p>设置 Supabase 项目环境变量后，才能启用多人实时协作。</p>
          <code>VITE_SUPABASE_URL<br />VITE_SUPABASE_ANON_KEY</code>
          <p className="auth-footnote">只使用 anon / publishable key。切勿将 service-role key 放入前端。</p>
        </section>
      </main>
    )
  }

  if (displayId) return <App displayId={displayId} />

  return (
    <main className="auth-screen">
      <section className="auth-panel">
        <div className="auth-mark">CS<span>—</span>01</div>
        <p className="eyebrow">DISPLAY LABEL · NO SIGN-IN</p>
        <h1>进入圆桌</h1>
        <p>输入一个 ID 作为显示名称，直接进入共享空间。</p>
        <form className="auth-form" onSubmit={enter}>
          <label htmlFor="display-id">你的 ID</label>
          <input
            autoComplete="nickname"
            autoFocus
            id="display-id"
            maxLength={32}
            onChange={(event) => setIdInput(event.target.value)}
            placeholder="输入显示用 ID"
            required
            value={idInput}
          />
          <button className="button button-primary" type="submit">进入共享空间</button>
        </form>
        {error && <p className="auth-error" role="alert">{error}</p>}
        <p className="auth-footnote">ID 仅保存在本机并显示在界面，不注册、不验证、不用于权限控制。相同 ID 可以重复使用。</p>
      </section>
    </main>
  )
}
