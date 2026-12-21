import Dexie, { type Table } from 'dexie'

export interface GroupRecord {
  id: string
  groupId: string
  name: string
  currentHolderId: string | null
  createdAt: string
  dataVersion: number
  lastSnapshotId: string | null
}

export interface Member {
  id: string
  name: string
  order: number
  createdAt: string
}

export interface HandoverRecord {
  id: string
  fromMemberId: string | null
  fromName: string | null
  toMemberId: string
  toName: string
  createdAt: string
  note: string
}

export type AttendanceStatus = 'registered' | 'absent' | 'tentative' | 'attended'
export type PartyStatus = 'planned' | 'archived'

export interface PartyAttendee {
  memberId: string
  memberName: string
  status: AttendanceStatus
}

export interface LocationBallot {
  memberId: string
  rankings: string[]
}

export interface FoodOption {
  id: string
  name: string
}

export interface FoodVote {
  memberId: string
  optionId: string
}

export interface PollOption {
  id: string
  text: string
}

export interface PollBallot {
  memberId: string
  optionIds: string[]
}

export interface GeneralPoll {
  id: string
  title: string
  description: string
  options: PollOption[]
  allowMultiple: boolean
  ballots: PollBallot[]
}

export interface ExpenseAllocation {
  memberId: string
  memberName: string
  amountCents: number
}

export interface PartyExpense {
  id: string
  description: string
  amountCents: number
  createdAt: string
  payments: ExpenseAllocation[]
  shares: ExpenseAllocation[]
}

export interface SettlementTransfer {
  id: string
  fromMemberId: string
  toMemberId: string
  amountCents: number
  createdAt: string
}

export interface PartyRecord {
  id: string
  name: string
  date: string
  votingDeadline?: string | null
  status: PartyStatus
  createdAt: string
  attendees: PartyAttendee[]
  locations: string[]
  locationBallots: LocationBallot[]
  menu: FoodOption[]
  foodVotes: FoodVote[]
  polls: GeneralPoll[]
  expenses: PartyExpense[]
  transfers: SettlementTransfer[]
}

export interface AppData {
  group: GroupRecord
  members: Member[]
  handovers: HandoverRecord[]
  parties: PartyRecord[]
}

export interface BackupFile {
  format: 'chosen-staff-backup'
  schemaVersion: 2
  groupId: string
  snapshotId: string
  previousSnapshotId: string | null
  exportedAt: string
  data: AppData
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

function isDateOnly(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const parsed = new Date(`${value}T00:00:00.000Z`)
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
}

function isAllocation(value: unknown): value is ExpenseAllocation {
  return isRecord(value)
    && typeof value.memberId === 'string' && value.memberId.length > 0
    && typeof value.memberName === 'string' && value.memberName.trim().length > 0
    && Number.isSafeInteger(value.amountCents) && Number(value.amountCents) >= 0
}

function isGeneralPoll(value: unknown, attendeeIds: Set<string>): value is GeneralPoll {
  if (!isRecord(value) || typeof value.id !== 'string' || !value.id
    || typeof value.title !== 'string' || !value.title.trim()
    || typeof value.description !== 'string'
    || typeof value.allowMultiple !== 'boolean'
    || !Array.isArray(value.options) || !Array.isArray(value.ballots)) return false
  const optionIds = new Set<string>()
  for (const option of value.options) {
    if (!isRecord(option) || typeof option.id !== 'string' || !option.id
      || typeof option.text !== 'string' || !option.text.trim()
      || optionIds.has(option.id)) return false
    optionIds.add(option.id)
  }
  const ballotIds = new Set<string>()
  for (const ballot of value.ballots) {
    if (!isRecord(ballot) || typeof ballot.memberId !== 'string'
      || !attendeeIds.has(ballot.memberId) || ballotIds.has(ballot.memberId)
      || !Array.isArray(ballot.optionIds)
      || !ballot.optionIds.every((id) => typeof id === 'string' && optionIds.has(id))
      || new Set(ballot.optionIds).size !== ballot.optionIds.length
      || (!value.allowMultiple && ballot.optionIds.length > 1)) return false
    ballotIds.add(ballot.memberId)
  }
  return true
}

function isParty(value: unknown): value is PartyRecord {
  if (!isRecord(value)
    || typeof value.id !== 'string' || !value.id
    || typeof value.name !== 'string' || !value.name.trim()
    || typeof value.date !== 'string'
    || (value.votingDeadline !== undefined && value.votingDeadline !== null && !isDateOnly(value.votingDeadline))
    || (value.status !== 'planned' && value.status !== 'archived')
    || typeof value.createdAt !== 'string'
    || !Array.isArray(value.attendees)
    || !Array.isArray(value.locations)
    || !Array.isArray(value.locationBallots)
    || !Array.isArray(value.menu)
    || !Array.isArray(value.foodVotes)
    || (value.polls !== undefined && !Array.isArray(value.polls))
    || !Array.isArray(value.expenses)
    || !Array.isArray(value.transfers)) return false

  const attendees = value.attendees
  const attendeeIds = new Set<string>()
  for (const attendee of attendees) {
    if (!isRecord(attendee)
      || typeof attendee.memberId !== 'string' || !attendee.memberId
      || typeof attendee.memberName !== 'string' || !attendee.memberName.trim()
      || !['registered', 'absent', 'tentative', 'attended'].includes(String(attendee.status))
      || attendeeIds.has(attendee.memberId)) return false
    attendeeIds.add(attendee.memberId)
  }

  const locationIds = value.locations
  if (!locationIds.every((location) => typeof location === 'string' && location.trim())
    || new Set(locationIds).size !== locationIds.length) return false
  const ballotIds = new Set<string>()
  for (const ballot of value.locationBallots) {
    if (!isRecord(ballot) || typeof ballot.memberId !== 'string'
      || !attendeeIds.has(ballot.memberId) || ballotIds.has(ballot.memberId)
      || !Array.isArray(ballot.rankings)
      || !ballot.rankings.every((id) => typeof id === 'string' && locationIds.includes(id))
      || new Set(ballot.rankings).size !== ballot.rankings.length) return false
    ballotIds.add(ballot.memberId)
  }

  const menuIds = new Set<string>()
  for (const option of value.menu) {
    if (!isRecord(option) || typeof option.id !== 'string' || !option.id
      || typeof option.name !== 'string' || !option.name.trim() || menuIds.has(option.id)) return false
    menuIds.add(option.id)
  }
  const voteIds = new Set<string>()
  for (const vote of value.foodVotes) {
    if (!isRecord(vote) || typeof vote.memberId !== 'string'
      || !attendeeIds.has(vote.memberId) || voteIds.has(vote.memberId)
      || typeof vote.optionId !== 'string' || !menuIds.has(vote.optionId)) return false
    voteIds.add(vote.memberId)
  }
  if (value.polls !== undefined) {
    const pollIds = new Set<string>()
    for (const poll of value.polls) {
      if (!isGeneralPoll(poll, attendeeIds) || pollIds.has(poll.id)) return false
      pollIds.add(poll.id)
    }
  }

  const expenseIds = new Set<string>()
  for (const expense of value.expenses) {
    if (!isRecord(expense) || typeof expense.id !== 'string' || !expense.id
      || expenseIds.has(expense.id) || typeof expense.description !== 'string'
      || !expense.description.trim() || typeof expense.createdAt !== 'string'
      || !Number.isSafeInteger(expense.amountCents) || Number(expense.amountCents) <= 0
      || !Array.isArray(expense.payments) || !expense.payments.every(isAllocation)
      || !Array.isArray(expense.shares) || !expense.shares.every(isAllocation)) return false
    expenseIds.add(expense.id)
    const allocations = [...expense.payments, ...expense.shares]
    if (allocations.some((entry) => !attendeeIds.has(entry.memberId))) return false
    if (new Set(expense.payments.map((entry) => entry.memberId)).size !== expense.payments.length
      || new Set(expense.shares.map((entry) => entry.memberId)).size !== expense.shares.length
      || expense.payments.reduce((sum, entry) => sum + entry.amountCents, 0) !== expense.amountCents
      || expense.shares.reduce((sum, entry) => sum + entry.amountCents, 0) !== expense.amountCents) return false
  }

  const transferIds = new Set<string>()
  for (const transfer of value.transfers) {
    if (!isRecord(transfer) || typeof transfer.id !== 'string' || !transfer.id
      || transferIds.has(transfer.id) || typeof transfer.fromMemberId !== 'string'
      || typeof transfer.toMemberId !== 'string' || transfer.fromMemberId === transfer.toMemberId
      || !attendeeIds.has(transfer.fromMemberId) || !attendeeIds.has(transfer.toMemberId)
      || !Number.isSafeInteger(transfer.amountCents) || Number(transfer.amountCents) <= 0
      || typeof transfer.createdAt !== 'string') return false
    transferIds.add(transfer.id)
  }
  return true
}

function normalizePartyPolls(party: PartyRecord): PartyRecord {
  if (Array.isArray(party.polls)) return party
  const polls: GeneralPoll[] = party.menu.length ? [{
    id: `legacy-menu-${party.id}`,
    title: '餐饮投票',
    description: '',
    options: party.menu.map((option) => ({ id: option.id, text: option.name })),
    allowMultiple: false,
    ballots: party.foodVotes.map((vote) => ({ memberId: vote.memberId, optionIds: [vote.optionId] })),
  }] : []
  return { ...party, polls }
}

export function normalizeAppData(data: AppData): AppData {
  return { ...data, parties: data.parties.map(normalizePartyPolls) }
}

class ChosenStaffDatabase extends Dexie {
  groups!: Table<GroupRecord, string>
  members!: Table<Member, string>
  handovers!: Table<HandoverRecord, string>
  importedSnapshots!: Table<{ id: string; importedAt: string }, string>
  parties!: Table<PartyRecord, string>

  constructor() {
    super('chosen-staff')
    this.version(1).stores({
      groups: 'id',
      members: 'id, order',
      handovers: 'id, createdAt, toMemberId',
      importedSnapshots: 'id',
    })
    this.version(2).stores({
      groups: 'id',
      members: 'id, order',
      handovers: 'id, createdAt, toMemberId',
      importedSnapshots: 'id',
      parties: 'id, date, status',
    })
  }
}

const database = new ChosenStaffDatabase()
const groupKey = 'active'

export async function getAppData(): Promise<AppData> {
  const group = await database.transaction('rw', database.groups, async () => {
    const existing = await database.groups.get(groupKey)
    if (existing) return existing
    const created: GroupRecord = {
      id: groupKey,
      groupId: crypto.randomUUID(),
      name: '圆桌',
      currentHolderId: null,
      createdAt: new Date().toISOString(),
      dataVersion: 1,
      lastSnapshotId: null,
    }
    await database.groups.add(created)
    return created
  })
  const [members, handovers, parties] = await Promise.all([
    database.members.orderBy('order').toArray(),
    database.handovers.orderBy('createdAt').reverse().toArray(),
    database.parties.orderBy('date').reverse().toArray(),
  ])
  return { group, members, handovers, parties: parties.map(normalizePartyPolls) }
}

export async function createParty(
  name: string,
  date: string,
  members: Member[],
  votingDeadline?: string,
): Promise<string> {
  const trimmedName = name.trim()
  if (!trimmedName || !date) throw new Error('请填写活动名称和日期。')
  if (votingDeadline && !isDateOnly(votingDeadline)) throw new Error('投票截止日期无效。')
  const attendees: PartyAttendee[] = members.map((member) => ({
    memberId: member.id,
    memberName: member.name,
    status: 'registered',
  }))
  const party: PartyRecord = {
    id: crypto.randomUUID(),
    name: trimmedName,
    date,
    ...(votingDeadline ? { votingDeadline } : {}),
    status: 'planned',
    createdAt: new Date().toISOString(),
    attendees,
    locations: [],
    locationBallots: [],
    menu: [],
    foodVotes: [],
    polls: [],
    expenses: [],
    transfers: [],
  }
  await database.parties.add(party)
  return party.id
}

export async function updateParty(party: PartyRecord): Promise<void> {
  const normalized = normalizePartyPolls(party)
  if (!isParty(normalized)) throw new Error('活动内容无效，未保存。')
  await database.parties.put(normalized)
}

export function calculateBalances(party: PartyRecord): Map<string, number> {
  const balances = new Map(party.attendees.map((attendee) => [attendee.memberId, 0]))
  for (const expense of party.expenses) {
    for (const payment of expense.payments) {
      balances.set(payment.memberId, (balances.get(payment.memberId) ?? 0) + payment.amountCents)
    }
    for (const share of expense.shares) {
      balances.set(share.memberId, (balances.get(share.memberId) ?? 0) - share.amountCents)
    }
  }
  for (const transfer of party.transfers) {
    balances.set(transfer.fromMemberId, (balances.get(transfer.fromMemberId) ?? 0) + transfer.amountCents)
    balances.set(transfer.toMemberId, (balances.get(transfer.toMemberId) ?? 0) - transfer.amountCents)
  }
  return balances
}

export function suggestTransfers(party: PartyRecord): Array<{ fromMemberId: string; toMemberId: string; amountCents: number }> {
  const balances = calculateBalances(party)
  const debtors = [...balances].filter(([, amount]) => amount < 0).map(([id, amount]) => ({ id, amount: -amount }))
  const creditors = [...balances].filter(([, amount]) => amount > 0).map(([id, amount]) => ({ id, amount }))
  const suggestions: Array<{ fromMemberId: string; toMemberId: string; amountCents: number }> = []
  let debtorIndex = 0
  let creditorIndex = 0
  while (debtorIndex < debtors.length && creditorIndex < creditors.length) {
    const amountCents = Math.min(debtors[debtorIndex].amount, creditors[creditorIndex].amount)
    suggestions.push({
      fromMemberId: debtors[debtorIndex].id,
      toMemberId: creditors[creditorIndex].id,
      amountCents,
    })
    debtors[debtorIndex].amount -= amountCents
    creditors[creditorIndex].amount -= amountCents
    if (debtors[debtorIndex].amount === 0) debtorIndex += 1
    if (creditors[creditorIndex].amount === 0) creditorIndex += 1
  }
  return suggestions
}

export async function recordSettlement(
  partyId: string,
  fromMemberId: string,
  toMemberId: string,
  amountCents: number,
): Promise<void> {
  await database.transaction('rw', database.parties, async () => {
    const party = await database.parties.get(partyId)
    if (!party) throw new Error('找不到这场活动。')
    if (!Number.isSafeInteger(amountCents) || amountCents <= 0 || fromMemberId === toMemberId) {
      throw new Error('转账金额或成员无效。')
    }
    const suggestion = suggestTransfers(party).find(
      (entry) => entry.fromMemberId === fromMemberId && entry.toMemberId === toMemberId,
    )
    if (!suggestion || amountCents > suggestion.amountCents) {
      throw new Error('此转账超出当前应付金额，请刷新结算结果。')
    }
    const transfer: SettlementTransfer = {
      id: crypto.randomUUID(),
      fromMemberId,
      toMemberId,
      amountCents,
      createdAt: new Date().toISOString(),
    }
    await database.parties.put({ ...party, transfers: [...party.transfers, transfer] })
  })
}

export async function addMember(name: string): Promise<void> {
  await database.transaction('rw', database.groups, database.members, async () => {
    const members = await database.members.orderBy('order').toArray()
    const member: Member = {
      id: crypto.randomUUID(),
      name,
      order: members.length,
      createdAt: new Date().toISOString(),
    }
    await database.members.add(member)
    const group = await database.groups.get(groupKey)
    if (group && !group.currentHolderId) {
      await database.groups.put({ ...group, currentHolderId: member.id })
    }
  })
}

export async function updateMember(member: Member): Promise<void> {
  await database.members.put(member)
}

export async function deleteMember(memberId: string): Promise<void> {
  await database.transaction('rw', database.groups, database.members, database.handovers, async () => {
    const [group, members] = await Promise.all([
      database.groups.get(groupKey),
      database.members.orderBy('order').toArray(),
    ])
    const index = members.findIndex((member) => member.id === memberId)
    if (index < 0) throw new Error('找不到这位成员，数据可能已变化。')
    const member = members[index]
    const remaining = members.filter((candidate) => candidate.id !== memberId)
    await database.members.delete(memberId)
    await Promise.all(remaining.map((candidate, order) => database.members.update(candidate.id, { order })))

    if (group?.currentHolderId === memberId) {
      const replacement = remaining.length ? remaining[index % remaining.length] : undefined
      const now = new Date().toISOString()
      if (replacement) {
        await database.handovers.add({
          id: crypto.randomUUID(),
          fromMemberId: memberId,
          fromName: member.name,
          toMemberId: replacement.id,
          toName: replacement.name,
          createdAt: now,
          note: '因成员移出轮值名单而调整',
        })
      }
      await database.groups.put({ ...group, currentHolderId: replacement?.id ?? null })
    }
  })
}

export async function reorderMembers(memberIds: string[]): Promise<void> {
  await database.transaction('rw', database.members, async () => {
    const members = await database.members.toArray()
    if (members.length !== memberIds.length || new Set(memberIds).size !== members.length) {
      throw new Error('轮值名单已变化，请刷新后重试。')
    }
    const existingIds = new Set(members.map((member) => member.id))
    if (memberIds.some((id) => !existingIds.has(id))) {
      throw new Error('轮值名单已变化，请刷新后重试。')
    }
    await Promise.all(memberIds.map((id, order) => database.members.update(id, { order })))
  })
}

export async function recordHandover(toMemberId: string): Promise<void> {
  await database.transaction('rw', database.groups, database.members, database.handovers, async () => {
    const [group, members] = await Promise.all([
      database.groups.get(groupKey),
      database.members.orderBy('order').toArray(),
    ])
    if (!group) throw new Error('群组数据尚未初始化。')
    const from = members.find((member) => member.id === group.currentHolderId)
    const to = members.find((member) => member.id === toMemberId)
    if (!to) throw new Error('下一位持有者已不在轮值名单中。')
    if (from && members.length < 2) throw new Error('只有一位成员，暂时无法交接给下一位。')
    const fromIndex = members.findIndex((member) => member.id === from?.id)
    const expected = members[fromIndex < 0 ? 0 : (fromIndex + 1) % members.length]
    if (!expected || expected.id !== to.id) {
      throw new Error(`必须按轮值顺序将权杖交给 ${expected?.name ?? '下一位成员'}。`)
    }
    await database.handovers.add({
      id: crypto.randomUUID(),
      fromMemberId: from?.id ?? null,
      fromName: from?.name ?? null,
      toMemberId: to.id,
      toName: to.name,
      createdAt: new Date().toISOString(),
      note: '',
    })
    await database.groups.put({ ...group, currentHolderId: to.id })
  })
}

export async function exportBackup(): Promise<BackupFile> {
  return database.transaction('rw', database.groups, database.members, database.handovers, database.parties, async () => {
    const group = await database.groups.get(groupKey)
    if (!group) throw new Error('群组数据尚未初始化。')
    const snapshotId = crypto.randomUUID()
    const nextGroup = {
      ...group,
      dataVersion: group.dataVersion + 1,
      lastSnapshotId: snapshotId,
    }
    await database.groups.put(nextGroup)
    const [members, handovers, parties] = await Promise.all([
      database.members.orderBy('order').toArray(),
      database.handovers.orderBy('createdAt').reverse().toArray(),
      database.parties.orderBy('date').reverse().toArray(),
    ])
    return {
      format: 'chosen-staff-backup',
      schemaVersion: 2,
      groupId: group.groupId,
      snapshotId,
      previousSnapshotId: group.lastSnapshotId,
      exportedAt: new Date().toISOString(),
      data: { group: nextGroup, members, handovers, parties: parties.map(normalizePartyPolls) },
    }
  })
}

function isMember(value: unknown): value is Member {
  return isRecord(value)
    && typeof value.id === 'string' && value.id.length > 0
    && typeof value.name === 'string' && value.name.trim().length > 0
    && Number.isInteger(value.order) && Number(value.order) >= 0
    && typeof value.createdAt === 'string'
}

function isHandover(value: unknown): value is HandoverRecord {
  return isRecord(value)
    && typeof value.id === 'string' && value.id.length > 0
    && (typeof value.fromMemberId === 'string' || value.fromMemberId === null)
    && (typeof value.fromName === 'string' || value.fromName === null)
    && typeof value.toMemberId === 'string' && value.toMemberId.length > 0
    && typeof value.toName === 'string' && value.toName.trim().length > 0
    && typeof value.createdAt === 'string'
    && typeof value.note === 'string'
}

export function isAppData(value: unknown): value is AppData {
  if (!isRecord(value) || !isRecord(value.group)
    || value.group.id !== groupKey
    || typeof value.group.groupId !== 'string' || !value.group.groupId
    || typeof value.group.name !== 'string' || !value.group.name.trim()
    || (typeof value.group.currentHolderId !== 'string' && value.group.currentHolderId !== null)
    || typeof value.group.createdAt !== 'string'
    || !Number.isInteger(value.group.dataVersion) || Number(value.group.dataVersion) < 1
    || (typeof value.group.lastSnapshotId !== 'string' && value.group.lastSnapshotId !== null)
    || !Array.isArray(value.members) || !value.members.every(isMember)
    || !Array.isArray(value.handovers) || !value.handovers.every(isHandover)
    || !Array.isArray(value.parties) || !value.parties.every(isParty)) return false
  const memberIds = new Set(value.members.map((member) => member.id))
  const partyIds = new Set(value.parties.map((party) => party.id))
  return memberIds.size === value.members.length
    && partyIds.size === value.parties.length
    && (!value.group.currentHolderId || memberIds.has(value.group.currentHolderId))
}

export async function replaceAppData(data: AppData): Promise<void> {
  if (!isAppData(data)) throw new Error('云端数据结构无效；本机缓存未更改。')
  const normalizedData = normalizeAppData(data)
  await database.transaction(
    'rw',
    database.groups,
    database.members,
    database.handovers,
    database.parties,
    async () => {
      await Promise.all([
        database.groups.clear(),
        database.members.clear(),
        database.handovers.clear(),
        database.parties.clear(),
      ])
      await Promise.all([
        database.groups.put(normalizedData.group),
        database.members.bulkAdd(normalizedData.members),
        database.handovers.bulkAdd(normalizedData.handovers),
        database.parties.bulkAdd(normalizedData.parties),
      ])
    },
  )
}

function parseBackup(text: string): BackupFile {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new Error('备份文件不是有效的 JSON。')
  }
  if (!isRecord(parsed) || parsed.format !== 'chosen-staff-backup') {
    throw new Error('这不是《选定之杖》的备份文件。')
  }
  if (parsed.schemaVersion !== 1 && parsed.schemaVersion !== 2) {
    throw new Error(`不支持的数据格式版本：${String(parsed.schemaVersion)}。`)
  }
  const data = parsed.data
  if (
    typeof parsed.groupId !== 'string' || !parsed.groupId
    || typeof parsed.snapshotId !== 'string' || !parsed.snapshotId
    || typeof parsed.exportedAt !== 'string'
    || (typeof parsed.previousSnapshotId !== 'string' && parsed.previousSnapshotId !== null)
    || !isRecord(data)
    || !isRecord(data.group)
    || data.group.id !== groupKey
    || typeof data.group.groupId !== 'string' || !data.group.groupId
    || typeof data.group.name !== 'string' || !data.group.name.trim()
    || (typeof data.group.currentHolderId !== 'string' && data.group.currentHolderId !== null)
    || typeof data.group.createdAt !== 'string'
    || !Number.isInteger(data.group.dataVersion) || Number(data.group.dataVersion) < 1
    || (typeof data.group.lastSnapshotId !== 'string' && data.group.lastSnapshotId !== null)
    || !Array.isArray(data.members)
    || !data.members.every(isMember)
    || !Array.isArray(data.handovers)
    || !data.handovers.every(isHandover)
    || (parsed.schemaVersion === 2
      && (!Array.isArray(data.parties) || !data.parties.every(isParty)))
  ) {
    throw new Error('备份内容不完整或结构不受支持，未修改本地数据。')
  }
  if (data.group.groupId !== parsed.groupId) {
    throw new Error('备份中的群组 ID 不一致，文件可能已损坏。')
  }
  const memberIds = new Set(data.members.map((member) => member.id))
  if (memberIds.size !== data.members.length) throw new Error('备份包含重复成员 ID。')
  const memberOrders = data.members.map((member) => member.order).sort((a, b) => a - b)
  if (memberOrders.some((order, index) => order !== index)) {
    throw new Error('备份中的轮值顺序无效。')
  }
  const handoverIds = new Set(data.handovers.map((handover) => handover.id))
  if (handoverIds.size !== data.handovers.length) throw new Error('备份包含重复交接记录 ID。')
  if (data.group.currentHolderId && !memberIds.has(data.group.currentHolderId)) {
    throw new Error('备份中的当前持有者不在成员名单中。')
  }
  const normalizedData: AppData = {
    group: data.group as unknown as GroupRecord,
    members: data.members as Member[],
    handovers: data.handovers as HandoverRecord[],
    parties: parsed.schemaVersion === 2
      ? (data.parties as PartyRecord[]).map(normalizePartyPolls)
      : [],
  }
  return { ...parsed, schemaVersion: 2, data: normalizedData } as BackupFile
}

export async function importBackup(text: string): Promise<void> {
  const backup = parseBackup(text)
  await database.transaction(
    'rw',
    database.groups,
    database.members,
    database.handovers,
    database.importedSnapshots,
    database.parties,
    async () => {
      if (await database.importedSnapshots.get(backup.snapshotId)) {
        throw new Error('这份备份已经导入过，无需重复导入。')
      }
      const [currentGroup, currentMembers, currentHandovers, currentParties] = await Promise.all([
        database.groups.get(groupKey),
        database.members.count(),
        database.handovers.count(),
        database.parties.count(),
      ])
      const isEmptyWorkspace = currentGroup
        && currentMembers === 0
        && currentHandovers === 0
        && currentParties === 0
        && currentGroup.lastSnapshotId === null
      if (currentGroup && currentGroup.groupId !== backup.groupId && !isEmptyWorkspace) {
        throw new Error('此设备已保存另一个圆桌的数据。请先备份或清理后再导入。')
      }
      if (currentGroup?.lastSnapshotId === backup.snapshotId) {
        throw new Error('这份备份已经是当前版本，无需重复恢复。')
      }
      await database.members.clear()
      await database.handovers.clear()
      await database.parties.clear()
      await database.members.bulkAdd(backup.data.members)
      await database.handovers.bulkAdd(backup.data.handovers)
      await database.parties.bulkAdd(backup.data.parties)
      await database.groups.put(backup.data.group)
      await database.importedSnapshots.add({
        id: backup.snapshotId,
        importedAt: new Date().toISOString(),
      })
    },
  )
}
