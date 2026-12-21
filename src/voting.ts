import type { RealtimeChannel } from '@supabase/supabase-js'
import { getSupabaseClient } from './supabaseClient'

export type PollStatus = 'draft' | 'open' | 'closed'

export type VotingSyncStatus = 'connecting' | 'connected' | 'offline'

export interface ActivityPollOption {
  id: string
  pollId: string
  title: string
  description: string
  sortOrder: number
  createdAt: string
}

export interface ActivityPollVote {
  pollId: string
  optionId: string
  userId: string
  voterName: string
  createdAt: string
}

export interface ActivityPoll {
  id: string
  title: string
  description: string
  status: PollStatus
  allowMultiple: boolean
  maxChoices: number
  createdBy: string
  creatorName: string
  openedAt: string | null
  closedAt: string | null
  linkedPartyId: string | null
  createdAt: string
  updatedAt: string
  options: ActivityPollOption[]
  votes: ActivityPollVote[]
}

export interface PollOptionTally {
  option: ActivityPollOption
  count: number
  percentage: number
  voters: string[]
  isWinner: boolean
}

export interface PollSummary {
  totalVoters: number
  totalBallots: number
  myOptionIds: string[]
  tallies: PollOptionTally[]
  winners: PollOptionTally[]
}

interface PollRow {
  id: string
  title: string
  description: string
  status: PollStatus
  allow_multiple: boolean
  max_choices: number
  created_by: string
  opened_at: string | null
  closed_at: string | null
  linked_party_id: string | null
  created_at: string
  updated_at: string
}

interface PollOptionRow {
  id: string
  poll_id: string
  title: string
  description: string
  sort_order: number
  created_at: string
}

interface PollVoteRow {
  poll_id: string
  option_id: string
  user_id: string
  created_at: string
}

interface ProfileNameRow {
  user_id: string
  username: string
  display_name: string
}

const statusOrder: Record<PollStatus, number> = {
  open: 0,
  draft: 1,
  closed: 2,
}

export function canOpenPoll(poll: Pick<ActivityPoll, 'status' | 'options'>): boolean {
  return poll.status === 'draft' && poll.options.length >= 2
}

export function validateVoteSelection(
  poll: Pick<ActivityPoll, 'status' | 'allowMultiple' | 'maxChoices' | 'options'>,
  optionIds: string[],
): string | null {
  if (poll.status !== 'open') return '当前投票未在开放状态，暂时无法投票。'
  const uniqueIds = [...new Set(optionIds)]
  const maxAllowed = poll.allowMultiple ? poll.maxChoices : 1
  if (uniqueIds.length > maxAllowed) {
    return maxAllowed === 1
      ? '本轮投票为单选，最多只能选择 1 个活动。'
      : `本轮投票最多只能选择 ${maxAllowed} 个活动。`
  }
  const validIds = new Set(poll.options.map((option) => option.id))
  for (const id of uniqueIds) {
    if (!validIds.has(id)) return '包含无效或已删除的候选项，请刷新后重新选择。'
  }
  return null
}

export function tallyPoll(poll: ActivityPoll, currentUserId: string): PollSummary {
  const uniqueVoters = new Set<string>()
  const myOptionIds: string[] = []
  const votesByOption = new Map<string, string[]>()

  for (const option of poll.options) {
    votesByOption.set(option.id, [])
  }

  for (const vote of poll.votes) {
    const voters = votesByOption.get(vote.optionId)
    if (!voters) continue
    uniqueVoters.add(vote.userId)
    voters.push(vote.voterName)
    if (vote.userId === currentUserId && !myOptionIds.includes(vote.optionId)) {
      myOptionIds.push(vote.optionId)
    }
  }

  const totalVoters = uniqueVoters.size
  let totalBallots = 0
  let maxCount = 0

  const rawTallies = poll.options.map((option) => {
    const voters = votesByOption.get(option.id) ?? []
    const count = voters.length
    totalBallots += count
    if (count > maxCount) maxCount = count
    const percentage = totalVoters > 0 ? Math.round((count / totalVoters) * 100) : 0
    return { option, count, percentage, voters }
  })

  const sortedTallies: PollOptionTally[] = rawTallies
    .map((item) => ({
      ...item,
      isWinner: maxCount > 0 && item.count === maxCount,
    }))
    .sort((a, b) => b.count - a.count || a.option.sortOrder - b.option.sortOrder)

  const winners = sortedTallies.filter((item) => item.isWinner)
  return { totalVoters, totalBallots, myOptionIds, tallies: sortedTallies, winners }
}

export function translateVotingError(cause: unknown): string {
  const message = cause instanceof Error
    ? cause.message
    : typeof cause === 'object' && cause !== null && 'message' in cause && typeof cause.message === 'string'
      ? cause.message
      : ''
  const lower = message.toLowerCase()
  if (lower.includes('auth_required') || lower.includes('jwt expired') || lower.includes('invalid jwt')) {
    return '登录状态已失效，请重新登录。'
  }
  if (lower.includes('holder_required')) return '仅当前持杖人可管理活动投票。'
  if (lower.includes('poll_not_found')) return '未找到该投票，可能已被删除。'
  if (lower.includes('option_not_found')) return '未找到该候选项，请刷新后重试。'
  if (lower.includes('poll_not_draft')) return '投票已开放或已结束，不能再修改配置或候选项。'
  if (lower.includes('poll_not_open')) return '当前投票未在开放状态，暂时无法投票。'
  if (lower.includes('poll_not_closed')) return '请先结束投票，再将胜出活动转为派对。'
  if (lower.includes('need_at_least_two_options')) return '至少登记 2 个候选项后才能开放投票。'
  if (lower.includes('too_many_choices')) return '选择的候选项超过了本次投票的上限。'
  if (lower.includes('invalid_option_title')) return '活动名称需为 1 到 80 个字符。'
  if (lower.includes('invalid_option_description')) return '活动备注最多 240 个字符。'
  if (lower.includes('invalid_option')) return '包含无效或已删除的候选项，请刷新后重新选择。'
  if (lower.includes('invalid_status_transition')) return '当前状态不支持该切换操作。'
  if (lower.includes('invalid_poll_title')) return '投票标题需为 1 到 80 个字符。'
  if (lower.includes('invalid_poll_description')) return '投票说明最多 400 个字符。'
  if (lower.includes('invalid_max_choices')) return '可选数量需在 1 到 20 之间。'
  if (lower.includes('invalid_party_id')) return '关联的派对 ID 无效。'
  return message || '投票操作失败，请稍后重试。'
}

export async function loadActivityPolls(): Promise<ActivityPoll[]> {
  const api = getSupabaseClient()
  const [pollsRes, optionsRes, votesRes, profilesRes] = await Promise.all([
    api
      .from('activity_polls')
      .select('id, title, description, status, allow_multiple, max_choices, created_by, opened_at, closed_at, linked_party_id, created_at, updated_at'),
    api
      .from('activity_poll_options')
      .select('id, poll_id, title, description, sort_order, created_at')
      .order('sort_order', { ascending: true })
      .order('created_at', { ascending: true }),
    api
      .from('activity_poll_votes')
      .select('poll_id, option_id, user_id, created_at'),
    api
      .from('profiles')
      .select('user_id, username, display_name'),
  ])

  if (pollsRes.error) throw new Error(translateVotingError(pollsRes.error))
  if (optionsRes.error) throw new Error(translateVotingError(optionsRes.error))
  if (votesRes.error) throw new Error(translateVotingError(votesRes.error))
  if (profilesRes.error) throw new Error(translateVotingError(profilesRes.error))

  const nameMap = new Map<string, string>()
  for (const profile of profilesRes.data as ProfileNameRow[]) {
    nameMap.set(profile.user_id, profile.display_name || profile.username)
  }

  const optionsByPoll = new Map<string, ActivityPollOption[]>()
  for (const row of optionsRes.data as PollOptionRow[]) {
    const list = optionsByPoll.get(row.poll_id) ?? []
    list.push({
      id: row.id,
      pollId: row.poll_id,
      title: row.title,
      description: row.description,
      sortOrder: row.sort_order,
      createdAt: row.created_at,
    })
    optionsByPoll.set(row.poll_id, list)
  }

  const votesByPoll = new Map<string, ActivityPollVote[]>()
  for (const row of votesRes.data as PollVoteRow[]) {
    const list = votesByPoll.get(row.poll_id) ?? []
    list.push({
      pollId: row.poll_id,
      optionId: row.option_id,
      userId: row.user_id,
      voterName: nameMap.get(row.user_id) ?? '成员',
      createdAt: row.created_at,
    })
    votesByPoll.set(row.poll_id, list)
  }

  return (pollsRes.data as PollRow[])
    .map((row) => ({
      id: row.id,
      title: row.title,
      description: row.description,
      status: row.status,
      allowMultiple: row.allow_multiple,
      maxChoices: row.max_choices,
      createdBy: row.created_by,
      creatorName: nameMap.get(row.created_by) ?? '管理员',
      openedAt: row.opened_at,
      closedAt: row.closed_at,
      linkedPartyId: row.linked_party_id,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      options: optionsByPoll.get(row.id) ?? [],
      votes: votesByPoll.get(row.id) ?? [],
    }))
    .sort((a, b) => statusOrder[a.status] - statusOrder[b.status] || b.createdAt.localeCompare(a.createdAt))
}

export async function createActivityPoll(input: {
  title: string
  description: string
  allowMultiple: boolean
  maxChoices: number
}): Promise<string> {
  const { data, error } = await getSupabaseClient().rpc('create_activity_poll', {
    p_title: input.title.trim(),
    p_description: input.description.trim(),
    p_allow_multiple: input.allowMultiple,
    p_max_choices: input.allowMultiple ? input.maxChoices : 1,
  })
  if (error) throw new Error(translateVotingError(error))
  return String(data)
}

export async function updateActivityPoll(input: {
  pollId: string
  title: string
  description: string
  allowMultiple: boolean
  maxChoices: number
}): Promise<void> {
  const { error } = await getSupabaseClient().rpc('update_activity_poll', {
    p_poll_id: input.pollId,
    p_title: input.title.trim(),
    p_description: input.description.trim(),
    p_allow_multiple: input.allowMultiple,
    p_max_choices: input.allowMultiple ? input.maxChoices : 1,
  })
  if (error) throw new Error(translateVotingError(error))
}

export async function addActivityPollOption(
  pollId: string,
  title: string,
  description: string,
): Promise<string> {
  const { data, error } = await getSupabaseClient().rpc('add_activity_poll_option', {
    p_poll_id: pollId,
    p_title: title.trim(),
    p_description: description.trim(),
  })
  if (error) throw new Error(translateVotingError(error))
  return String(data)
}

export async function updateActivityPollOption(
  optionId: string,
  title: string,
  description: string,
): Promise<void> {
  const { error } = await getSupabaseClient().rpc('update_activity_poll_option', {
    p_option_id: optionId,
    p_title: title.trim(),
    p_description: description.trim(),
  })
  if (error) throw new Error(translateVotingError(error))
}

export async function deleteActivityPollOption(optionId: string): Promise<void> {
  const { error } = await getSupabaseClient().rpc('delete_activity_poll_option', {
    p_option_id: optionId,
  })
  if (error) throw new Error(translateVotingError(error))
}

export async function setActivityPollStatus(pollId: string, status: PollStatus): Promise<void> {
  const { error } = await getSupabaseClient().rpc('set_activity_poll_status', {
    p_poll_id: pollId,
    p_status: status,
  })
  if (error) throw new Error(translateVotingError(error))
}

export async function linkActivityPollParty(pollId: string, partyId: string): Promise<void> {
  const { error } = await getSupabaseClient().rpc('link_activity_poll_party', {
    p_poll_id: pollId,
    p_party_id: partyId,
  })
  if (error) throw new Error(translateVotingError(error))
}

export async function deleteActivityPoll(pollId: string): Promise<void> {
  const { error } = await getSupabaseClient().rpc('delete_activity_poll', {
    p_poll_id: pollId,
  })
  if (error) throw new Error(translateVotingError(error))
}

export async function castActivityVote(poll: ActivityPoll, optionIds: string[]): Promise<void> {
  const validationError = validateVoteSelection(poll, optionIds)
  if (validationError) throw new Error(validationError)
  const uniqueIds = [...new Set(optionIds)]
  const { error } = await getSupabaseClient().rpc('cast_activity_vote', {
    p_poll_id: poll.id,
    p_option_ids: uniqueIds,
  })
  if (error) throw new Error(translateVotingError(error))
}

export function subscribeToActivityPolls(
  onChange: () => void,
  onStatus: (status: VotingSyncStatus) => void,
): RealtimeChannel {
  return getSupabaseClient()
    .channel('activity-polls-live')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'activity_polls' }, onChange)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'activity_poll_options' }, onChange)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'activity_poll_votes' }, onChange)
    .subscribe((status) => {
      if (status === 'SUBSCRIBED') onStatus('connected')
      else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
        onStatus('offline')
      } else {
        onStatus('connecting')
      }
    })
}

export async function removeVotingChannel(channel: RealtimeChannel): Promise<void> {
  const result = await getSupabaseClient().removeChannel(channel)
  if (result !== 'ok') throw new Error(`关闭活动投票实时频道失败：${result}`)
}
