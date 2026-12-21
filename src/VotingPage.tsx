import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import {
  getMyLinkedMemberId,
  removeMemberAccountLinksChannel,
  subscribeToMemberAccountLinks,
} from './auth'
import type { AuthProfile } from './auth'
import {
  addActivityPollOption,
  canOpenPoll,
  castActivityVote,
  createActivityPoll,
  deleteActivityPoll,
  deleteActivityPollOption,
  linkActivityPollParty,
  loadActivityPolls,
  removeVotingChannel,
  setActivityPollStatus,
  subscribeToActivityPolls,
  tallyPoll,
  translateVotingError,
  updateActivityPoll,
  updateActivityPollOption,
} from './voting'
import type { ActivityPoll, ActivityPollOption, PollStatus, VotingSyncStatus } from './voting'
import './voting.css'

const statusLabel: Record<PollStatus, string> = {
  draft: '草稿',
  open: '进行中',
  closed: '已结束',
}

function formatTodayLocal(): string {
  const now = new Date()
  const year = now.getFullYear()
  const month = String(now.getMonth() + 1).padStart(2, '0')
  const day = String(now.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

function sameSelection(left: string[], right: string[]): boolean {
  if (left.length !== right.length) return false
  const a = [...left].sort()
  const b = [...right].sort()
  return a.every((value, index) => value === b[index])
}

function PollConfigForm({
  poll,
  busy,
  readOnly,
  onSave,
}: {
  poll: ActivityPoll
  busy: boolean
  readOnly: boolean
  onSave: (input: { title: string; description: string; allowMultiple: boolean; maxChoices: number }) => Promise<void>
}) {
  const [title, setTitle] = useState(poll.title)
  const [description, setDescription] = useState(poll.description)
  const [allowMultiple, setAllowMultiple] = useState(poll.allowMultiple)
  const [maxChoices, setMaxChoices] = useState(poll.allowMultiple ? poll.maxChoices : 2)

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!title.trim()) return
    await onSave({ title, description, allowMultiple, maxChoices })
  }

  return (
    <form className="voting-form" onSubmit={(event) => void submit(event)}>
      <label htmlFor="poll-edit-title">投票标题</label>
      <input
        disabled={readOnly || busy}
        id="poll-edit-title"
        maxLength={80}
        onChange={(event) => setTitle(event.target.value)}
        required
        value={title}
      />
      <label htmlFor="poll-edit-description">投票说明（选填）</label>
      <textarea
        disabled={readOnly || busy}
        id="poll-edit-description"
        maxLength={400}
        onChange={(event) => setDescription(event.target.value)}
        placeholder="补充活动时间范围、预算建议或投票规则"
        rows={2}
        value={description}
      />
      <div className="voting-rule-row">
        <label className="voting-checkbox">
          <input
            checked={allowMultiple}
            disabled={readOnly || busy}
            onChange={(event) => setAllowMultiple(event.target.checked)}
            type="checkbox"
          />
          允许多选
        </label>
        {allowMultiple && (
          <label className="voting-max-field">
            最多可选
            <input
              disabled={readOnly || busy}
              max={20}
              min={2}
              onChange={(event) => setMaxChoices(Math.max(2, Math.min(20, Number(event.target.value) || 2)))}
              type="number"
              value={maxChoices}
            />
            项
          </label>
        )}
      </div>
      <div className="voting-form-actions">
        <button className="button button-outline" disabled={readOnly || busy} type="submit">保存投票配置</button>
      </div>
    </form>
  )
}

function DraftOptionRow({
  option,
  busy,
  readOnly,
  onSave,
  onDelete,
}: {
  option: ActivityPollOption
  busy: boolean
  readOnly: boolean
  onSave: (optionId: string, title: string, description: string) => Promise<void>
  onDelete: (optionId: string, title: string) => Promise<void>
}) {
  const [editing, setEditing] = useState(false)
  const [title, setTitle] = useState(option.title)
  const [description, setDescription] = useState(option.description)

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!title.trim()) return
    await onSave(option.id, title, description)
    setEditing(false)
  }

  if (editing) {
    return (
      <form className="voting-option-card is-editing" onSubmit={(event) => void submit(event)}>
        <input
          disabled={readOnly || busy}
          maxLength={80}
          onChange={(event) => setTitle(event.target.value)}
          placeholder="活动名称"
          required
          value={title}
        />
        <input
          disabled={readOnly || busy}
          maxLength={240}
          onChange={(event) => setDescription(event.target.value)}
          placeholder="备注（时间/地点/预算，选填）"
          value={description}
        />
        <div className="voting-inline-actions">
          <button className="button button-primary" disabled={readOnly || busy} type="submit">保存</button>
          <button
            className="button button-outline"
            onClick={() => {
              setTitle(option.title)
              setDescription(option.description)
              setEditing(false)
            }}
            type="button"
          >
            取消
          </button>
        </div>
      </form>
    )
  }

  return (
    <div className="voting-option-card">
      <div className="voting-option-copy">
        <strong>{option.title}</strong>
        {option.description && <p>{option.description}</p>}
      </div>
      <div className="voting-inline-actions">
        <button
          className="text-button"
          disabled={readOnly || busy}
          onClick={() => {
            setTitle(option.title)
            setDescription(option.description)
            setEditing(true)
          }}
          type="button"
        >
          编辑
        </button>
        <button
          className="text-button danger-text"
          disabled={readOnly || busy}
          onClick={() => void onDelete(option.id, option.title)}
          type="button"
        >
          删除
        </button>
      </div>
    </div>
  )
}

export default function VotingPage({
  user,
  holderMemberId,
  online,
  onConvertToParty,
  onOpenParties,
}: {
  user: AuthProfile
  holderMemberId: string | null
  online: boolean
  onConvertToParty: (title: string, date: string) => Promise<string | undefined>
  onOpenParties: () => void
}) {
  const [linkedMemberId, setLinkedMemberId] = useState<string | null>(null)
  const isCurrentHolder = holderMemberId !== null && linkedMemberId === holderMemberId
  const [polls, setPolls] = useState<ActivityPoll[]>([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [syncStatus, setSyncStatus] = useState<VotingSyncStatus>('connecting')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const [showCreateForm, setShowCreateForm] = useState(false)
  const [newTitle, setNewTitle] = useState('')
  const [newDescription, setNewDescription] = useState('')
  const [newAllowMultiple, setNewAllowMultiple] = useState(false)
  const [newMaxChoices, setNewMaxChoices] = useState(2)

  const [newOptionTitle, setNewOptionTitle] = useState('')
  const [newOptionDescription, setNewOptionDescription] = useState('')

  const [voteDrafts, setVoteDrafts] = useState<Record<string, string[]>>({})
  const [convertDates, setConvertDates] = useState<Record<string, string>>({})
  const [convertChoices, setConvertChoices] = useState<Record<string, string>>({})

  const loadingRef = useRef(false)
  const pendingRefreshRef = useRef(false)
  const readOnly = !online

  useEffect(() => {
    let active = true
    const refreshMemberLink = () => {
      void getMyLinkedMemberId(user.userId)
        .then((memberId) => {
          if (active) setLinkedMemberId(memberId)
        })
        .catch((cause: unknown) => {
          if (active) setError(translateVotingError(cause))
        })
    }
    refreshMemberLink()
    const channel = subscribeToMemberAccountLinks(refreshMemberLink)
    return () => {
      active = false
      void removeMemberAccountLinksChannel(channel).catch((cause: unknown) => {
        console.error('关闭成员账号绑定实时频道失败。', cause)
      })
    }
  }, [user.userId])

  const refreshPolls = useCallback(async (preferredId?: string) => {
    if (loadingRef.current) {
      pendingRefreshRef.current = true
      return
    }
    loadingRef.current = true
    let nextPreferred = preferredId
    try {
      do {
        pendingRefreshRef.current = false
        const next = await loadActivityPolls()
        setPolls(next)
        if (nextPreferred) {
          setSelectedId(nextPreferred)
          nextPreferred = undefined
        }
      } while (pendingRefreshRef.current)
    } catch (cause: unknown) {
      setError(translateVotingError(cause))
    } finally {
      loadingRef.current = false
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    let active = true
    loadingRef.current = true
    void loadActivityPolls()
      .then((next) => {
        if (active) setPolls(next)
      })
      .catch((cause: unknown) => {
        if (active) setError(translateVotingError(cause))
      })
      .finally(() => {
        loadingRef.current = false
        if (active) setLoading(false)
        if (active && pendingRefreshRef.current) {
          pendingRefreshRef.current = false
          void refreshPolls()
        }
      })
    const channel = subscribeToActivityPolls(() => {
      if (active) void refreshPolls()
    }, (status) => {
      if (active) setSyncStatus(status)
    })
    return () => {
      active = false
      void removeVotingChannel(channel).catch((cause: unknown) => {
        console.error('关闭活动投票实时频道失败。', cause)
      })
    }
  }, [isCurrentHolder, refreshPolls])

  const visiblePolls = isCurrentHolder ? polls : polls.filter((poll) => poll.status !== 'draft')
  const selectedPoll = visiblePolls.find((item) => item.id === selectedId) ?? visiblePolls[0] ?? null
  const summary = useMemo(
    () => (selectedPoll ? tallyPoll(selectedPoll, user.userId) : null),
    [selectedPoll, user.userId],
  )

  const runMutation = async <T,>(action: () => Promise<T>, message?: string): Promise<T | undefined> => {
    setError('')
    setNotice('')
    if (readOnly) {
      setError('当前处于离线或同步异常状态，请恢复连接后再操作。')
      return undefined
    }
    setBusy(true)
    try {
      const result = await action()
      if (message) setNotice(message)
      return result
    } catch (cause: unknown) {
      setError(translateVotingError(cause))
      return undefined
    } finally {
      setBusy(false)
    }
  }

  const handleCreatePoll = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!newTitle.trim()) return
    const createdId = await runMutation(
      () => createActivityPoll({
        title: newTitle,
        description: newDescription,
        allowMultiple: newAllowMultiple,
        maxChoices: newMaxChoices,
      }),
      '活动投票草稿已创建，请登记候选项后开放投票。',
    )
    if (!createdId) return
    setNewTitle('')
    setNewDescription('')
    setNewAllowMultiple(false)
    setNewMaxChoices(2)
    setShowCreateForm(false)
    await refreshPolls(createdId)
  }

  const handleAddOption = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!selectedPoll || !newOptionTitle.trim()) return
    const ok = await runMutation(
      () => addActivityPollOption(selectedPoll.id, newOptionTitle, newOptionDescription),
      '候选活动已登记。',
    )
    if (!ok) return
    setNewOptionTitle('')
    setNewOptionDescription('')
    await refreshPolls(selectedPoll.id)
  }

  const handleStatusChange = async (poll: ActivityPoll, nextStatus: PollStatus) => {
    if (nextStatus === 'closed' && !window.confirm(`确定结束「${poll.title}」投票并公布结果吗？`)) return
    const ok = await runMutation(async () => {
      await setActivityPollStatus(poll.id, nextStatus)
      return true
    }, nextStatus === 'open' ? '投票已开放，所有登录成员现在可以投票。' : '投票已结束，结果已锁定公示。')
    if (ok) await refreshPolls(poll.id)
  }

  const handleDeletePoll = async (poll: ActivityPoll) => {
    if (!window.confirm(`确定删除投票「${poll.title}」及其全部候选项和选票吗？此操作无法撤销。`)) return
    const ok = await runMutation(async () => {
      await deleteActivityPoll(poll.id)
      return true
    }, '投票已删除。')
    if (!ok) return
    setVoteDrafts((prev) => {
      const next = { ...prev }
      delete next[poll.id]
      return next
    })
    setSelectedId(null)
    await refreshPolls()
  }

  const toggleDraftOption = (poll: ActivityPoll, optionId: string, currentSelection: string[]) => {
    if (poll.status !== 'open' || readOnly || busy) return
    let next: string[]
    if (!poll.allowMultiple) {
      next = [optionId]
    } else if (currentSelection.includes(optionId)) {
      next = currentSelection.filter((id) => id !== optionId)
    } else if (currentSelection.length < poll.maxChoices) {
      next = [...currentSelection, optionId]
    } else {
      return
    }
    setVoteDrafts((prev) => ({ ...prev, [poll.id]: next }))
  }

  const handleSubmitVote = async (poll: ActivityPoll, selection: string[]) => {
    const ok = await runMutation(async () => {
      await castActivityVote(poll, selection)
      return true
    }, selection.length === 0 ? '已撤回本轮投票。' : '投票已提交。')
    if (!ok) return
    setVoteDrafts((prev) => {
      const next = { ...prev }
      delete next[poll.id]
      return next
    })
    await refreshPolls(poll.id)
  }

  const handleConvertToParty = async (poll: ActivityPoll, optionTitle: string, date: string) => {
    if (!date) {
      setError('请选择计划举办日期。')
      return
    }
    await runMutation(async () => {
      const partyId = await onConvertToParty(optionTitle, date)
      if (!partyId) throw new Error('未能创建派对活动，请检查云端连接后重试。')
      await linkActivityPollParty(poll.id, partyId)
      await refreshPolls(poll.id)
    }, `已将「${optionTitle}」创建为派对活动。`)
  }

  const draftSelection = selectedPoll && summary
    ? (voteDrafts[selectedPoll.id] ?? summary.myOptionIds)
    : []
  const hasUnsavedVote = selectedPoll && summary
    ? !sameSelection(draftSelection, summary.myOptionIds)
    : false
  const winnerChoices = summary?.winners ?? []
  const selectedConvertOptionId = selectedPoll
    ? (convertChoices[selectedPoll.id] ?? winnerChoices[0]?.option.id ?? '')
    : ''
  const selectedConvertDate = selectedPoll
    ? (convertDates[selectedPoll.id] ?? formatTodayLocal())
    : formatTodayLocal()

  return (
    <>
      <header className="page-heading">
        <div>
          <p className="eyebrow">ACTIVITY POLLS · {syncStatus === 'connected' ? 'REALTIME' : syncStatus === 'offline' ? 'OFFLINE' : 'SYNCING'}</p>
          <h1>活动投票</h1>
          <p className="page-description">由当前持杖人登记候选活动并开放投票，全员共同决定下一场相聚。</p>
        </div>
        {isCurrentHolder && (
          <button
            className="button button-primary"
            disabled={readOnly}
            onClick={() => setShowCreateForm((open) => !open)}
            type="button"
          >
            {showCreateForm ? '收起表单' : '＋ 新建投票'}
          </button>
        )}
      </header>

      {error && <div className="feedback error" role="alert">{error}<button aria-label="关闭错误提示" onClick={() => setError('')} type="button">×</button></div>}
      {notice && <div className="feedback success" role="status">{notice}<button aria-label="关闭提示" onClick={() => setNotice('')} type="button">×</button></div>}
      {readOnly && <div className="voting-readonly-banner">当前离线或同步中断，活动投票暂为只读。</div>}
      {!isCurrentHolder && holderMemberId && (
        <div className="voting-readonly-banner">仅当前持杖人可管理活动投票。若当前持杖人尚未关联登录账号，请管理员在“设置 → 账号与角色管理”中完成绑定。</div>
      )}

      {isCurrentHolder && showCreateForm && (
        <section className="panel voting-create-panel">
          <div className="table-heading">
            <div>
              <p className="eyebrow">NEW DRAFT POLL</p>
              <h3>新建活动投票</h3>
            </div>
            <span className="panel-symbol">☑</span>
          </div>
          <form className="voting-form" onSubmit={(event) => void handleCreatePoll(event)}>
            <label htmlFor="new-poll-title">投票标题</label>
            <input
              disabled={readOnly || busy}
              id="new-poll-title"
              maxLength={80}
              onChange={(event) => setNewTitle(event.target.value)}
              placeholder="例如：元旦聚会去哪玩？"
              required
              value={newTitle}
            />
            <label htmlFor="new-poll-desc">投票说明（选填）</label>
            <textarea
              disabled={readOnly || busy}
              id="new-poll-desc"
              maxLength={400}
              onChange={(event) => setNewDescription(event.target.value)}
              placeholder="时间窗口、预算范围或其他提示"
              rows={2}
              value={newDescription}
            />
            <div className="voting-rule-row">
              <label className="voting-checkbox">
                <input
                  checked={newAllowMultiple}
                  disabled={readOnly || busy}
                  onChange={(event) => setNewAllowMultiple(event.target.checked)}
                  type="checkbox"
                />
                允许多选
              </label>
              {newAllowMultiple && (
                <label className="voting-max-field">
                  最多可选
                  <input
                    disabled={readOnly || busy}
                    max={20}
                    min={2}
                    onChange={(event) => setNewMaxChoices(Math.max(2, Math.min(20, Number(event.target.value) || 2)))}
                    type="number"
                    value={newMaxChoices}
                  />
                  项
                </label>
              )}
            </div>
            <div className="voting-form-actions">
              <button className="button button-primary" disabled={readOnly || busy} type="submit">创建草稿</button>
              <button className="button button-outline" onClick={() => setShowCreateForm(false)} type="button">取消</button>
            </div>
          </form>
        </section>
      )}

      {loading ? (
        <section className="panel voting-empty">
          <strong>正在加载活动投票…</strong>
        </section>
      ) : (
        <div className="event-layout">
          <section className="panel event-list-panel">
            <div className="panel-heading">
              <h3>投票列表</h3>
              <span className="status-pill">{visiblePolls.length} 场</span>
            </div>
            {visiblePolls.length === 0 ? (
              <div className="voting-list-empty">
                <strong>暂无活动投票</strong>
                <p>{isCurrentHolder ? '点击右上角「新建投票」，先登记候选项再开放投票。' : '当前持杖人开放投票后，这里会实时显示。'}</p>
              </div>
            ) : (
              <div className="event-list">
                {visiblePolls.map((poll) => {
                  const voterCount = new Set(poll.votes.map((vote) => vote.userId)).size
                  return (
                    <button
                      className={`voting-list-item ${selectedPoll?.id === poll.id ? 'selected' : ''}`}
                      key={poll.id}
                      onClick={() => setSelectedId(poll.id)}
                      type="button"
                    >
                      <span className="voting-list-top">
                        <span className={`poll-status-badge status-${poll.status}`}>{statusLabel[poll.status]}</span>
                        <small>{poll.allowMultiple ? `多选≤${poll.maxChoices}` : '单选'}</small>
                      </span>
                      <strong>{poll.title}</strong>
                      <span className="voting-list-meta">
                        {poll.options.length} 个候选 · {voterCount} 人已投
                      </span>
                    </button>
                  )
                })}
              </div>
            )}
          </section>

          <section className="panel event-detail-panel">
            {!selectedPoll || !summary ? (
              <div className="large-empty event-no-selection">
                <span className="empty-emblem">☑</span>
                <strong>尚未选择投票</strong>
                <p>{isCurrentHolder ? '创建一个活动投票草稿，登记候选活动后即可向全体成员开放。' : '等待当前持杖人发起并开放下一轮活动投票。'}</p>
              </div>
            ) : (
              <>
                <div className="voting-detail-head">
                  <div>
                    <div className="voting-detail-badges">
                      <span className={`poll-status-badge status-${selectedPoll.status}`}>{statusLabel[selectedPoll.status]}</span>
                      <span className="poll-rule-badge">{selectedPoll.allowMultiple ? `多选 · 最多 ${selectedPoll.maxChoices} 项` : '单选 · 限 1 项'}</span>
                    </div>
                    <h2>{selectedPoll.title}</h2>
                    {selectedPoll.description && <p className="voting-detail-desc">{selectedPoll.description}</p>}
                    <p className="voting-detail-meta">
                      发起人：{selectedPoll.creatorName} · 已参与 {summary.totalVoters} 人 · 累计 {summary.totalBallots} 票
                    </p>
                  </div>
                  {isCurrentHolder && (
                    <div className="voting-head-actions">
                      {selectedPoll.status === 'draft' && (
                        <button
                          className="button button-primary"
                          disabled={readOnly || busy || !canOpenPoll(selectedPoll)}
                          onClick={() => void handleStatusChange(selectedPoll, 'open')}
                          type="button"
                        >
                          开放投票
                        </button>
                      )}
                      {selectedPoll.status === 'open' && (
                        <button
                          className="button button-outline"
                          disabled={readOnly || busy}
                          onClick={() => void handleStatusChange(selectedPoll, 'closed')}
                          type="button"
                        >
                          结束投票
                        </button>
                      )}
                      {selectedPoll.status === 'closed' && (
                        <button
                          className="button button-outline"
                          disabled={readOnly || busy}
                          onClick={() => void handleStatusChange(selectedPoll, 'open')}
                          type="button"
                        >
                          重新开放
                        </button>
                      )}
                      <button
                        className="button button-quiet danger-action"
                        disabled={readOnly || busy}
                        onClick={() => void handleDeletePoll(selectedPoll)}
                        type="button"
                      >
                        删除
                      </button>
                    </div>
                  )}
                </div>

                {selectedPoll.status === 'draft' && isCurrentHolder && (
                  <div className="voting-section-stack">
                    {!canOpenPoll(selectedPoll) && (
                      <p className="voting-hint">至少登记 2 个候选项后才能开放投票（普通成员暂时看不到草稿）。</p>
                    )}

                    <div className="voting-subsection">
                      <div className="table-heading">
                        <div>
                          <p className="eyebrow">CANDIDATE ACTIVITIES</p>
                          <h3>登记候选活动（{selectedPoll.options.length}）</h3>
                        </div>
                      </div>
                      <form className="voting-option-add" onSubmit={(event) => void handleAddOption(event)}>
                        <input
                          aria-label="候选活动名称"
                          disabled={readOnly || busy}
                          maxLength={80}
                          onChange={(event) => setNewOptionTitle(event.target.value)}
                          placeholder="活动名称（如：桌游馆狼人杀）"
                          required
                          value={newOptionTitle}
                        />
                        <input
                          aria-label="候选活动备注"
                          disabled={readOnly || busy}
                          maxLength={240}
                          onChange={(event) => setNewOptionDescription(event.target.value)}
                          placeholder="备注：时间、地点或预算（选填）"
                          value={newOptionDescription}
                        />
                        <button className="button button-primary" disabled={readOnly || busy} type="submit">＋ 添加</button>
                      </form>
                      <div className="voting-options-list">
                        {selectedPoll.options.length === 0 ? (
                          <p className="voting-hint">还没有登记候选项，先在上方添加至少 2 个候选活动。</p>
                        ) : (
                          selectedPoll.options.map((option) => (
                            <DraftOptionRow
                              busy={busy}
                              key={`${option.id}:${option.title}:${option.description}`}
                              onDelete={async (optionId, title) => {
                                if (!window.confirm(`确定删除候选项「${title}」吗？`)) return
                                const ok = await runMutation(async () => {
                                  await deleteActivityPollOption(optionId)
                                  return true
                                }, '候选项已删除。')
                                if (ok) await refreshPolls(selectedPoll.id)
                              }}
                              onSave={async (optionId, title, description) => {
                                const ok = await runMutation(async () => {
                                  await updateActivityPollOption(optionId, title, description)
                                  return true
                                }, '候选项已更新。')
                                if (ok) await refreshPolls(selectedPoll.id)
                              }}
                              option={option}
                              readOnly={readOnly}
                            />
                          ))
                        )}
                      </div>
                    </div>

                    <div className="voting-subsection">
                      <div className="table-heading">
                        <div>
                          <p className="eyebrow">POLL SETTINGS</p>
                          <h3>投票配置</h3>
                        </div>
                      </div>
                      <PollConfigForm
                        busy={busy}
                        key={`${selectedPoll.id}:${selectedPoll.title}:${selectedPoll.description}:${selectedPoll.allowMultiple}:${selectedPoll.maxChoices}`}
                        onSave={async (input) => {
                          const ok = await runMutation(async () => {
                            await updateActivityPoll({ pollId: selectedPoll.id, ...input })
                            return true
                          }, '投票配置已保存。')
                          if (ok) await refreshPolls(selectedPoll.id)
                        }}
                        poll={selectedPoll}
                        readOnly={readOnly}
                      />
                    </div>
                  </div>
                )}

                {selectedPoll.status === 'open' && (
                  <div className="voting-section-stack">
                    <div className="voting-ballot-list">
                      {selectedPoll.options.map((option) => {
                        const tally = summary.tallies.find((item) => item.option.id === option.id)
                        const count = tally?.count ?? 0
                        const percentage = tally?.percentage ?? 0
                        const voters = tally?.voters ?? []
                        const checked = draftSelection.includes(option.id)
                        const limitReached = selectedPoll.allowMultiple
                          && !checked
                          && draftSelection.length >= selectedPoll.maxChoices
                        return (
                          <label
                            className={`voting-choice-card ${checked ? 'is-selected' : ''} ${limitReached ? 'is-disabled' : ''}`}
                            key={option.id}
                          >
                            <div className="voting-choice-top">
                              <input
                                checked={checked}
                                disabled={readOnly || busy || limitReached}
                                name={`poll-${selectedPoll.id}`}
                                onChange={() => toggleDraftOption(selectedPoll, option.id, draftSelection)}
                                type={selectedPoll.allowMultiple ? 'checkbox' : 'radio'}
                              />
                              <div className="voting-choice-copy">
                                <strong>{option.title}</strong>
                                {option.description && <p>{option.description}</p>}
                              </div>
                              <span className="voting-choice-score">
                                <b>{count}</b> 票 · {percentage}%
                              </span>
                            </div>
                            <div className="voting-bar-track" aria-hidden="true">
                              <span className="voting-bar-fill" style={{ width: `${percentage}%` }} />
                            </div>
                            {voters.length > 0 && (
                              <div className="voting-voters">
                                {voters.map((name, index) => <span key={`${option.id}-${index}`}>{name}</span>)}
                              </div>
                            )}
                          </label>
                        )
                      })}
                    </div>

                    <div className="voting-submit-bar">
                      <span className="voting-selection-hint">
                        已选 {draftSelection.length} / {selectedPoll.allowMultiple ? selectedPoll.maxChoices : 1} 项
                        {hasUnsavedVote ? ' · 有未提交更改' : summary.myOptionIds.length > 0 ? ' · 已记录你的选票' : ' · 尚未投票'}
                      </span>
                      <div className="voting-inline-actions">
                        {summary.myOptionIds.length > 0 && (
                          <button
                            className="button button-outline"
                            disabled={readOnly || busy}
                            onClick={() => void handleSubmitVote(selectedPoll, [])}
                            type="button"
                          >
                            撤回投票
                          </button>
                        )}
                        <button
                          className="button button-primary"
                          disabled={readOnly || busy || (!hasUnsavedVote && summary.myOptionIds.length > 0) || draftSelection.length === 0}
                          onClick={() => void handleSubmitVote(selectedPoll, draftSelection)}
                          type="button"
                        >
                          {summary.myOptionIds.length > 0 ? '更新投票' : '提交投票'}
                        </button>
                      </div>
                    </div>
                  </div>
                )}

                {selectedPoll.status === 'closed' && (
                  <div className="voting-section-stack">
                    {winnerChoices.length > 0 ? (
                      <div className="voting-winner-card">
                        <p className="eyebrow">{winnerChoices.length > 1 ? 'TIE RESULT · 并列胜出' : 'WINNING ACTIVITY · 胜出活动'}</p>
                        <h3>{winnerChoices.map((item) => item.option.title).join(' / ')}</h3>
                        <p>最高得票 {winnerChoices[0].count} 票（参与率 {winnerChoices[0].percentage}%）</p>
                      </div>
                    ) : (
                      <div className="voting-winner-card is-empty">
                        <p className="eyebrow">NO VOTES</p>
                        <h3>本轮投票暂无有效选票</h3>
                      </div>
                    )}

                    {isCurrentHolder && (
                      <div className="voting-convert-box">
                        {selectedPoll.linkedPartyId ? (
                          <div className="voting-linked-row">
                            <span>✦ 已将该投票结果创建为派对活动。</span>
                            <button className="button button-outline" onClick={onOpenParties} type="button">前往派对页 →</button>
                          </div>
                        ) : winnerChoices.length > 0 ? (
                          <div className="voting-convert-form">
                            {winnerChoices.length > 1 && (
                              <label>
                                选择要立项的平票项
                                <select
                                  disabled={readOnly || busy}
                                  onChange={(event) => setConvertChoices((prev) => ({ ...prev, [selectedPoll.id]: event.target.value }))}
                                  value={selectedConvertOptionId}
                                >
                                  {winnerChoices.map((item) => (
                                    <option key={item.option.id} value={item.option.id}>{item.option.title}</option>
                                  ))}
                                </select>
                              </label>
                            )}
                            <label>
                              计划举办日期
                              <input
                                disabled={readOnly || busy}
                                onChange={(event) => setConvertDates((prev) => ({ ...prev, [selectedPoll.id]: event.target.value }))}
                                type="date"
                                value={selectedConvertDate}
                              />
                            </label>
                            <button
                              className="button button-primary"
                              disabled={readOnly || busy}
                              onClick={() => {
                                const target = winnerChoices.find((item) => item.option.id === selectedConvertOptionId) ?? winnerChoices[0]
                                if (target) void handleConvertToParty(selectedPoll, target.option.title, selectedConvertDate)
                              }}
                              type="button"
                            >
                              将胜出活动转为派对
                            </button>
                          </div>
                        ) : null}
                      </div>
                    )}

                    {!isCurrentHolder && selectedPoll.linkedPartyId && (
                      <div className="voting-linked-row">
                        <span>✦ 持杖人已将该结果创建为派对活动。</span>
                        <button className="button button-outline" onClick={onOpenParties} type="button">查看派对 →</button>
                      </div>
                    )}

                    <div className="voting-results-list">
                      {summary.tallies.map((tally, index) => (
                        <div className={`voting-result-card ${tally.isWinner ? 'is-winner' : ''}`} key={tally.option.id}>
                          <div className="voting-choice-top">
                            <span className="voting-rank">#{String(index + 1).padStart(2, '0')}</span>
                            <div className="voting-choice-copy">
                              <strong>
                                {tally.option.title}
                                {tally.isWinner && <span className="voting-winner-tag">胜出</span>}
                              </strong>
                              {tally.option.description && <p>{tally.option.description}</p>}
                            </div>
                            <span className="voting-choice-score">
                              <b>{tally.count}</b> 票 · {tally.percentage}%
                            </span>
                          </div>
                          <div className="voting-bar-track" aria-hidden="true">
                            <span className="voting-bar-fill" style={{ width: `${tally.percentage}%` }} />
                          </div>
                          {tally.voters.length > 0 && (
                            <div className="voting-voters">
                              {tally.voters.map((name, voteIndex) => <span key={`${tally.option.id}-r-${voteIndex}`}>{name}</span>)}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </>
            )}
          </section>
        </div>
      )}
    </>
  )
}
