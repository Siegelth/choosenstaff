import { useCallback, useEffect, useState } from 'react'
import {
  listAllProfiles,
  listMemberAccountLinks,
  setMemberAccountLink,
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
  const [busyMemberId, setBusyMemberId] = useState<string | null>(null)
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

  useEffect(() => {
    let active = true
    void Promise.all([listAllProfiles(), listMemberAccountLinks()])
      .then(([rows, links]) => {
        if (!active) return
        setProfiles(rows)
        setMemberLinks(links)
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

  const changeMemberLink = async (member: Member, userId: string) => {
    const linkedUserId = userId || null
    const target = profiles.find((profile) => profile.userId === linkedUserId)
    const action = target ? `绑定「${target.displayName} (@${target.username})」` : '解除账号绑定'
    if (!window.confirm(`确定为持杖成员「${member.name}」${action}吗？`)) return
    setBusyMemberId(member.id)
    setError('')
    setNotice('')
    try {
      await setMemberAccountLink(member.id, linkedUserId)
      setMemberLinks(await listMemberAccountLinks())
      setNotice(`已更新「${member.name}」的持杖人账号绑定。`)
    } catch (cause: unknown) {
      setError(translateAuthError(cause))
    } finally {
      setBusyMemberId(null)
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
      <p className="settings-description">将成员名册与登录账号显式关联。当前持杖成员对应的账号可管理活动投票；管理员角色不提供投票管理覆盖权限。每个账号只能绑定一位成员。</p>
      {members.length ? (
        <div className="admin-user-list">
          {members.map((member) => {
            const linkedUserId = memberLinks.find((link) => link.memberId === member.id)?.userId ?? ''
            return (
              <label className="admin-user-row admin-member-link-row" htmlFor={`member-account-${member.id}`} key={member.id}>
                <span className="admin-user-info"><strong>{member.name}</strong><span>{member.id === currentHolderId ? '当前持杖人' : '轮值成员'}</span></span>
                <select
                  disabled={loading || busyMemberId === member.id}
                  id={`member-account-${member.id}`}
                  onChange={(event) => void changeMemberLink(member, event.target.value)}
                  value={linkedUserId}
                >
                  <option value="">未绑定账号</option>
                  {profiles.map((profile) => (
                    <option key={profile.userId} value={profile.userId}>
                      {profile.displayName} (@{profile.username})
                    </option>
                  ))}
                </select>
              </label>
            )
          })}
        </div>
      ) : (
        <p className="admin-users-empty">请先在成员名册添加成员，再绑定登录账号。</p>
      )}
    </section>
  )
}
