import { useEffect, useMemo, useRef, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import {
  addMember,
  createParty,
  deleteMember,
  exportBackup,
  getAppData,
  importBackup,
  normalizeAppData,
  recordHandover,
  recordSettlement,
  reorderMembers,
  updateMember,
  updateParty,
  replaceAppData,
} from './db'
import type { AppData, Member, PartyRecord } from './db'
import {
  loadSharedState,
  saveSharedState,
  subscribeToSharedState,
  removeCloudChannel,
} from './cloud'
import PartiesPage from './PartiesPage'
import DecisionPickerPage from './DecisionPickerPage'
import AdminPasswordsPanel from './AdminPasswordsPanel'
import heroStaffArt from './assets/hero-witch-portrait.png'
import {
  changeMyPassword,
  listAllProfiles,
  normalizeUsername,
  translateAuthError,
  updateMyDisplayName,
} from './auth'
import type { AuthProfile } from './auth'
import './App.css'
import './redesign.css'

type View = 'dashboard' | 'voting' | 'parties' | 'rotation' | 'members' | 'settings'

const navigation: { id: View; label: string; icon: string }[] = [
  { id: 'dashboard', label: '总览', icon: '■' },
  { id: 'voting', label: '随机', icon: '⚄' },
  { id: 'parties', label: '行动', icon: '◇' },
  { id: 'rotation', label: '轮值', icon: '↻' },
  { id: 'members', label: '成员', icon: '♙' },
  { id: 'settings', label: '设置', icon: '⚙' },
]

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>
}

function App({
  user,
  onProfileUpdated,
  onSignOut,
}: {
  user: AuthProfile
  onProfileUpdated: (profile: AuthProfile) => void
  onSignOut: () => Promise<void>
}) {
  const [data, setData] = useState<AppData | null>(null)
  const [view, setView] = useState<View>('dashboard')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [profiles, setProfiles] = useState<AuthProfile[]>([user])
  const [memberName, setMemberName] = useState('')
  const [editingMemberId, setEditingMemberId] = useState<string | null>(null)
  const [showMemberForm, setShowMemberForm] = useState(false)
  const [installPrompt, setInstallPrompt] = useState<BeforeInstallPromptEvent | null>(null)
  const [online, setOnline] = useState(navigator.onLine)
  const fileInput = useRef<HTMLInputElement>(null)
  const cloudRevision = useRef(0)
  const [syncStatus, setSyncStatus] = useState<'connecting' | 'connected' | 'offline'>('connecting')

  const applyCloudSnapshot = async (snapshot: { data: AppData; revision: number }) => {
    if (snapshot.revision < cloudRevision.current) return
    const normalizedData = normalizeAppData(snapshot.data)
    await replaceAppData(normalizedData)
    cloudRevision.current = snapshot.revision
    setData(normalizedData)
    setError('')
  }

  useEffect(() => {
    let active = true
    let channel: ReturnType<typeof subscribeToSharedState> | undefined
    const initialize = async () => {
      const local = await getAppData()
      try {
        const snapshot = await loadSharedState(local)
        if (!active) return
        await applyCloudSnapshot(snapshot)
        setSyncStatus('connecting')
        channel = subscribeToSharedState(() => {
          void getAppData()
            .then((seed) => loadSharedState(seed))
            .then(async (latest) => {
              if (active && latest.revision > cloudRevision.current) await applyCloudSnapshot(latest)
            })
            .catch((cause: unknown) => {
              if (active) setError(cause instanceof Error ? cause.message : '实时同步失败。')
            })
        }, setSyncStatus)
      } catch (cause) {
        if (active) {
          setData(local)
          setSyncStatus('offline')
          setError(cause instanceof Error
            ? `云端连接失败；当前显示本机缓存（只读）。${cause.message}`
            : '云端连接失败；当前显示本机缓存（只读）。')
        }
      } finally {
        if (active) setLoading(false)
      }
    }
    void initialize().catch((cause: unknown) => {
      if (active) {
        setError(cause instanceof Error ? cause.message : '读取本机缓存失败。')
        setLoading(false)
      }
    })
    return () => {
      active = false
      if (channel) {
        void removeCloudChannel(channel).catch((cause: unknown) => {
          console.error('关闭 Supabase 实时频道失败。', cause)
        })
      }
    }
  }, [])

  useEffect(() => {
    const onOnline = () => setOnline(true)
    const onOffline = () => setOnline(false)
    const onInstallPrompt = (event: Event) => {
      event.preventDefault()
      setInstallPrompt(event as BeforeInstallPromptEvent)
    }
    window.addEventListener('online', onOnline)
    window.addEventListener('offline', onOffline)
    window.addEventListener('beforeinstallprompt', onInstallPrompt)
    return () => {
      window.removeEventListener('online', onOnline)
      window.removeEventListener('offline', onOffline)
      window.removeEventListener('beforeinstallprompt', onInstallPrompt)
    }
  }, [])

  useEffect(() => {
    let active = true
    void listAllProfiles()
      .then((loadedProfiles) => {
        if (active) setProfiles(loadedProfiles)
      })
      .catch((cause: unknown) => {
        if (active) setError(`无法载入成员显示昵称：${translateAuthError(cause)}`)
      })
    return () => {
      active = false
    }
  }, [])

  const storedMembers = useMemo(
    () => [...(data?.members ?? [])].sort((a, b) => a.order - b.order),
    [data?.members],
  )
  const displayNameByUsername = useMemo(
    () => new Map([...profiles, user].map((profile) => [normalizeUsername(profile.username), profile.displayName])),
    [profiles, user],
  )
  const members = useMemo(
    () => storedMembers.map((member) => ({
      ...member,
      name: displayNameByUsername.get(normalizeUsername(member.name)) ?? member.name,
    })),
    [displayNameByUsername, storedMembers],
  )
  const holder = members.find((member) => member.id === data?.group.currentHolderId)
  const isAdmin = user.isHidden
  const matchedMembers = storedMembers.filter(
    (member) => !isAdmin && normalizeUsername(member.name) === normalizeUsername(user.username),
  )
  // The RPC also requires an unambiguous roster match before granting member permissions.
  const matchedMember = matchedMembers.length === 1 ? matchedMembers[0] : undefined
  const isCurrentHolder = Boolean(matchedMember && matchedMember.id === data?.group.currentHolderId)
  const canManageSharedData = isAdmin || isCurrentHolder
  const currentMemberId = matchedMember?.id ?? null
  const nextHolder = useMemo(() => {
    if (members.length < 2) return undefined
    const currentIndex = members.findIndex(
      (member) => member.id === data?.group.currentHolderId,
    )
    return members[(currentIndex + 1 + members.length) % members.length]
  }, [data?.group.currentHolderId, members])
  const nextParty = useMemo(
    () => [...(data?.parties ?? [])]
      .filter((party) => party.status === 'planned')
      .sort((a, b) => a.date.localeCompare(b.date))[0],
    [data?.parties],
  )

  const runAction = async <T,>(action: () => Promise<T>, successMessage?: string): Promise<T | undefined> => {
    setError('')
    setNotice('')
    if (!navigator.onLine || syncStatus === 'offline') {
      setError('云端当前不可用。为避免产生无法合并的离线修改，请恢复连接后再编辑。')
      return undefined
    }
    let previous: AppData | null = null
    try {
      previous = await getAppData()
      const result = await action()
      const changed = await getAppData()
      const saved = await saveSharedState(changed, cloudRevision.current)
      await applyCloudSnapshot(saved)
      setSyncStatus('connected')
      if (successMessage) setNotice(successMessage)
      return result
    } catch (cause) {
      try {
        const latest = await loadSharedState(previous ?? await getAppData())
        await applyCloudSnapshot(latest)
      } catch {
        if (previous) {
          await replaceAppData(previous)
          setData(previous)
        }
      }
      setError(cause instanceof Error ? cause.message : '操作未能完成，请重试。')
      return undefined
    }
  }

  const createPartyAction = (name: string, date: string, votingDeadline?: string) =>
    canManageSharedData
      ? runAction(() => createParty(name, date, members, votingDeadline), '活动已创建。')
      : Promise.resolve(undefined)

  const savePartyAction = (party: PartyRecord, message?: string) =>
    runAction(() => updateParty(party), message)

  const recordTransferAction = (partyId: string, fromId: string, toId: string, amountCents: number) =>
    runAction(() => recordSettlement(partyId, fromId, toId, amountCents), '转账已记录，结算余额已更新。')

  const submitMember = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!canManageSharedData) {
      setError('只有持杖者或隐藏管理员可以编辑成员名册。')
      return
    }
    const name = memberName.trim()
    if (!name) return
    const editing = storedMembers.find((member) => member.id === editingMemberId)
    if (
      editing?.id === data?.group.currentHolderId
      && !isAdmin
      && normalizeUsername(name) !== normalizeUsername(user.username)
    ) {
      setError('执杖者的名册名称必须与登录用户名一致，才能继续交接权杖。')
      return
    }
    await runAction(
      async () => {
        if (editing) await updateMember({ ...editing, name })
        else await addMember(name)
      },
      editing ? '成员资料已更新。' : '新成员已加入轮值名单。',
    )
    setMemberName('')
    setEditingMemberId(null)
    setShowMemberForm(false)
  }

  const editMember = (member: Member) => {
    if (!canManageSharedData) {
      setError('只有持杖者或隐藏管理员可以编辑成员名册。')
      return
    }
    if (member.id === data?.group.currentHolderId && !isCurrentHolder && !isAdmin) {
      setError('只有执杖者账号或隐藏管理员可以修改执杖者的名册名称。')
      return
    }
    setEditingMemberId(member.id)
    setMemberName(storedMembers.find((stored) => stored.id === member.id)?.name ?? member.name)
    setShowMemberForm(true)
  }

  const removeMember = (member: Member) => {
    if (!canManageSharedData) {
      setError('只有持杖者或隐藏管理员可以编辑成员名册。')
      return
    }
    if (member.id === data?.group.currentHolderId && !isCurrentHolder && !isAdmin) {
      setError('只有执杖者账号或隐藏管理员可以移除执杖者。')
      return
    }
    if (!window.confirm(`确定移除「${member.name}」吗？相关历史记录仍会保留。`)) return
    void runAction(() => deleteMember(member.id), '成员已移除。')
  }

  const changeOrder = async (index: number, direction: -1 | 1) => {
    if (!canManageSharedData) {
      setError('只有持杖者或隐藏管理员可以调整轮值顺序。')
      return
    }
    const target = index + direction
    if (target < 0 || target >= members.length) return
    const reordered = [...members]
    ;[reordered[index], reordered[target]] = [reordered[target], reordered[index]]
    await runAction(
      () => reorderMembers(reordered.map((member) => member.id)),
      '轮值顺序已更新。',
    )
  }

  const handOver = () => {
    if (!nextHolder || !data || (!isCurrentHolder && !isAdmin)) {
      setError('只有执杖者或隐藏管理员可以交接权杖。')
      return
    }
    if (!window.confirm(`将权杖交给 ${nextHolder.name}？此操作会写入交接记录。`)) return
    void runAction(
      () => recordHandover(nextHolder.id),
      `权杖已交接给 ${nextHolder.name}。`,
    )
  }

  const downloadBackup = async () => {
    if (!isAdmin) {
      setError('只有隐藏管理员可以导出完整备份。')
      return
    }
    setError('')
    setNotice('')
    let previous: AppData | undefined
    try {
      previous = await getAppData()
      const backup = await exportBackup()
      const changed = await getAppData()
      const saved = await saveSharedState(changed, cloudRevision.current)
      await applyCloudSnapshot(saved)
      const blob = new Blob([JSON.stringify(backup, null, 2)], {
        type: 'application/json',
      })
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = `chosen-staff-${new Date().toISOString().slice(0, 10)}.json`
      link.click()
      URL.revokeObjectURL(url)
      setNotice('备份文件已生成并下载。')
    } catch (cause) {
      try {
        const latest = await loadSharedState(await getAppData())
        await applyCloudSnapshot(latest)
      } catch {
        if (previous) {
          await replaceAppData(previous)
          setData(previous)
        }
      }
      setError(cause instanceof Error ? cause.message : '备份导出失败。')
    }
  }

  const restoreBackup = async (event: FormEvent<HTMLInputElement>) => {
    if (!isAdmin) {
      setError('只有隐藏管理员可以恢复完整备份。')
      event.currentTarget.value = ''
      return
    }
    const file = event.currentTarget.files?.[0]
    event.currentTarget.value = ''
    if (!file) return
    try {
      const text = await file.text()
      const preview = JSON.parse(text) as { data?: { members?: unknown[]; parties?: unknown[] }; groupId?: string }
      const count = preview.data?.members?.length ?? 0
      const partyCount = preview.data?.parties?.length ?? 0
      if (
        !window.confirm(
          `将从「${file.name}」恢复 ${count} 位成员、轮值记录和 ${partyCount} 场活动。共享数据将被替换，所有成员都会看到恢复结果。是否继续？`,
        )
      ) {
        return
      }
      await runAction(() => importBackup(text), '数据恢复完成。')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '无法读取备份文件。')
    }
  }

  if (loading && !data) {
    return <main className="loading-screen"><span className="staff-mark">◆</span>正在唤醒权杖…</main>
  }

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <a className="brand" href="#" onClick={() => setView('dashboard')}>
          <span className="brand-mark">◆</span>
          <span><strong>选定之杖</strong><small>THE CHOSEN STAFF</small></span>
        </a>
        <nav className="main-nav" aria-label="主导航">
          <span className="nav-caption">圆桌</span>
          {navigation.map((item) => (
            <button
              className={`nav-item ${view === item.id ? 'active' : ''}`}
              key={item.id}
              onClick={() => setView(item.id)}
              type="button"
            >
              <span className="nav-icon">{item.icon}</span>
              {item.label}
              {view === item.id && <span className="nav-indicator" />}
            </button>
          ))}
        </nav>
        <div className="sidebar-bottom">
          <div className="offline-indicator"><span /> 多人实时同步</div>
          <p>SUPABASE CLOUD · AUTHENTICATED</p>
        </div>
      </aside>

      <main className="main-content">
        <header className="topbar">
          <div className="breadcrumb"><span>CS / 01</span><i>—</i><strong>{navigation.find((item) => item.id === view)?.label}</strong></div>
          <div className="topbar-right">
            <span className="sync-state"><span className={`sync-dot ${online && syncStatus === 'connected' ? '' : 'offline'}`} />{!online ? '离线只读' : syncStatus === 'connected' ? '实时同步' : '连接中'}</span>
            <span className="identity-chip" title={`显示昵称：${user.displayName}`}>{user.displayName}</span>
            {isAdmin && <span className="role-badge is-admin">ADMIN</span>}
            <button className="logout-button" onClick={() => void onSignOut()} type="button">退出</button>
            {installPrompt && <button className="install-button" onClick={() => {
              void installPrompt.prompt()
              void installPrompt.userChoice.finally(() => setInstallPrompt(null))
            }} type="button">安装应用</button>}
            <span className="avatar">{user.displayName.slice(0, 1)}</span>
          </div>
        </header>

        <div className="page-content">
          {error && <div className="feedback error" role="alert">{error}<button onClick={() => setError('')} aria-label="关闭错误提示">×</button></div>}
          {notice && <div className="feedback success" role="status">{notice}<button onClick={() => setNotice('')} aria-label="关闭提示">×</button></div>}
          {view === 'dashboard' && (
            <Dashboard
              members={members}
              holder={holder}
              nextHolder={nextHolder}
              nextParty={nextParty}
              parties={data?.parties ?? []}
              displayNamesByUsername={displayNameByUsername}
              canManageSharedData={canManageSharedData}
              onAddMember={() => { setEditingMemberId(null); setMemberName(''); setShowMemberForm(true); setView('members') }}
              onOpenRotation={() => setView('rotation')}
              onOpenParties={() => setView('parties')}
            />
          )}
          {view === 'voting' && (
            <DecisionPickerPage />
          )}
          {view === 'members' && (
            <MembersPage
              members={members}
              holderId={data?.group.currentHolderId ?? null}
              holder={holder}
              nextHolder={nextHolder}
              showForm={showMemberForm}
              memberName={memberName}
              editingMemberId={editingMemberId}
              onNameChange={setMemberName}
              onSubmit={submitMember}
              onEdit={editMember}
              onRemove={removeMember}
              onMove={changeOrder}
              onHandover={handOver}
              canHandover={isAdmin || isCurrentHolder}
              canManage={canManageSharedData}
              onToggleForm={() => {
                setShowMemberForm((open) => !open)
                setEditingMemberId(null)
                setMemberName('')
              }}
              onCancelForm={() => { setShowMemberForm(false); setEditingMemberId(null); setMemberName('') }}
            />
          )}
          {view === 'rotation' && (
            <RotationPage
              members={members}
              holder={holder}
              nextHolder={nextHolder}
              handovers={(data?.handovers ?? []).map((handover) => ({
                ...handover,
                fromName: members.find((member) => member.id === handover.fromMemberId)?.name
                  ?? (handover.fromName
                    ? displayNameByUsername.get(normalizeUsername(handover.fromName)) ?? handover.fromName
                    : null),
                toName: members.find((member) => member.id === handover.toMemberId)?.name
                  ?? displayNameByUsername.get(normalizeUsername(handover.toName)) ?? handover.toName,
              }))}
              onMove={changeOrder}
              canManage={canManageSharedData}
            />
          )}
          {view === 'parties' && (
            <PartiesPage
              members={members}
              displayNamesByUsername={displayNameByUsername}
              parties={data?.parties ?? []}
              currentMemberId={currentMemberId}
              currentDisplayName={user.displayName}
              canManageSharedData={canManageSharedData}
              isAdmin={isAdmin}
              onCreateParty={createPartyAction}
              onSaveParty={savePartyAction}
              onRecordTransfer={recordTransferAction}
            />
          )}
          {view === 'settings' && (
            <SettingsPage
              user={user}
              onProfileUpdated={onProfileUpdated}
              onSignOut={onSignOut}
              onExport={downloadBackup}
              onImportClick={() => fileInput.current?.click()}
              fileInput={fileInput}
              onImport={restoreBackup}
              version={data?.group.dataVersion ?? 1}
              isAdmin={isAdmin}
            />
          )}
        </div>
        <footer className="page-footer"><span>CS—01</span> 选定之杖引导其，异邦旅客守望之，救赎之子终抵座。</footer>
      </main>
      <nav className="mobile-nav" aria-label="移动端主导航">
        {navigation.map((item) => (
          <button
            className={view === item.id ? 'active' : ''}
            key={item.id}
            onClick={() => setView(item.id)}
            type="button"
          >
            <span>{item.icon}</span>{item.label}
          </button>
        ))}
      </nav>
    </div>
  )
}

function PageHeading({ eyebrow, title, description, action }: {
  eyebrow: string
  title: string
  description: string
  action?: ReactNode
}) {
  return (
    <div className="page-heading">
      <div><p className="eyebrow">{eyebrow}</p><h1>{title}</h1><p className="page-description">{description}</p></div>
      {action}
    </div>
  )
}

function Dashboard({
  members,
  holder,
  nextHolder,
  nextParty,
  parties,
  displayNamesByUsername,
  canManageSharedData,
  onAddMember,
  onOpenRotation,
  onOpenParties,
}: {
  members: Member[]
  holder?: Member
  nextHolder?: Member
  nextParty?: PartyRecord
  parties: PartyRecord[]
  displayNamesByUsername: ReadonlyMap<string, string>
  canManageSharedData: boolean
  onAddMember: () => void
  onOpenRotation: () => void
  onOpenParties: () => void
}) {
  return (
    <>
      <PageHeading eyebrow="圆桌总览 · DASHBOARD" title="欢迎回来，骑士" description="这是圆桌的权杖记录。准备好开启下一段远征了吗？" />
      <div className="hero-stage">
        <section className="hero-card">
          <div className="hero-orbit orbit-one" /><div className="hero-orbit orbit-two" />
          <div className="hero-copy">
            <span className="hero-kicker"><span /> 当前轮值持有者</span>
            <h2>{holder ? holder.name : '权杖尚未认主'}</h2>
            <p>{holder ? `本轮由 ${holder.name} 统筹下一场远征。` : '加入第一位成员，开启轮值。'}</p>
            {!holder && canManageSharedData && <button className="button button-gold" onClick={onAddMember} type="button">添加第一位成员 <span>→</span></button>}
          </div>
          <div className="hero-staff" aria-hidden="true"><div className="staff-glow" /><div className="staff-shaft" style={{ backgroundImage: `url(${heroStaffArt})` }} /></div>
          <div className="hero-serial">CHAPTER 01 <span>◆</span> THE CIRCLE BEGINS</div>
        </section>
      </div>

      <section className="stats-grid" aria-label="圆桌统计">
        <article className="stat-card"><div className="stat-icon violet">♙</div><div><span>骑士总数</span><strong>{members.length}<small> 位</small></strong></div><i className="stat-spark">◆</i></article>
        <article className="stat-card"><div className="stat-icon gold">◆</div><div><span>执杖者</span><strong className="stat-name">{holder?.name ?? '待认领'}</strong></div><i className="stat-spark">◇</i></article>
        <article className="stat-card"><div className="stat-icon blue">↻</div><div><span>下一位执杖者</span><strong className="stat-name">{nextHolder?.name ?? '等待成员加入'}</strong></div><i className="stat-spark">◆</i></article>
      </section>

      <DashboardVoteReminders
        members={members}
        displayNamesByUsername={displayNamesByUsername}
        parties={parties}
        onOpenParties={onOpenParties}
      />

      <div className="dashboard-grid">
        <section className="panel upcoming-panel">
          <div className="panel-heading"><div><p className="eyebrow">UP NEXT</p><h3>下一场远征</h3></div><span className="panel-symbol">◷</span></div>
          <div className="empty-party"><div className="empty-emblem">◇</div><div><strong>{nextParty?.name ?? '远征尚未安排'}</strong><p>{nextParty ? `${nextParty.date} · ${nextParty.attendees.filter((attendee) => attendee.status === 'attended').length} 人实际出席` : '创建活动，管理报名、投票和共同开支。'}</p></div></div>
          <div className="panel-footnote"><button className="text-button" onClick={onOpenParties} type="button">{nextParty ? '查看活动详情' : '创建一场活动'} →</button></div>
        </section>
        <section className="panel rotation-panel">
          <div className="panel-heading"><div><p className="eyebrow">THE CIRCLE</p><h3>轮值顺序</h3></div><button className="text-button" onClick={onOpenRotation} type="button">查看详情 <span>→</span></button></div>
          {members.length ? (
            <div className="mini-roster">
              {members.slice(0, 4).map((member, index) => (
                <div className={`roster-row ${member.id === holder?.id ? 'is-holder' : ''}`} key={member.id}>
                  <span className="roster-number">{String(index + 1).padStart(2, '0')}</span>
                  <span className="roster-avatar">{member.name.slice(0, 1)}</span>
                  <strong>{member.name}</strong>
                  {member.id === holder?.id ? <span className="holder-tag">执杖者</span> : <span className="roster-chevron">◇</span>}
                </div>
              ))}
              {members.length > 4 && <p className="more-members">另有 {members.length - 4} 位骑士</p>}
            </div>
          ) : (
            <div className="roster-empty"><span>☼</span><p>还没有骑士，加入成员后<br />轮值顺序将在这里展开。</p>{canManageSharedData && <button className="text-button" onClick={onAddMember} type="button">添加成员 →</button>}</div>
          )}
        </section>
      </div>
    </>
  )
}

function DashboardVoteReminders({
  members,
  displayNamesByUsername,
  parties,
  onOpenParties,
}: {
  members: Member[]
  displayNamesByUsername: ReadonlyMap<string, string>
  parties: PartyRecord[]
  onOpenParties: () => void
}) {
  const reminders = parties
    .filter((party) => party.status === 'planned')
    .flatMap((party) => party.attendees
      .filter((attendee) => attendee.status !== 'absent')
      .map((attendee) => {
        const missingVotes = [
          party.locations.length > 0
            && !party.locationBallots.some((ballot) => ballot.memberId === attendee.memberId)
            ? '地点'
            : '',
          ...(party.polls ?? []).filter((poll) =>
            !poll.ballots.some((ballot) => ballot.memberId === attendee.memberId),
          ).map((poll) => poll.title),
        ].filter(Boolean)
        return { party, attendee, missingVotes }
      })
      .filter((entry) => entry.missingVotes.length > 0))

  if (!reminders.length) return null

  return (
    <section className="dashboard-vote-reminders" aria-labelledby="dashboard-vote-reminders-title">
      <div className="dashboard-vote-reminders-heading">
        <div>
          <p className="eyebrow">ACTION REQUIRED · 活动提醒</p>
          <h2 id="dashboard-vote-reminders-title">以下活动成员还有投票未完成</h2>
        </div>
        <span className="dashboard-vote-reminder-count">{reminders.length} 项</span>
      </div>
      <ul>
        {reminders.map(({ party, attendee, missingVotes }) => (
          <li key={`${party.id}:${attendee.memberId}`}>
            <span className="dashboard-vote-reminder-name">
              {members.find((member) => member.id === attendee.memberId)?.name
                ?? displayNamesByUsername.get(normalizeUsername(attendee.memberName))
                ?? attendee.memberName}
            </span>
            <span className="dashboard-vote-reminder-detail">
              {party.name}（{party.date}）· 尚未投：{missingVotes.join('、')}
            </span>
          </li>
        ))}
      </ul>
      <button className="button button-outline" onClick={onOpenParties} type="button">前往活动处理 →</button>
    </section>
  )
}

function MembersPage({
  members,
  holderId,
  holder,
  nextHolder,
  showForm,
  memberName,
  editingMemberId,
  onNameChange,
  onSubmit,
  onEdit,
  onRemove,
  onMove,
  onHandover,
  canHandover,
  canManage,
  onToggleForm,
  onCancelForm,
}: {
  members: Member[]
  holderId: string | null
  holder?: Member
  nextHolder?: Member
  showForm: boolean
  memberName: string
  editingMemberId: string | null
  onNameChange: (value: string) => void
  onSubmit: (event: FormEvent<HTMLFormElement>) => void
  onEdit: (member: Member) => void
  onRemove: (member: Member) => void
  onMove: (index: number, direction: -1 | 1) => void
  onHandover: () => void
  canHandover: boolean
  canManage: boolean
  onToggleForm: () => void
  onCancelForm: () => void
}) {
  return (
    <>
      <PageHeading
        eyebrow="圆桌 · MEMBERS"
        title="骑士名册"
        description="管理成员身份与固定轮值顺序。每一位骑士，都是圆桌的一员。"
        action={(
          <div className="members-page-actions">
            {holder && nextHolder && canHandover && <button className="button button-gold" onClick={onHandover} type="button">交接权杖 <span>→</span></button>}
            {canManage && <button className="button button-primary" onClick={onToggleForm} type="button"><span>＋</span> 添加成员</button>}
          </div>
        )}
      />
      {holder && nextHolder && !canHandover && (
        <p className="handover-permission-note">仅执杖者或隐藏管理员可以交接权杖。</p>
      )}
      {showForm && canManage && (
        <form className="member-form panel" onSubmit={onSubmit}>
          <div><label htmlFor="member-name">{editingMemberId ? '编辑成员' : '新骑士的名字'}</label><input autoFocus id="member-name" maxLength={40} onChange={(event) => onNameChange(event.target.value)} placeholder="输入成员名称" value={memberName} /></div>
          <button className="button button-primary" type="submit">{editingMemberId ? '保存修改' : '加入名册'}</button>
          <button className="button button-quiet" onClick={onCancelForm} type="button">取消</button>
        </form>
      )}
      <section className="panel member-panel">
        <div className="table-heading"><div><p className="eyebrow">ROSTER</p><h3>成员与轮值顺序</h3></div><span className="count-pill">{members.length} 位骑士</span></div>
        {members.length ? (
          <div className="member-list">
            {members.map((member, index) => (
              <div className="member-row" key={member.id}>
                <div className="order-controls"><span>{String(index + 1).padStart(2, '0')}</span>{canManage && <><button aria-label={`将 ${member.name} 上移`} disabled={index === 0} onClick={() => onMove(index, -1)} type="button">▲</button><button aria-label={`将 ${member.name} 下移`} disabled={index === members.length - 1} onClick={() => onMove(index, 1)} type="button">▼</button></>}</div>
                <span className={`member-avatar avatar-${index % 5}`}>{member.name.slice(0, 1)}</span>
                <div className="member-info"><strong>{member.name}</strong><span>加入于 {new Date(member.createdAt).toLocaleDateString('zh-CN')}</span></div>
                {member.id === holderId && <span className="holder-tag">执杖者</span>}
                {canManage && <div className="row-actions"><button onClick={() => onEdit(member)} type="button">编辑</button><button className="danger-action" onClick={() => onRemove(member)} type="button">移除</button></div>}
              </div>
            ))}
          </div>
        ) : (
          <div className="large-empty"><span className="empty-emblem">◇</span><strong>名册还是空的</strong><p>添加成员后，即可设置固定轮值并开始交接权杖。</p>{canManage && <button className="button button-primary" onClick={onToggleForm} type="button">添加第一位成员</button>}</div>
        )}
        <div className="list-note"><span>◆</span> {canManage ? '使用成员左侧的箭头调整固定轮值顺序。' : '成员名册仅供查看，编辑权限仅限持杖者与隐藏管理员。'}</div>
      </section>
    </>
  )
}

function RotationPage({
  members,
  holder,
  nextHolder,
  handovers,
  onMove,
  canManage,
}: {
  members: Member[]
  holder?: Member
  nextHolder?: Member
  handovers: AppData['handovers']
  onMove: (index: number, direction: -1 | 1) => void
  canManage: boolean
}) {
  return (
    <>
      <PageHeading eyebrow="权杖轮值 · ROTATION" title="权杖的交接" description="固定顺序，循环交接。责任不会因缺席而自动跳过。" />
      <section className="rotation-banner">
        <div className="banner-rune">◆</div><div className="banner-copy"><span>此刻执杖</span><strong>{holder?.name ?? '尚未指定'}</strong><p>{nextHolder ? `下一轮将由 ${nextHolder.name} 接过权杖。` : holder ? '再加入一位成员即可完成交接。' : '至少需要一位成员来开启轮值。'}</p></div>
      </section>
      <div className="rotation-layout">
        <section className="panel rotation-list-panel">
          <div className="table-heading"><div><p className="eyebrow">FIXED ORDER</p><h3>固定轮值顺序</h3></div><span className="count-pill">{members.length} 位成员</span></div>
          {members.length ? members.map((member, index) => (
            <div className={`rotation-row ${member.id === holder?.id ? 'current' : ''}`} key={member.id}>
              <span className="rotation-index">{String(index + 1).padStart(2, '0')}</span><span className="rotation-line" /><span className={`member-avatar avatar-${index % 5}`}>{member.name.slice(0, 1)}</span><div className="rotation-person"><strong>{member.name}</strong><span>{member.id === holder?.id ? '当前权杖持有者' : index === ((members.findIndex((entry) => entry.id === holder?.id) + 1) % members.length) ? '下一位持有者' : '轮值成员'}</span></div>{member.id === holder?.id && <span className="holder-tag">执杖者</span>}{canManage && <div className="row-actions compact-actions"><button aria-label={`将 ${member.name} 上移`} disabled={index === 0} onClick={() => onMove(index, -1)} type="button">↑</button><button aria-label={`将 ${member.name} 下移`} disabled={index === members.length - 1} onClick={() => onMove(index, 1)} type="button">↓</button></div>}
            </div>
          )) : <div className="large-empty"><span className="empty-emblem">◇</span><strong>轮值尚未开始</strong><p>先在成员名册中加入骑士。</p></div>}
          <p className="rotation-rule"><span>◆</span> 轮值顺序固定循环。成员缺席时不自动跳过。</p>
        </section>
        <section className="panel history-panel">
          <div className="table-heading"><div><p className="eyebrow">CHRONICLE</p><h3>交接编年</h3></div><span className="history-icon">◇</span></div>
          {handovers.length ? (
            <div className="history-list">{handovers.map((handover) => (
              <div className="history-entry" key={handover.id}><span className="history-dot" /><div><strong>{handover.fromName ?? '权杖初次认主'} <span>→</span> {handover.toName}</strong><p>{new Date(handover.createdAt).toLocaleString('zh-CN')}</p>{handover.note && <small>{handover.note}</small>}</div></div>
            ))}</div>
          ) : <div className="history-empty"><span>◷</span><strong>尚无交接记录</strong><p>完成首次交接后，历史会留存在这里。</p></div>}
        </section>
      </div>
    </>
  )
}

function DisplayNameForm({
  initialName,
  onProfileUpdated,
  onError,
  onSuccess,
}: {
  initialName: string
  onProfileUpdated: (profile: AuthProfile) => void
  onError: (message: string) => void
  onSuccess: (message: string) => void
}) {
  const [displayNameDraft, setDisplayNameDraft] = useState(initialName)
  const [savingProfile, setSavingProfile] = useState(false)

  const saveDisplayName = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    onError('')
    onSuccess('')
    setSavingProfile(true)
    try {
      const updated = await updateMyDisplayName(displayNameDraft)
      onProfileUpdated(updated)
      onSuccess('显示昵称已更新。')
    } catch (cause: unknown) {
      onError(translateAuthError(cause))
    } finally {
      setSavingProfile(false)
    }
  }

  return (
    <form className="settings-form" onSubmit={(event) => void saveDisplayName(event)}>
      <label htmlFor="profile-display-name">显示昵称</label>
      <div className="input-row">
        <input
          disabled={savingProfile}
          id="profile-display-name"
          maxLength={32}
          onChange={(event) => setDisplayNameDraft(event.target.value)}
          required
          value={displayNameDraft}
        />
        <button className="button button-primary" disabled={savingProfile} type="submit">
          {savingProfile ? '保存中…' : '更新昵称'}
        </button>
      </div>
    </form>
  )
}

function ChangePasswordForm({
  onError,
  onSuccess,
}: {
  onError: (message: string) => void
  onSuccess: (message: string) => void
}) {
  const [currentPassword, setCurrentPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [saving, setSaving] = useState(false)

  const submitPassword = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    onError('')
    onSuccess('')
    if (newPassword !== confirmPassword) {
      onError('两次输入的新密码不一致。')
      return
    }
    setSaving(true)
    try {
      await changeMyPassword(currentPassword, newPassword)
      setCurrentPassword('')
      setNewPassword('')
      setConfirmPassword('')
      onSuccess('密码已修改，下次登录请使用新密码。')
    } catch (cause: unknown) {
      onError(translateAuthError(cause))
    } finally {
      setSaving(false)
    }
  }

  return (
    <form className="settings-form password-form" onSubmit={(event) => void submitPassword(event)}>
      <h4>修改密码</h4>
      <p className="settings-description">先验证当前密码，再设置至少 8 位的新密码（UTF-8 最多 72 字节，约 24 个中文字符或 72 个英文字符）。</p>
      <label htmlFor="current-password">当前密码</label>
      <input
        autoComplete="current-password"
        disabled={saving}
        id="current-password"
        maxLength={128}
        onChange={(event) => setCurrentPassword(event.target.value)}
        required
        type="password"
        value={currentPassword}
      />
      <div className="password-fields">
        <div>
          <label htmlFor="new-password">新密码</label>
          <input
            autoComplete="new-password"
            disabled={saving}
            id="new-password"
            maxLength={128}
            minLength={8}
            onChange={(event) => setNewPassword(event.target.value)}
            required
            type="password"
            value={newPassword}
          />
        </div>
        <div>
          <label htmlFor="confirm-new-password">确认新密码</label>
          <input
            autoComplete="new-password"
            disabled={saving}
            id="confirm-new-password"
            maxLength={128}
            minLength={8}
            onChange={(event) => setConfirmPassword(event.target.value)}
            required
            type="password"
            value={confirmPassword}
          />
        </div>
      </div>
      <button className="button button-outline" disabled={saving} type="submit">
        {saving ? '正在修改…' : '修改密码'}
      </button>
    </form>
  )
}

function SettingsPage({
  user,
  onProfileUpdated,
  onSignOut,
  onExport,
  onImportClick,
  fileInput,
  onImport,
  version,
  isAdmin,
}: {
  user: AuthProfile
  onProfileUpdated: (profile: AuthProfile) => void
  onSignOut: () => Promise<void>
  onExport: () => void
  onImportClick: () => void
  fileInput: React.RefObject<HTMLInputElement | null>
  onImport: (event: FormEvent<HTMLInputElement>) => void
  version: number
  isAdmin: boolean
}) {
  const [profileError, setProfileError] = useState('')
  const [profileNotice, setProfileNotice] = useState('')

  return (
    <>
      <PageHeading eyebrow="圆桌设置 · SETTINGS" title="圆桌与数据" description="管理圆桌资料，掌控属于你们的数据。" />
      <div className="settings-layout">
        <section className="panel settings-panel">
          <div className="table-heading"><div><p className="eyebrow">ROUND TABLE</p><h3>圆桌资料</h3></div><span className="settings-symbol">■</span></div>
          <div className="fixed-setting"><span className="fixed-setting-label">圆桌名称</span><div className="fixed-setting-value">圆桌</div></div>
          <div className="settings-divider" />
          <div className="storage-status"><span className="storage-icon">▣</span><div><strong>云端认证同步</strong><p>共享业务数据存储在远程 Supabase PostgreSQL，IndexedDB 仅作本机只读缓存。</p></div><span className="status-pill">已认证</span></div>
        </section>
        {isAdmin && <section className="panel settings-panel">
          <div className="table-heading"><div><p className="eyebrow">BACKUP & RESTORE</p><h3>备份与恢复</h3></div><span className="settings-symbol">▣</span></div>
          <p className="settings-description">导出完整 JSON 备份，或从已有备份恢复。恢复会替换当前设备中的圆桌数据。</p>
          <div className="backup-actions"><button className="button button-primary" onClick={onExport} type="button"><span>↓</span> 导出备份</button><button className="button button-outline" onClick={onImportClick} type="button"><span>↑</span> 导入备份</button><input accept="application/json,.json" hidden onChange={onImport} ref={fileInput} type="file" /></div>
          <div className="backup-meta"><span>数据格式 v2（兼容 v1）</span><span>数据版本 #{version}</span><span>重复导入校验已开启</span></div>
        </section>}
      </div>
      <section className="panel settings-panel account-settings-panel">
        <div className="table-heading"><div><p className="eyebrow">ACCOUNT · SUPABASE AUTH</p><h3>当前账号</h3></div><button className="button button-outline" onClick={() => void onSignOut()} type="button">退出登录</button></div>
        <div className="account-summary">
          <div className="account-summary-info">
            <strong>@{user.username}</strong>
            <small>显示昵称：{user.displayName}</small>
            <span className={`role-badge ${isAdmin ? 'is-admin' : ''}`}>{isAdmin ? 'ADMIN' : 'MEMBER'}</span>
          </div>
          <small>{isAdmin ? '隐藏管理员可执行全部业务操作：交接权杖、编辑名册、管理活动、消费与结算、截止后投票、备份及任意账号密码' : '可查看共享数据；活动与名册编辑限持杖者，交接仅限执杖者'}</small>
        </div>
        {profileError && <div className="feedback error" role="alert">{profileError}<button aria-label="关闭错误提示" onClick={() => setProfileError('')} type="button">×</button></div>}
        {profileNotice && <div className="feedback success" role="status">{profileNotice}<button aria-label="关闭提示" onClick={() => setProfileNotice('')} type="button">×</button></div>}
        <DisplayNameForm
          initialName={user.displayName}
          key={user.displayName}
          onError={setProfileError}
          onProfileUpdated={onProfileUpdated}
          onSuccess={setProfileNotice}
        />
        <ChangePasswordForm
          onError={(message) => { setProfileError(message); setProfileNotice('') }}
          onSuccess={(message) => { setProfileError(''); setProfileNotice(message) }}
        />
      </section>
      {isAdmin && <AdminPasswordsPanel currentUserId={user.userId} />}
      <aside className="privacy-note"><span>◆</span><p><strong>关于数据与权限</strong><br />系统已接入远程 Supabase Auth 账户密码认证（未启用 2FA）。隐藏管理员可执行全部业务操作，包括交接权杖、编辑执杖者和名册、管理共享活动、消费与结算、截止后或为缺席成员操作投票、完整备份，以及重设任意账号（含 ADMIN 自己）的登录密码；普通成员只能编辑自己的投票、出席状态、昵称和密码。</p></aside>
    </>
  )
}

export default App
