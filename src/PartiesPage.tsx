import { useEffect, useMemo, useState } from 'react'
import type { FormEvent } from 'react'
import {
  calculateBalances,
  suggestTransfers,
} from './db'
import { normalizeUsername } from './auth'
import type {
  AttendanceStatus,
  GeneralPoll,
  LocationBallot,
  Member,
  PartyExpense,
  PartyRecord,
  PollBallot,
} from './db'

const money = new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'CNY' })
function getLocalDate(): string {
  const date = new Date()
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

function hasVotingDeadlinePassed(votingDeadline?: string | null): boolean {
  return Boolean(votingDeadline && getLocalDate() > votingDeadline)
}

const attendanceLabels: Record<AttendanceStatus, string> = {
  registered: '已报名',
  absent: '缺席',
  tentative: '待定',
  attended: '实际出席',
}

function toCents(value: string): number {
  const amount = Number(value)
  return Number.isFinite(amount) ? Math.round(amount * 100) : 0
}

function formatMoney(cents: number): string {
  return money.format(cents / 100)
}

function splitEvenly(total: number, count: number): number[] {
  if (!count) return []
  const base = Math.floor(total / count)
  const remainder = total - base * count
  return Array.from({ length: count }, (_, index) => base + (index < remainder ? 1 : 0))
}

function update(party: PartyRecord, changes: Partial<PartyRecord>): PartyRecord {
  return { ...party, ...changes }
}

export default function PartiesPage({
  members,
  displayNamesByUsername,
  parties,
  onCreateParty,
  onSaveParty,
  onRecordTransfer,
  currentMemberId,
  currentDisplayName,
  canManageSharedData,
  isAdmin,
}: {
  members: Member[]
  displayNamesByUsername: ReadonlyMap<string, string>
  parties: PartyRecord[]
  onCreateParty: (name: string, date: string, votingDeadline?: string) => Promise<string | undefined>
  onSaveParty: (party: PartyRecord, successMessage?: string) => Promise<void>
  onRecordTransfer: (partyId: string, fromId: string, toId: string, amountCents: number) => Promise<void>
  currentMemberId: string | null
  currentDisplayName: string
  canManageSharedData: boolean
  isAdmin: boolean
}) {
  const [selectedId, setSelectedId] = useState('')
  const [partyName, setPartyName] = useState('')
  const [partyDate, setPartyDate] = useState(getLocalDate)
  const [newVotingDeadline, setNewVotingDeadline] = useState('')
  const [locationDraft, setLocationDraft] = useState('')
  const [pollTitleDraft, setPollTitleDraft] = useState('')
  const [pollOptionsDraft, setPollOptionsDraft] = useState('')
  const [pollDescriptionDraft, setPollDescriptionDraft] = useState('')
  const [pollAllowsMultiple, setPollAllowsMultiple] = useState(true)
  const [pollOptionDrafts, setPollOptionDrafts] = useState<Record<string, string>>({})
  const [ballotMemberId, setBallotMemberId] = useState('')
  const [ballotDraft, setBallotDraft] = useState<string[]>([])
  const [ballotDraftKey, setBallotDraftKey] = useState('')
  const [memberToAdd, setMemberToAdd] = useState('')
  const [pollBallots, setPollBallots] = useState<Record<string, string[]>>({})
  const [expenseDescription, setExpenseDescription] = useState('')
  const [expenseAmount, setExpenseAmount] = useState('')
  const [expenseError, setExpenseError] = useState('')
  const [allocations, setAllocations] = useState<Record<string, { payment: string; share: string }>>({})

  const [currentDate, setCurrentDate] = useState(getLocalDate)
  useEffect(() => {
    const timer = window.setInterval(() => setCurrentDate(getLocalDate()), 60_000)
    return () => window.clearInterval(timer)
  }, [])

  const party = parties.find((entry) => entry.id === selectedId) ?? parties[0]
  const votingClosed = Boolean(party?.votingDeadline && currentDate > party.votingDeadline)
  // Hidden ADMIN may keep operating votes after a deadline and for absent members.
  const votingLocked = votingClosed && !isAdmin
  const attendees = party?.attendees ?? []
  const memberDisplayName = (memberId: string, fallback: string) =>
    members.find((member) => member.id === memberId)?.name
      ?? displayNamesByUsername.get(normalizeUsername(fallback))
      ?? fallback
  const attendeeDisplayName = (attendee: (typeof attendees)[number]) =>
    memberDisplayName(attendee.memberId, attendee.memberName)
  const present = attendees.filter((attendee) => attendee.status === 'attended')
  const locationsByScore = useMemo(() => {
    if (!party) return []
    return party.locations.map((location) => ({
      location,
      score: party.locationBallots.reduce((total, ballot) => {
        const rank = ballot.rankings.indexOf(location)
        return total + (rank < 0 ? 0 : party.locations.length - rank)
      }, 0),
      votes: party.locationBallots.filter((ballot) => ballot.rankings[0] === location).length,
    })).sort((a, b) => b.score - a.score || b.votes - a.votes || a.location.localeCompare(b.location, 'zh-CN'))
  }, [party])
  const balances = useMemo(() => party ? calculateBalances(party) : new Map<string, number>(), [party])
  const suggestions = useMemo(() => party ? suggestTransfers(party) : [], [party])
  const eligibleBallotMemberId = canManageSharedData
    ? (isAdmin ? attendees[0]?.memberId ?? '' : attendees.find((attendee) => attendee.status !== 'absent')?.memberId ?? '')
    : attendees.some((attendee) => attendee.memberId === currentMemberId)
      ? currentMemberId ?? ''
      : ''
  const effectiveBallotMemberId = canManageSharedData
    && attendees.some((attendee) => attendee.memberId === ballotMemberId && (isAdmin || attendee.status !== 'absent'))
    ? ballotMemberId
    : eligibleBallotMemberId
  const ballotSelfAbsent = !canManageSharedData
    && attendees.some((attendee) => attendee.memberId === currentMemberId && attendee.status === 'absent')
  const ballotKey = `${party?.id ?? ''}:${effectiveBallotMemberId}`
  const ballotRankings = ballotDraftKey === ballotKey
    ? ballotDraft
    : party?.locationBallots.find((ballot) => ballot.memberId === effectiveBallotMemberId)?.rankings ?? []
  const allocationKey = (memberId: string) => `${party?.id ?? ''}:${memberId}`
  const allocationFor = (memberId: string) => allocations[allocationKey(memberId)] ?? { payment: '', share: '' }
  const pollBallotKey = (pollId: string, memberId: string) => `${party?.id ?? ''}:${pollId}:${memberId}`
  const pollBallotFor = (poll: GeneralPoll, memberId: string) => pollBallots[pollBallotKey(poll.id, memberId)]
    ?? poll.ballots.find((ballot) => ballot.memberId === memberId)?.optionIds
    ?? []

  const save = (changes: Partial<PartyRecord>, message: string) => {
    if (!party) return
    void onSaveParty(update(party, changes), message)
  }

  const create = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!canManageSharedData) return
    const id = await onCreateParty(partyName, partyDate, newVotingDeadline || undefined)
    if (id) {
      setSelectedId(id)
      setPartyName('')
      setNewVotingDeadline('')
    }
  }

  const addLocation = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!canManageSharedData) return
    const names = locationDraft.split(/\n|,/).map((name) => name.trim()).filter(Boolean)
    if (!party || !names.length) return
    const locations = [...new Set([...party.locations, ...names])]
    const addedNewLocation = locations.length > party.locations.length
    if (addedNewLocation && party.locationBallots.length
      && !window.confirm('新增候选地点会改变 Borda 计分基数，当前地点排序票将清除并需要重新投票。继续吗？')) return
    save({
      locations,
      locationBallots: addedNewLocation ? [] : party.locationBallots,
    }, addedNewLocation && party.locationBallots.length
      ? '地点候选已更新；排序票已清除，请重新投票。'
      : '地点选项已更新。')
    setLocationDraft('')
  }

  const castLocationBallot = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!party || !effectiveBallotMemberId || (hasVotingDeadlinePassed(party.votingDeadline) && !isAdmin)) return
    if (!canManageSharedData && effectiveBallotMemberId !== currentMemberId) return
    const rankings = ballotRankings.filter(Boolean)
    if (!rankings.length || new Set(rankings).size !== rankings.length) return
    const ballot: LocationBallot = { memberId: effectiveBallotMemberId, rankings }
    save({
      locationBallots: [...party.locationBallots.filter((entry) => entry.memberId !== effectiveBallotMemberId), ballot],
    }, '地点排序票已记录。')
  }

  const withdrawLocationBallot = (memberId: string) => {
    if (!party || (hasVotingDeadlinePassed(party.votingDeadline) && !isAdmin)
      || (!canManageSharedData && memberId !== currentMemberId)) return
    save({ locationBallots: party.locationBallots.filter((ballot) => ballot.memberId !== memberId) }, '地点排序票已撤回。')
    setBallotDraft([])
    setBallotDraftKey('')
  }

  const addPoll = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!party || !canManageSharedData || !pollTitleDraft.trim()) return
    const options = [...new Set(pollOptionsDraft.split(/\n|,/).map((text) => text.trim()).filter(Boolean))]
    if (!options.length) return
    const poll: GeneralPoll = {
      id: crypto.randomUUID(),
      title: pollTitleDraft.trim(),
      description: pollDescriptionDraft.trim(),
      options: options.map((text) => ({ id: crypto.randomUUID(), text })),
      allowMultiple: pollAllowsMultiple,
      ballots: [],
    }
    save({ polls: [...(party.polls ?? []), poll] }, '通用投票已创建。')
    setPollTitleDraft('')
    setPollDescriptionDraft('')
    setPollOptionsDraft('')
  }

  const castPollBallot = (poll: GeneralPoll, memberId: string) => {
    const optionIds = pollBallotFor(poll, memberId)
    if (!party || !optionIds.length || (hasVotingDeadlinePassed(party.votingDeadline) && !isAdmin)
      || (!canManageSharedData && memberId !== currentMemberId)) return
    const ballot: PollBallot = { memberId, optionIds }
    save({
      polls: (party.polls ?? []).map((entry) => entry.id === poll.id
        ? { ...entry, ballots: [...entry.ballots.filter((vote) => vote.memberId !== memberId), ballot] }
        : entry),
    }, '投票已记录。')
  }

  const withdrawPollBallot = (poll: GeneralPoll, memberId: string) => {
    if (!party || (hasVotingDeadlinePassed(party.votingDeadline) && !isAdmin)
      || (!canManageSharedData && memberId !== currentMemberId)) return
    save({
      polls: (party.polls ?? []).map((entry) => entry.id === poll.id
        ? { ...entry, ballots: entry.ballots.filter((ballot) => ballot.memberId !== memberId) }
        : entry),
    }, '投票已撤回。')
    setPollBallots((current) => ({ ...current, [pollBallotKey(poll.id, memberId)]: [] }))
  }

  const deletePoll = (pollId: string) => {
    if (!party || !canManageSharedData || !window.confirm('确定删除这项投票及其所有票数吗？')) return
    save({ polls: (party.polls ?? []).filter((poll) => poll.id !== pollId) }, '投票已删除。')
  }

  const addPollOption = (pollId: string) => {
    const text = (pollOptionDrafts[pollId] ?? '').trim()
    if (!party || !canManageSharedData || !text) return
    const target = (party.polls ?? []).find((poll) => poll.id === pollId)
    if (!target || target.options.some((option) => option.text === text)) return
    save({
      polls: (party.polls ?? []).map((poll) => poll.id === pollId
        ? { ...poll, options: [...poll.options, { id: crypto.randomUUID(), text }] }
        : poll),
    }, '候选项已添加。')
    setPollOptionDrafts((current) => ({ ...current, [pollId]: '' }))
  }

  const setAllocation = (memberId: string, key: 'payment' | 'share', value: string) => {
    setAllocations((current) => {
      const previous = current[allocationKey(memberId)]
      return {
        ...current,
        [allocationKey(memberId)]: {
          payment: previous?.payment ?? '',
          share: previous?.share ?? '',
          [key]: value,
        },
      }
    })
  }

  const distributeShares = () => {
    const shares = splitEvenly(toCents(expenseAmount), present.length)
    setAllocations((current) => ({
      ...current,
      ...Object.fromEntries(present.map((attendee, index) => [
        allocationKey(attendee.memberId),
        { payment: current[allocationKey(attendee.memberId)]?.payment ?? '', share: (shares[index] / 100).toFixed(2) },
      ])),
    }))
  }

  const addExpense = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!party || !canManageSharedData) return
    const amountCents = toCents(expenseAmount)
    const payments = present.map((attendee) => ({
      memberId: attendee.memberId,
      memberName: attendeeDisplayName(attendee),
      amountCents: toCents(allocationFor(attendee.memberId).payment),
    })).filter((entry) => entry.amountCents > 0)
    const shares = present.map((attendee) => ({
      memberId: attendee.memberId,
      memberName: attendeeDisplayName(attendee),
      amountCents: toCents(allocationFor(attendee.memberId).share),
    })).filter((entry) => entry.amountCents > 0)
    const paidCents = payments.reduce((sum, entry) => sum + entry.amountCents, 0)
    const shareCents = shares.reduce((sum, entry) => sum + entry.amountCents, 0)
    if (!expenseDescription.trim() || !Number.isSafeInteger(amountCents) || amountCents <= 0) {
      setExpenseError('请填写消费说明和有效金额。')
      return
    }
    if (paidCents !== amountCents) {
      setExpenseError(`实际付款合计为 ${formatMoney(paidCents)}，必须与消费总额 ${formatMoney(amountCents)} 一致。`)
      return
    }
    if (shareCents !== amountCents) {
      setExpenseError(`最终承担合计为 ${formatMoney(shareCents)}，必须与消费总额 ${formatMoney(amountCents)} 一致。`)
      return
    }
    const expense: PartyExpense = {
      id: crypto.randomUUID(),
      description: expenseDescription.trim(),
      amountCents,
      createdAt: new Date().toISOString(),
      payments,
      shares,
    }
    save({ expenses: [...party.expenses, expense] }, '消费记录已保存，垫付与最终承担分别记账。')
    setExpenseDescription('')
    setExpenseAmount('')
    setExpenseError('')
    setAllocations((current) => ({
      ...current,
      ...Object.fromEntries(present.map((attendee) => [allocationKey(attendee.memberId), { payment: '', share: '' }])),
    }))
  }

  const savePartyDetails = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!party || !canManageSharedData) return
    const form = new FormData(event.currentTarget)
    const name = String(form.get('name') ?? '').trim()
    const date = String(form.get('date') ?? '')
    const votingDeadline = String(form.get('votingDeadline') ?? '')
    if (!name || !date) return
    save({ name, date, votingDeadline: votingDeadline || undefined }, '活动资料已更新。')
  }

  const addPartyMember = () => {
    if (!party || !memberToAdd || !canManageSharedData) return
    const member = members.find((entry) => entry.id === memberToAdd)
    if (!member) return
    save({
      attendees: [...party.attendees, { memberId: member.id, memberName: member.name, status: 'registered' }],
    }, `${member.name} 已加入活动名单。`)
    setMemberToAdd('')
  }

  const removeExpense = (expenseId: string) => {
    if (!party || !canManageSharedData || !window.confirm('确定删除这笔消费及其垫付、承担记录吗？')) return
    save({
      expenses: party.expenses.filter((expense) => expense.id !== expenseId),
      transfers: [],
    }, '消费记录已删除，相关结算转账已清除。')
  }

  const recordSuggestedTransfer = (fromId: string, toId: string, amountCents: number) => {
    if (party && canManageSharedData) void onRecordTransfer(party.id, fromId, toId, amountCents)
  }

  const isSettled = suggestions.length === 0
  const eventCount = parties.length
  const archivedCount = parties.filter((entry) => entry.status === 'archived').length
  const allAttended = parties.reduce((sum, entry) => sum + entry.attendees.filter((attendee) => attendee.status === 'attended').length, 0)

  return (
    <>
      <header className="page-heading">
        <div>
          <p className="eyebrow">远征编年 · PARTIES</p>
          <h1>行动与投票</h1>
          <p className="page-description">追踪出席、投票结果与完整活动记录，并在同一场活动内完成消费分摊、应收应付与转账。</p>
        </div>
      </header>

      <section className="stats-grid event-stats">
        <article className="stat-card"><div className="stat-icon violet">◆</div><div><span>活动总数</span><strong>{eventCount}</strong></div></article>
        <article className="stat-card"><div className="stat-icon gold">▣</div><div><span>已归档</span><strong>{archivedCount}</strong></div></article>
        <article className="stat-card"><div className="stat-icon blue">♙</div><div><span>累计实际出席人次</span><strong>{allAttended}</strong></div></article>
      </section>

      <div className="event-layout">
        <aside className="panel event-list-panel">
          <div className="table-heading"><div><p className="eyebrow">CHRONICLE</p><h3>活动记录</h3></div><span className="count-pill">{parties.length} 场</span></div>
          {canManageSharedData ? <form className="event-create-form" onSubmit={(event) => void create(event)}>
            <label htmlFor="party-name">新活动名称</label>
            <input id="party-name" maxLength={80} onChange={(event) => setPartyName(event.target.value)} placeholder="例如：冬日围炉夜" required value={partyName} />
            <label htmlFor="party-date">活动日期</label>
            <input id="party-date" onChange={(event) => setPartyDate(event.target.value)} required type="date" value={partyDate} />
            <label htmlFor="party-voting-deadline">投票截止日期（选填）</label>
            <input id="party-voting-deadline" onChange={(event) => setNewVotingDeadline(event.target.value)} type="date" value={newVotingDeadline} />
            <button className="button button-primary" type="submit">创建活动</button>
          </form> : <p className="event-empty">活动创建与资料维护仅限持杖者和隐藏管理员。</p>}
          <div className="event-list">
            {parties.map((entry) => (
              <button className={`event-list-item ${entry.id === party?.id ? 'selected' : ''}`} key={entry.id} onClick={() => setSelectedId(entry.id)} type="button">
                <strong>{entry.name}</strong><span>{entry.date} · {entry.status === 'archived' ? '历史归档' : '筹备中'}</span>
                {entry.votingDeadline && <small>投票截止：{entry.votingDeadline}</small>}
                <small>{entry.attendees.filter((attendee) => attendee.status === 'attended').length} 人出席 · {formatMoney(entry.expenses.reduce((total, expense) => total + expense.amountCents, 0))}</small>
              </button>
            ))}
            {!parties.length && <p className="event-empty">还没有活动，创建一场开始记录。</p>}
          </div>
        </aside>

        {party ? (
          <main className="event-detail">
            <section className="panel event-detail-panel">
              <div className="panel-heading">
                <div><p className="eyebrow">{party.status === 'archived' ? 'ARCHIVED RECORD' : 'UPCOMING GATHERING'}</p><h3>{party.name}</h3></div>
                {canManageSharedData && <button className="button button-outline" onClick={() => save({ status: party.status === 'archived' ? 'planned' : 'archived' }, party.status === 'archived' ? '活动已移回筹备列表。' : '活动已归档，完整记录仍可查看。')} type="button">{party.status === 'archived' ? '取消归档' : '归档活动'}</button>}
              </div>
              {canManageSharedData && <form className="party-details-form" onSubmit={savePartyDetails}>
                <label>名称<input defaultValue={party.name} key={`${party.id}-name-${party.name}`} maxLength={80} name="name" required /></label>
                <label>日期<input defaultValue={party.date} key={`${party.id}-date-${party.date}`} name="date" required type="date" /></label>
                <label>投票截止日期（选填）<input defaultValue={party.votingDeadline ?? ''} key={`${party.id}-voting-deadline-${party.votingDeadline ?? ''}`} name="votingDeadline" type="date" /></label>
                <button className="button button-quiet" type="submit">保存资料</button>
              </form>}
              <p className={`vote-deadline-note ${votingClosed ? 'is-closed' : ''}`}>
                {party.votingDeadline
                  ? `投票截止：${party.votingDeadline}（截止日当天仍可投票）${votingClosed ? ' · 已截止' : ''}${votingClosed && isAdmin ? '（隐藏管理员仍可操作）' : ''}`
                  : '尚未设置投票截止日期。'}
              </p>
              <div className="event-attendance-summary">
                {(['registered', 'absent', 'tentative', 'attended'] as AttendanceStatus[]).map((status) => (
                  <span key={status}>{attendanceLabels[status]} <strong>{attendees.filter((entry) => entry.status === status).length}</strong></span>
                ))}
              </div>
              <div className="attendee-list">
                {attendees.map((attendee) => {
                  const canEditAttendance = canManageSharedData || attendee.memberId === currentMemberId
                  return (
                    <div className="attendee-row" key={attendee.memberId}>
                      <span className="roster-avatar">{attendeeDisplayName(attendee).slice(0, 1)}</span><strong>{attendeeDisplayName(attendee)}</strong>
                      {canEditAttendance ? (
                        <select aria-label={`${attendeeDisplayName(attendee)}的出席状态`} onChange={(event) => {
                          const status = event.target.value as AttendanceStatus
                          save({ attendees: party.attendees.map((entry) => entry.memberId === attendee.memberId ? { ...entry, status } : entry) }, '出席状态已更新。')
                        }} value={attendee.status}>
                          {Object.entries(attendanceLabels).map(([status, label]) => <option key={status} value={status}>{label}</option>)}
                        </select>
                      ) : <span className="attendee-status-fixed">{attendanceLabels[attendee.status]}</span>}
                    </div>
                  )
                })}
                {!attendees.length && <p className="event-empty">请先在成员名册中添加成员。</p>}
              </div>
              {canManageSharedData && members.some((member) => !attendees.some((attendee) => attendee.memberId === member.id)) && (
                <div className="add-party-member">
                  <select aria-label="选择要加入活动的成员" onChange={(event) => setMemberToAdd(event.target.value)} value={memberToAdd}>
                    <option value="">添加名册成员</option>
                    {members.filter((member) => !attendees.some((attendee) => attendee.memberId === member.id)).map((member) => <option key={member.id} value={member.id}>{member.name}</option>)}
                  </select>
                  <button className="button button-quiet" disabled={!memberToAdd} onClick={addPartyMember} type="button">加入活动</button>
                </div>
              )}
            </section>

            <section className="panel event-detail-panel">
              <div className="table-heading"><div><p className="eyebrow">BORDA RANKING</p><h3>地点排序投票</h3></div><span className="count-pill">{party.locationBallots.length} 票</span></div>
                  {canManageSharedData && <form className="inline-add-form" onSubmit={addLocation}>
                    <label htmlFor="location-options">地点候选（可输入多个，以逗号或换行分隔）</label>
                    <textarea id="location-options" onChange={(event) => setLocationDraft(event.target.value)} placeholder="湖畔营地&#10;山间小屋" value={locationDraft} />
                    <button className="button button-quiet" type="submit">添加候选地点</button>
                  </form>}
                  {!!party.locations.length && (
                    <>
                      <form className="ranked-ballot" onSubmit={castLocationBallot}>
                        {canManageSharedData ? (
                          <label>投票成员<select disabled={votingLocked} onChange={(event) => {
                            const memberId = event.target.value
                            setBallotMemberId(memberId)
                            const rankings = party.locationBallots.find((ballot) => ballot.memberId === memberId)?.rankings ?? []
                            setBallotDraft(rankings)
                            setBallotDraftKey(`${party.id}:${memberId}`)
                          }} value={effectiveBallotMemberId}>{attendees.filter((entry) => isAdmin || entry.status !== 'absent').map((entry) => <option key={entry.memberId} value={entry.memberId}>{attendeeDisplayName(entry)}</option>)}</select></label>
                        ) : (
                          <div className="fixed-voter"><span>投票成员</span><strong>{currentDisplayName}</strong></div>
                        )}
                        {party.locations.map((_, index) => (
                          <label key={index}>第 {index + 1} 志愿<select disabled={votingLocked || ballotSelfAbsent} onChange={(event) => {
                            const value = event.target.value
                            setBallotDraftKey(ballotKey)
                            setBallotDraft((current) => {
                              const next = [...current]
                              next[index] = value
                              return next
                            })
                          }} value={ballotRankings[index] ?? ''}>
                            <option value="">不选择</option>
                            {party.locations.filter((location) => location === ballotRankings[index] || !ballotRankings.includes(location)).map((location) => <option key={location} value={location}>{location}</option>)}
                          </select></label>
                        ))}
                        <button className="button button-quiet" disabled={!effectiveBallotMemberId || votingLocked || ballotSelfAbsent} type="submit">{votingLocked ? '投票已截止' : ballotSelfAbsent ? '缺席状态不可投票' : '记录排序票'}</button>
                        {party.locationBallots.some((ballot) => ballot.memberId === effectiveBallotMemberId)
                          && <button className="text-button" disabled={votingLocked} onClick={() => withdrawLocationBallot(effectiveBallotMemberId)} type="button">撤回我的票</button>}
                        {!canManageSharedData && !effectiveBallotMemberId && <p className="event-empty">你的账号不在本场活动名单中，无法投票。</p>}
                      </form>
                      <div className="rank-results"><strong>Borda 计分排名</strong>{locationsByScore.map((result, index) => <div className="rank-result" key={result.location}><span>{index + 1}</span><strong>{result.location}</strong><small>{result.score} 分 · {result.votes} 首选</small></div>)}</div>
                    </>
                  )}
                  {!party.locations.length && <p className="event-empty">{canManageSharedData ? '添加候选地点后即可开始排序投票。' : '持杖者或管理员尚未添加候选地点。'}</p>}
                </section>

                {canManageSharedData && <section className="panel event-detail-panel">
                  <div className="table-heading"><div><p className="eyebrow">GENERAL POLLS</p><h3>创建通用投票</h3></div></div>
                  <form className="inline-add-form" onSubmit={addPoll}>
                    <label>投票主题<input maxLength={80} onChange={(event) => setPollTitleDraft(event.target.value)} placeholder="例如：下次聚会活动" required value={pollTitleDraft} /></label>
                    <label>说明（选填）<input maxLength={400} onChange={(event) => setPollDescriptionDraft(event.target.value)} placeholder="补充投票说明" value={pollDescriptionDraft} /></label>
                    <label>候选项（逗号或换行分隔）<textarea onChange={(event) => setPollOptionsDraft(event.target.value)} placeholder={'露营\n桌游\n看电影'} required value={pollOptionsDraft} /></label>
                    <label className="poll-multiple-choice"><input checked={pollAllowsMultiple} onChange={(event) => setPollAllowsMultiple(event.target.checked)} type="checkbox" /> 每人可多选</label>
                    <button className="button button-quiet" type="submit">创建投票</button>
                  </form>
                </section>}
                {(party.polls ?? []).map((poll) => {
                  const eligibleAttendees = attendees.filter((entry) => canManageSharedData
                    ? (isAdmin || entry.status !== 'absent')
                    : entry.memberId === currentMemberId)
                  return (
                    <section className="panel event-detail-panel" key={poll.id}>
                      <div className="table-heading">
                        <div><p className="eyebrow">GENERAL POLL · {poll.allowMultiple ? 'MULTI-SELECT' : 'SINGLE-SELECT'}</p><h3>{poll.title}</h3>{poll.description && <p className="event-empty">{poll.description}</p>}</div>
                        <div className="poll-heading-actions"><span className="count-pill">{poll.ballots.length} 票</span>{canManageSharedData && <button className="text-button danger-text" onClick={() => deletePoll(poll.id)} type="button">删除投票</button>}</div>
                      </div>
                      <div className="poll-option-results">{poll.options.map((option) => {
                        const count = poll.ballots.filter((ballot) => ballot.optionIds.includes(option.id)).length
                        return <div className="menu-result" key={option.id}><strong>{option.text}</strong><span>{count} 票</span></div>
                      })}</div>
                      {!eligibleAttendees.length && !canManageSharedData && <p className="event-empty">{currentMemberId ? '你不在本场活动名单中。' : '你的账号未匹配到这场活动成员；请联系持杖者。'}</p>}
                      {eligibleAttendees.map((attendee) => {
                        const selected = pollBallotFor(poll, attendee.memberId)
                        const voted = poll.ballots.some((ballot) => ballot.memberId === attendee.memberId)
                        const memberAbsent = attendee.status === 'absent' && !isAdmin
                        return (
                          <div className="food-vote-row" key={attendee.memberId}>
                            <strong>{canManageSharedData ? attendeeDisplayName(attendee) : currentDisplayName}</strong>
                            <div className="poll-option-list">
                              {poll.options.map((option) => (
                                <label key={option.id}>
                                  <input
                                    checked={selected.includes(option.id)}
                                    disabled={votingLocked || memberAbsent}
                                    name={`${poll.id}:${attendee.memberId}`}
                                    onChange={(event) => setPollBallots((current) => {
                                      const key = pollBallotKey(poll.id, attendee.memberId)
                                      const next = poll.allowMultiple
                                        ? event.target.checked
                                          ? [...selected, option.id]
                                          : selected.filter((id) => id !== option.id)
                                        : [option.id]
                                      return { ...current, [key]: next }
                                    })}
                                    type={poll.allowMultiple ? 'checkbox' : 'radio'}
                                  />
                                  {option.text}
                                </label>
                              ))}
                            </div>
                            <button className="text-button" disabled={votingLocked || memberAbsent || !selected.length} onClick={() => castPollBallot(poll, attendee.memberId)} type="button">{votingLocked ? '已截止' : memberAbsent ? '缺席状态不可投票' : '提交'}</button>
                            {voted && <button className="text-button" disabled={votingLocked} onClick={() => withdrawPollBallot(poll, attendee.memberId)} type="button">撤回</button>}
                          </div>
                        )
                      })}
                      {!poll.options.length && <p className="event-empty">暂无候选项。</p>}
                      {canManageSharedData && <div className="poll-option-add">
                        <input aria-label={`${poll.title}的新候选项`} maxLength={100} onChange={(event) => setPollOptionDrafts((current) => ({ ...current, [poll.id]: event.target.value }))} placeholder="追加候选项" value={pollOptionDrafts[poll.id] ?? ''} />
                        <button className="button button-quiet" disabled={!pollOptionDrafts[poll.id]?.trim()} onClick={() => addPollOption(poll.id)} type="button">添加候选项</button>
                      </div>}
                    </section>
                  )
                })}
                {!(party.polls ?? []).length && <p className="event-empty">{canManageSharedData ? '还没有通用投票，请创建第一项。' : '持杖者或管理员尚未创建通用投票。'}</p>}
                <section className="panel event-detail-panel finance-panel">
                  <div className="table-heading"><div><p className="eyebrow">EXPENSES</p><h3>消费与分摊</h3></div><span className="count-pill">实际付款 != 最终承担</span></div>
                  <p className="finance-explainer">每笔消费独立记录多人垫付和最终承担。默认按实际出席者均摊，持杖者或管理员可调整分摊金额；两组金额各自必须合计等于消费总额。</p>
                  {canManageSharedData && <form className="expense-form" onSubmit={addExpense}>
                    <div className="expense-top-fields"><label>消费说明<input maxLength={100} onChange={(event) => setExpenseDescription(event.target.value)} placeholder="例如：晚餐食材" required value={expenseDescription} /></label><label>总金额（元）<input min="0.01" onChange={(event) => setExpenseAmount(event.target.value)} required step="0.01" type="number" value={expenseAmount} /></label><button className="button button-quiet equal-split" onClick={distributeShares} type="button">按出席人数均摊</button></div>
                    {present.length ? (
                      <>
                        <div className="allocation-head"><span>实际垫付人及金额</span><span>最终承担金额</span></div>
                        {present.map((attendee) => (
                          <div className="allocation-row" key={attendee.memberId}><strong>{attendeeDisplayName(attendee)}</strong><label><span className="visually-hidden">实际垫付金额</span><input aria-label={`${attendeeDisplayName(attendee)}实际垫付金额`} min="0" onChange={(event) => setAllocation(attendee.memberId, 'payment', event.target.value)} placeholder="0.00" step="0.01" type="number" value={allocationFor(attendee.memberId).payment} /></label><label><span className="visually-hidden">最终承担金额</span><input aria-label={`${attendeeDisplayName(attendee)}最终承担金额`} min="0" onChange={(event) => setAllocation(attendee.memberId, 'share', event.target.value)} placeholder="0.00" step="0.01" type="number" value={allocationFor(attendee.memberId).share} /></label></div>
                        ))}
                        <div className="allocation-totals"><span>付款合计 {formatMoney(present.reduce((sum, attendee) => sum + toCents(allocationFor(attendee.memberId).payment), 0))}</span><span>承担合计 {formatMoney(present.reduce((sum, attendee) => sum + toCents(allocationFor(attendee.memberId).share), 0))}</span><span>消费总额 {formatMoney(toCents(expenseAmount))}</span></div>
                        {expenseError && <p className="expense-error" role="alert">{expenseError}</p>}
                        <button className="button button-primary" type="submit">保存消费记录</button>
                      </>
                    ) : <p className="event-empty">先在出席名单中将实际参加的成员标记为「实际出席」。</p>}
                  </form>}
                  {!canManageSharedData && <p className="event-empty">消费与结算记录仅供查看，编辑权限仅限持杖者和隐藏管理员。</p>}
                  <div className="expense-list">
                    {party.expenses.map((expense) => (
                      <article className="expense-card" key={expense.id}>
                        <div className="expense-title"><strong>{expense.description}</strong><strong>{formatMoney(expense.amountCents)}</strong>{canManageSharedData && <button className="text-button danger-text" onClick={() => removeExpense(expense.id)} type="button">删除</button>}</div>
                        <div className="expense-breakdown"><div><span>实际付款</span>{expense.payments.map((entry) => <small key={entry.memberId}>{memberDisplayName(entry.memberId, entry.memberName)} 垫付 {formatMoney(entry.amountCents)}</small>)}</div><div><span>最终承担</span>{expense.shares.map((entry) => <small key={entry.memberId}>{memberDisplayName(entry.memberId, entry.memberName)} 承担 {formatMoney(entry.amountCents)}</small>)}</div></div>
                      </article>
                    ))}
                    {!party.expenses.length && <p className="event-empty">暂无消费记录。</p>}
                  </div>
                </section>

                <section className="panel event-detail-panel">
                  <div className="panel-heading"><div><p className="eyebrow">SETTLEMENT</p><h3>应收应付与转账</h3></div><span className={`settlement-status ${isSettled && party.expenses.length ? 'settled' : ''}`}>{!party.expenses.length ? '暂无消费' : isSettled ? '已结清' : '待结算'}</span></div>
                  <div className="balance-list">
                    {attendees.map((attendee) => {
                      const paid = party.expenses.reduce((sum, expense) => sum + expense.payments.filter((entry) => entry.memberId === attendee.memberId).reduce((total, entry) => total + entry.amountCents, 0), 0)
                      const share = party.expenses.reduce((sum, expense) => sum + expense.shares.filter((entry) => entry.memberId === attendee.memberId).reduce((total, entry) => total + entry.amountCents, 0), 0)
                      const balance = balances.get(attendee.memberId) ?? 0
                      return <div className="balance-row" key={attendee.memberId}><strong>{attendeeDisplayName(attendee)}</strong><span>垫付 {formatMoney(paid)}</span><span>承担 {formatMoney(share)}</span><b className={balance > 0 ? 'credit' : balance < 0 ? 'debit' : ''}>{balance > 0 ? `应收 ${formatMoney(balance)}` : balance < 0 ? `应付 ${formatMoney(-balance)}` : '已平衡'}</b></div>
                    })}
                  </div>
                  {suggestions.map((suggestion) => {
                    const from = attendees.find((entry) => entry.memberId === suggestion.fromMemberId)
                    const to = attendees.find((entry) => entry.memberId === suggestion.toMemberId)
                    return <div className="transfer-suggestion" key={`${suggestion.fromMemberId}-${suggestion.toMemberId}`}><span>{from && attendeeDisplayName(from)} → {to && attendeeDisplayName(to)} · {formatMoney(suggestion.amountCents)}</span>{canManageSharedData && <button className="button button-quiet" onClick={() => recordSuggestedTransfer(suggestion.fromMemberId, suggestion.toMemberId, suggestion.amountCents)} type="button">记录已转账</button>}</div>
                  })}
                  {party.transfers.length > 0 && <div className="transfer-history"><strong>转账记录</strong>{party.transfers.map((transfer) => {
                    const from = attendees.find((entry) => entry.memberId === transfer.fromMemberId)
                    const to = attendees.find((entry) => entry.memberId === transfer.toMemberId)
                    return <small key={transfer.id}>{from && attendeeDisplayName(from)} → {to && attendeeDisplayName(to)} · {formatMoney(transfer.amountCents)} · {new Date(transfer.createdAt).toLocaleString('zh-CN')}</small>
                  })}</div>}
                </section>

            <section className="panel event-detail-panel report-panel">
              <div className="table-heading"><div><p className="eyebrow">PARTY REPORT</p><h3>活动统计报告</h3></div></div>
              <div className="report-grid"><span>实际出席<strong>{present.length} 人</strong></span><span>地点首选票<strong>{party.locationBallots.length} 票</strong></span><span>通用投票<strong>{(party.polls ?? []).reduce((count, poll) => count + poll.ballots.length, 0)} 票</strong></span><span>消费总额<strong>{formatMoney(party.expenses.reduce((sum, expense) => sum + expense.amountCents, 0))}</strong></span>{locationsByScore[0] && <span>地点排名第一<strong>{locationsByScore[0].location}</strong></span>}</div>
            </section>
          </main>
        ) : (
          <section className="panel event-detail-panel event-no-selection"><div className="large-empty"><span className="empty-emblem">◇</span><strong>选择或创建一场活动</strong><p>出席、投票、消费和结算都会与活动完整关联保存。</p></div></section>
        )}
      </div>
    </>
  )
}
