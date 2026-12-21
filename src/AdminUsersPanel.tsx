import { useCallback, useEffect, useState } from 'react'
import {
  autoLinkMembersToAccounts,
  listAllProfiles,
  listMemberAccountLinks,
  translateAuthError,
  updateUserRole,
} from './auth'
import type { AuthProfile, UserRole } from './auth'
import type { Member } from './db'

export default function AdminUsersPanel({
  currentUser,
  currentHolderId,
  members,
  onSelfRoleChanged,
}: {
  currentUser: AuthProfile
  currentHolderId: string | null
  members: Member[]
  onSelfRoleChanged: (profile: AuthProfile) => void
}) {
  const [profiles, setProfiles] = useState<AuthProfile[]>([])
  const [memberLinks, setMemberLinks] = useState<{ memberId: string; userId: string }[]>([])
  const [loading, setLoading] = useState(true)
  const [busyUserId, setBusyUserId] = useState<string | null>(null)
  const [matchingAccounts, setMatchingAccounts] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const loadProfiles = useCallback(async () => {
    try {
      const [nextProfiles, nextMemberLinks] = await Promise.all([
        listAllProfiles(),
        listMemberAccountLinks(),
      ])
      setProfiles(nextProfiles)
      setMemberLinks(nextMemberLinks)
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

  const handleAutoLink = async () => {
    setMatchingAccounts(true)
    setError('')
    setNotice('')
    try {
      const linkedCount = await autoLinkMembersToAccounts()
      await loadProfiles()
      setNotice(linkedCount
        ? `已按成员名与账号用户名自动绑定 ${linkedCount} 个匹配项。`
        : '没有新的精确匹配项；已有绑定不会被覆盖。')
    } catch (cause: unknown) {
      setError(translateAuthError(cause))
    } finally {
      setMatchingAccounts(false)
    }
  }

  useEffect(() => {
    let active = true
    void (async () => {
      let linkedCount = 0
      try {
        linkedCount = await autoLinkMembersToAccounts()
      } catch (cause: unknown) {
        if (!active) return
        setError(translateAuthError(cause))
      }
      try {
        const [rows, links] = await Promise.all([listAllProfiles(), listMemberAccountLinks()])
        if (!active) return
        setProfiles(rows)
        setMemberLinks(links)
        if (linkedCount > 0) setNotice(`已按成员名与账号用户名自动绑定 ${linkedCount} 个匹配项。`)
      } catch (cause: unknown) {
        if (!active) return
        setError(translateAuthError(cause))
      } finally {
        if (active) setLoading(false)
      }
    })()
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
      <div className="settings-divider" />
      <div className="table-heading">
        <div>
          <p className="eyebrow">STAFF HOLDER · ACCOUNT LINK</p>
          <h3>持杖成员账号绑定</h3>
        </div>
      </div>
      <p className="settings-description">点击自动匹配后，系统会按名册成员名与登录用户名（忽略大小写）绑定完全匹配项；已有绑定不会被覆盖。当前持杖成员对应的账号可管理活动投票，管理员角色不提供投票管理覆盖权限。</p>
      <button
        className="button button-outline"
        disabled={loading || matchingAccounts}
        onClick={() => void handleAutoLink()}
        type="button"
      >
        {matchingAccounts ? '匹配中…' : '自动匹配未绑定账号'}
      </button>
      {members.length ? (
        <div className="admin-user-list">
          {members.map((member) => {
            const linkedUserId = memberLinks.find((link) => link.memberId === member.id)?.userId ?? ''
            const linkedProfile = profiles.find((profile) => profile.userId === linkedUserId)
            return (
              <div className="admin-user-row" key={member.id}>
                <span className="admin-user-info">
                  <strong>{member.name}</strong>
                  <span>{member.id === currentHolderId ? '当前持杖人' : '轮值成员'}</span>
                </span>
                <span className="admin-user-info">
                  <strong>{linkedProfile?.displayName ?? '未匹配账号'}</strong>
                  <span>{linkedProfile ? `@${linkedProfile.username}` : '名册名需与登录用户名一致'}</span>
                </span>
              </div>
            )
          })}
        </div>
      ) : (
        <p className="admin-users-empty">请先在成员名册添加成员，再绑定登录账号。</p>
      )}
    </section>
  )
}
