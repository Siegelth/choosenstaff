import { useCallback, useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import {
  adminSetUserPassword,
  listAllProfiles,
  translateAuthError,
} from './auth'
import type { AuthProfile } from './auth'

export default function AdminPasswordsPanel() {
  const [profiles, setProfiles] = useState<AuthProfile[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [actionError, setActionError] = useState('')
  const [notice, setNotice] = useState('')
  const [editingUserId, setEditingUserId] = useState<string | null>(null)
  const [newPassword, setNewPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [busyUserId, setBusyUserId] = useState<string | null>(null)

  const loadProfiles = useCallback(async () => {
    setLoading(true)
    try {
      setProfiles(await listAllProfiles())
      setLoadError('')
    } catch (cause: unknown) {
      setLoadError(translateAuthError(cause))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    let active = true
    void listAllProfiles()
      .then((rows) => {
        if (!active) return
        setProfiles(rows)
        setLoadError('')
      })
      .catch((cause: unknown) => {
        if (active) setLoadError(translateAuthError(cause))
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [])

  const closeForm = () => {
    setEditingUserId(null)
    setNewPassword('')
    setConfirmPassword('')
    setActionError('')
  }

  const refresh = () => {
    closeForm()
    setNotice('')
    void loadProfiles()
  }

  const openForm = (profile: AuthProfile) => {
    setNotice('')
    setLoadError('')
    setActionError('')
    setEditingUserId(profile.userId)
    setNewPassword('')
    setConfirmPassword('')
  }

  const submitPassword = async (event: FormEvent<HTMLFormElement>, profile: AuthProfile) => {
    event.preventDefault()
    setActionError('')
    setNotice('')
    if (newPassword.length < 8) {
      setActionError('新密码至少需要 8 位字符。')
      return
    }
    if (newPassword !== confirmPassword) {
      setActionError('两次输入的新密码不一致。')
      return
    }
    setBusyUserId(profile.userId)
    try {
      await adminSetUserPassword(profile.userId, newPassword)
      setEditingUserId(null)
      setNewPassword('')
      setConfirmPassword('')
      setNotice(`已更新「${profile.displayName}」(@${profile.username}) 的登录密码，请通知对方使用新密码登录。`)
    } catch (cause: unknown) {
      setActionError(translateAuthError(cause))
    } finally {
      setBusyUserId(null)
    }
  }

  return (
    <section className="panel settings-panel admin-password-panel">
      <div className="table-heading">
        <div>
          <p className="eyebrow">ACCOUNT SECURITY · ADMIN ONLY</p>
          <h3>成员密码管理</h3>
        </div>
        <button className="button button-outline" disabled={loading} onClick={refresh} type="button">
          刷新
        </button>
      </div>
      <p className="settings-description">
        仅隐藏管理员可见。可为普通成员设置新的登录密码；新密码不会显示在列表中，修改自己的密码请使用上方「修改密码」。
      </p>
      {loadError && (
        <div className="feedback error" role="alert">
          {loadError}
          <button aria-label="关闭错误提示" onClick={() => setLoadError('')} type="button">×</button>
        </div>
      )}
      {notice && (
        <div className="feedback success" role="status">
          {notice}
          <button aria-label="关闭提示" onClick={() => setNotice('')} type="button">×</button>
        </div>
      )}
      {loading ? (
        <p className="admin-password-empty">正在载入成员账号…</p>
      ) : profiles.length === 0 ? (
        <p className="admin-password-empty">暂无可修改密码的普通成员账号。</p>
      ) : (
        <div className="admin-password-list">
          {profiles.map((item) => {
            const editing = editingUserId === item.userId
            const busy = busyUserId === item.userId
            return (
              <div className="admin-password-item" key={item.userId}>
                <div className="admin-password-row">
                  <div className="admin-password-info">
                    <strong>@{item.username}</strong>
                    <span>{item.displayName}</span>
                  </div>
                  <div className="admin-password-actions">
                    <span className="role-badge">MEMBER</span>
                    <button
                      className="button button-outline"
                      disabled={busy || (busyUserId !== null && !busy)}
                      onClick={() => (editing ? closeForm() : openForm(item))}
                      type="button"
                    >
                      {editing ? '取消' : '修改密码'}
                    </button>
                  </div>
                </div>
                {editing && (
                  <form className="admin-password-form" onSubmit={(event) => void submitPassword(event, item)}>
                    {actionError && <p className="admin-password-error" role="alert">{actionError}</p>}
                    <div className="admin-password-fields">
                      <div>
                        <label htmlFor={`admin-new-password-${item.userId}`}>新密码</label>
                        <input
                          autoComplete="new-password"
                          disabled={busy}
                          id={`admin-new-password-${item.userId}`}
                          maxLength={128}
                          onChange={(event) => setNewPassword(event.target.value)}
                          placeholder="至少 8 位字符"
                          required
                          type="password"
                          value={newPassword}
                        />
                      </div>
                      <div>
                        <label htmlFor={`admin-confirm-password-${item.userId}`}>确认新密码</label>
                        <input
                          autoComplete="new-password"
                          disabled={busy}
                          id={`admin-confirm-password-${item.userId}`}
                          maxLength={128}
                          onChange={(event) => setConfirmPassword(event.target.value)}
                          placeholder="再次输入新密码"
                          required
                          type="password"
                          value={confirmPassword}
                        />
                      </div>
                    </div>
                    <div className="admin-password-form-actions">
                      <button className="button button-primary" disabled={busy} type="submit">
                        {busy ? '正在更新…' : '确认修改'}
                      </button>
                      <button className="button button-outline" disabled={busy} onClick={closeForm} type="button">
                        取消
                      </button>
                    </div>
                  </form>
                )}
              </div>
            )
          })}
        </div>
      )}
    </section>
  )
}
