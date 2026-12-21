import type { RealtimeChannel, Session } from '@supabase/supabase-js'
import { getSupabaseClient } from './supabaseClient'

export type UserRole = 'admin' | 'member'

export interface AuthProfile {
  userId: string
  username: string
  displayName: string
  role: UserRole
  createdAt: string
}

export interface MemberAccountLink {
  memberId: string
  userId: string
}

interface ProfileRow {
  user_id: string
  username: string
  display_name: string
  role: string
  created_at: string
}

let memberAccountLinksChannelId = 0

const usernamePattern = /^[a-z0-9][a-z0-9_-]{1,22}[a-z0-9]$/

function mapProfile(row: ProfileRow): AuthProfile {
  const role: UserRole = row.role === 'admin' ? 'admin' : 'member'
  return {
    userId: row.user_id,
    username: row.username,
    displayName: row.display_name,
    role,
    createdAt: row.created_at,
  }
}

export function normalizeUsername(raw: string): string {
  return raw.trim().toLowerCase()
}

export function validateUsername(raw: string): string | null {
  const normalized = normalizeUsername(raw)
  if (!normalized) return '请输入用户名。'
  if (normalized.length < 3 || normalized.length > 24) {
    return '用户名长度需在 3 到 24 个字符之间。'
  }
  if (!usernamePattern.test(normalized)) {
    return '用户名只能包含小写字母、数字、下划线或连字符，且首尾须为字母或数字。'
  }
  return null
}

export function validatePassword(password: string): string | null {
  if (!password) return '请输入密码。'
  if (password.length < 8) return '密码至少需要 8 位字符。'
  if (password.length > 128) return '密码长度不能超过 128 位字符。'
  return null
}

export function validateDisplayName(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed) return '显示昵称不能为空。'
  if (trimmed.length > 32) return '显示昵称最多 32 个字符。'
  return null
}

export function usernameToInternalEmail(username: string): string {
  return `${normalizeUsername(username)}@chosenstaff.example.com`
}

export function translateAuthError(cause: unknown): string {
  const message = cause instanceof Error
    ? cause.message
    : typeof cause === 'object' && cause !== null && 'message' in cause && typeof cause.message === 'string'
      ? cause.message
      : ''
  const lower = message.toLowerCase()
  if (lower.includes('invalid login credentials')) return '用户名或密码不正确。'
  if (lower.includes('user already registered') || lower.includes('already been registered')) {
    return '该用户名已被注册，请直接登录或更换用户名。'
  }
  if (lower.includes('email not confirmed')) {
    return '账号尚未通过邮箱确认。请联系维护者在 Supabase 控制台关闭 Confirm email。'
  }
  if (lower.includes('over_email_send_rate_limit') || lower.includes('rate limit')) {
    return '操作过于频繁，请稍后再试。'
  }
  if (lower.includes('password should be at least')) return '密码长度不符合安全要求（至少 8 位）。'
  if (lower.includes('auth_required') || lower.includes('jwt expired') || lower.includes('invalid jwt')) {
    return '登录状态已失效，请重新登录。'
  }
  if (lower.includes('admin_required')) return '仅管理员可执行此操作。'
  if (lower.includes('member_not_found')) return '名册成员已不存在，请刷新后重试。'
  if (lower.includes('invalid_member_id')) return '无效的名册成员。'
  if (lower.includes('cannot_demote_last_admin')) return '系统至少需要保留一位管理员，无法取消当前角色。'
  if (lower.includes('invalid_display_name')) return '显示昵称需为 1 到 32 个字符。'
  if (lower.includes('invalid_role')) return '无效的角色类型。'
  if (lower.includes('profile_not_found')) return '未找到对应账号档案。'
  return message || '认证请求失败，请稍后重试。'
}

export async function getCurrentSession(): Promise<Session | null> {
  const { data, error } = await getSupabaseClient().auth.getSession()
  if (error) throw new Error(translateAuthError(error))
  return data.session
}

export function subscribeAuthState(onChange: (session: Session | null) => void): () => void {
  const { data } = getSupabaseClient().auth.onAuthStateChange((_event, session) => {
    onChange(session)
  })
  return () => {
    data.subscription.unsubscribe()
  }
}

export async function fetchMyProfile(
  userId: string,
  fallbackUsername?: string,
  fallbackDisplayName?: string,
): Promise<AuthProfile> {
  const api = getSupabaseClient()
  const { data, error } = await api
    .from('profiles')
    .select('user_id, username, display_name, role, created_at')
    .eq('user_id', userId)
    .maybeSingle()
  if (error) throw new Error(translateAuthError(error))
  if (data) return mapProfile(data as ProfileRow)

  const { data: ensured, error: ensureError } = await api.rpc('ensure_my_profile', {
    p_username: fallbackUsername ?? null,
    p_display_name: fallbackDisplayName ?? null,
  })
  if (ensureError) throw new Error(translateAuthError(ensureError))
  return mapProfile(ensured as ProfileRow)
}

export async function signInWithUsername(username: string, password: string): Promise<AuthProfile> {
  const usernameError = validateUsername(username)
  if (usernameError) throw new Error(usernameError)
  if (!password) throw new Error('请输入密码。')

  const normalized = normalizeUsername(username)
  const { data, error } = await getSupabaseClient().auth.signInWithPassword({
    email: usernameToInternalEmail(normalized),
    password,
  })
  if (error) throw new Error(translateAuthError(error))
  if (!data.user) throw new Error('登录未返回用户信息，请重试。')
  return fetchMyProfile(data.user.id, normalized)
}

export async function signUpWithUsername(
  username: string,
  password: string,
  displayName: string,
): Promise<AuthProfile> {
  const usernameError = validateUsername(username)
  if (usernameError) throw new Error(usernameError)
  const passwordError = validatePassword(password)
  if (passwordError) throw new Error(passwordError)

  const normalized = normalizeUsername(username)
  const resolvedDisplayName = displayName.trim()
  const displayNameError = validateDisplayName(resolvedDisplayName)
  if (displayNameError) throw new Error(displayNameError)

  const { data, error } = await getSupabaseClient().auth.signUp({
    email: usernameToInternalEmail(normalized),
    password,
    options: {
      data: {
        username: normalized,
        display_name: resolvedDisplayName,
      },
    },
  })
  if (error) throw new Error(translateAuthError(error))
  if (!data.session || !data.user) {
    throw new Error('注册已完成，但当前 Supabase 项目开启了邮箱验证。请维护者在 Authentication → Providers → Email 中关闭 Confirm email 后重试。')
  }
  return fetchMyProfile(data.user.id, normalized, resolvedDisplayName)
}

export async function signOutAccount(): Promise<void> {
  const { error } = await getSupabaseClient().auth.signOut()
  if (error) throw new Error(translateAuthError(error))
}

export async function updateMyDisplayName(displayName: string): Promise<AuthProfile> {
  const errorMessage = validateDisplayName(displayName)
  if (errorMessage) throw new Error(errorMessage)
  const { data, error } = await getSupabaseClient().rpc('update_my_display_name', {
    p_display_name: displayName.trim(),
  })
  if (error) throw new Error(translateAuthError(error))
  return mapProfile(data as ProfileRow)
}

export async function listAllProfiles(): Promise<AuthProfile[]> {
  const { data, error } = await getSupabaseClient()
    .from('profiles')
    .select('user_id, username, display_name, role, created_at')
    .order('created_at', { ascending: true })
  if (error) throw new Error(translateAuthError(error))
  return (data as ProfileRow[]).map(mapProfile)
}

export async function listMemberAccountLinks(): Promise<MemberAccountLink[]> {
  const { data, error } = await getSupabaseClient()
    .from('member_account_links')
    .select('member_id, user_id')
  if (error) throw new Error(translateAuthError(error))
  return data.map((row) => ({ memberId: row.member_id, userId: row.user_id }))
}

export async function listMemberDisplayNames(): Promise<Record<string, string>> {
  const [links, profiles] = await Promise.all([listMemberAccountLinks(), listAllProfiles()])
  const namesByUserId = new Map(profiles.map((profile) => [profile.userId, profile.displayName]))
  return Object.fromEntries(
    links.flatMap((link) => {
      const displayName = namesByUserId.get(link.userId)
      return displayName ? [[link.memberId, displayName]] : []
    }),
  )
}

export async function autoLinkMembersToAccounts(): Promise<number> {
  const { data, error } = await getSupabaseClient().rpc('auto_link_members_to_accounts')
  if (error) throw new Error(translateAuthError(error))
  return data as number
}

export async function getMyLinkedMemberId(userId: string): Promise<string | null> {
  const { data, error } = await getSupabaseClient()
    .from('member_account_links')
    .select('member_id')
    .eq('user_id', userId)
    .maybeSingle()
  if (error) throw new Error(translateAuthError(error))
  return data?.member_id ?? null
}

export function subscribeToMemberAccountLinks(onChange: () => void): RealtimeChannel {
  return getSupabaseClient()
    .channel(`member-account-links-${++memberAccountLinksChannelId}`)
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'member_account_links' },
      onChange,
    )
    .subscribe()
}

export async function removeMemberAccountLinksChannel(channel: RealtimeChannel): Promise<void> {
  const result = await getSupabaseClient().removeChannel(channel)
  if (result !== 'ok') throw new Error(`关闭成员账号绑定实时频道失败：${result}`)
}

export async function setMemberAccountLink(memberId: string, userId: string | null): Promise<void> {
  const { error } = await getSupabaseClient().rpc('set_member_account_link', {
    p_member_id: memberId,
    p_user_id: userId,
  })
  if (error) throw new Error(translateAuthError(error))
}

export async function updateUserRole(targetUserId: string, role: UserRole): Promise<AuthProfile> {
  const { data, error } = await getSupabaseClient().rpc('set_user_role', {
    p_target_user_id: targetUserId,
    p_role: role,
  })
  if (error) throw new Error(translateAuthError(error))
  return mapProfile(data as ProfileRow)
}
