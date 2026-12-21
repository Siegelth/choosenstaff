import { useCallback, useEffect, useState } from 'react'
import { listAllProfiles, translateAuthError, updateUserRole } from './auth'
import type { AuthProfile, UserRole } from './auth'

export default function AdminUsersPanel({
  currentUser,
  onSelfRoleChanged,
}: {
  currentUser: AuthProfile
  onSelfRoleChanged: (profile: AuthProfile) => void
}) {
  const [profiles, setProfiles] = useState<AuthProfile[]>([])
  const [loading, setLoading] = useState(true)
  const [busyUserId, setBusyUserId] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const loadProfiles = useCallback(async () => {
    try {
      setProfiles(await listAllProfiles())
      setError('')
    } catch (cause: unknown) {
      setError(translateAuthError(cause))
    } finally {
      setLoading(false)
    }
  }, [])

  const handleRefresh = () => {
    setLoading(true)
    setError('')
    void loadProfiles()
  }

  useEffect(() => {
    let active = true
    void listAllProfiles()
      .then((rows) => {
        if (!active) return
        setProfiles(rows)
        setError('')
      })
      .catch((cause: unknown) => {
        if (!active) return
        setError(translateAuthError(cause))
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [])

  const changeRole = async (target: AuthProfile, nextRole: UserRole) => {
    const label = nextRole === 'admin' ? '管理员' : '普通成员'
    if (!window.confirm(`确定将「${target.displayName} (@${target.username})」调整为${label}吗？`)) return
    setBusyUserId(target.userId)
    setError('')
    setNotice('')
    try {
      const updated = await updateUserRole(target.userId, nextRole)
      setNotice(`已将「${updated.displayName}」的角色更新为${label}。`)
      await loadProfiles()
      if (updated.userId === currentUser.userId) {
        onSelfRoleChanged(updated)
      }
    } catch (cause: unknown) {
      setError(translateAuthError(cause))
    } finally {
      setBusyUserId(null)
    }
  }

  return (
    <section className="panel settings-panel admin-users-panel">
      <div className="table-heading">
        <div>
          <p className="eyebrow">ROLE MANAGEMENT · ADMIN ONLY</p>
          <h3>账号与角色管理</h3>
        </div>
        <button className="button button-outline" disabled={loading} onClick={handleRefresh} type="button">
          刷新
        </button>
      </div>
      <p className="settings-description">仅管理员可见。新注册账号默认为普通成员；系统至少会保留一位管理员以防止权限锁死。</p>
      {error && <div className="feedback error" role="alert">{error}<button aria-label="关闭错误提示" onClick={() => setError('')} type="button">×</button></div>}
      {notice && <div className="feedback success" role="status">{notice}<button aria-label="关闭提示" onClick={() => setNotice('')} type="button">×</button></div>}
      {loading ? (
        <p className="admin-users-empty">正在载入账号列表…</p>
      ) : profiles.length === 0 ? (
        <p className="admin-users-empty">暂无账号记录。</p>
      ) : (
        <div className="admin-user-list">
          {profiles.map((item) => {
            const nextRole: UserRole = item.role === 'admin' ? 'member' : 'admin'
            const isSelf = item.userId === currentUser.userId
            return (
              <div className="admin-user-row" key={item.userId}>
                <div className="admin-user-info">
                  <strong>
                    {item.displayName}
                    {isSelf && <small>（当前账号）</small>}
                  </strong>
                  <span>
                    @{item.username} · {new Date(item.createdAt).toLocaleDateString('zh-CN')}
                  </span>
                </div>
                <div className="admin-user-actions">
                  <span className={`role-badge ${item.role === 'admin' ? 'is-admin' : ''}`}>
                    {item.role === 'admin' ? 'ADMIN' : 'MEMBER'}
                  </span>
                  <button
                    className="button button-outline"
                    disabled={busyUserId === item.userId}
                    onClick={() => void changeRole(item, nextRole)}
                    type="button"
                  >
                    {busyUserId === item.userId ? '处理中…' : item.role === 'admin' ? '取消管理员' : '设为管理员'}
                  </button>
                </div>
              </div>
            )
          })}
        </div>
      )}
    </section>
  )
}
