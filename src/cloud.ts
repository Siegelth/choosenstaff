import type { RealtimeChannel } from '@supabase/supabase-js'
import type { AppData } from './db'
import { isAppData } from './db'
import { cloudConfigured, getSupabaseClient } from './supabaseClient'

export { cloudConfigured }

export interface SharedSnapshot {
  data: AppData
  revision: number
}

type CloudStatus = 'connecting' | 'connected' | 'offline'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isAuthErrorMessage(message: string): boolean {
  const lower = message.toLowerCase()
  return lower.includes('auth_required') || lower.includes('jwt expired') || lower.includes('invalid jwt')
}

function translateCloudError(error: unknown): Error {
  const message = error instanceof Error
    ? error.message
    : isRecord(error) && typeof error.message === 'string'
      ? error.message
      : ''
  if (message.includes('sync_conflict')) {
    return new Error('其他成员刚更新了数据，已载入最新版本；请检查后重新提交。')
  }
  if (message.includes('current_holder_required')) {
    return new Error('只有用户名与当前持杖者名册名一致的账号可以交接或修改当前持杖者；请确认账号与名册名称一致。')
  }
  if (message.includes('insufficient_permissions')) {
    return new Error('你的账号没有修改该内容的权限；普通成员仅可修改自己的投票和出席状态。')
  }
  if (isAuthErrorMessage(message)) {
    return new Error('登录状态已失效，请重新登录。')
  }
  return error instanceof Error ? error : new Error(message || '云端同步失败。')
}

function parseSnapshot(value: unknown): SharedSnapshot {
  if (!isRecord(value) || !isAppData(value.data)
    || !Number.isSafeInteger(value.revision) || Number(value.revision) < 1) {
    throw new Error('云端返回的数据格式无效；本机缓存未更改。')
  }
  return { data: value.data, revision: Number(value.revision) }
}

export async function loadSharedState(seedData: AppData): Promise<SharedSnapshot> {
  const api = getSupabaseClient()
  const { data, error } = await api
    .from('shared_app_state')
    .select('data, revision')
    .eq('id', 'active')
    .maybeSingle()
  if (error) throw translateCloudError(error)
  if (data) return parseSnapshot({ data: data.data, revision: data.revision })

  const { data: initialized, error: initializeError } = await api.rpc(
    'initialize_shared_app_state',
    { p_data: seedData },
  )
  if (initializeError) throw translateCloudError(initializeError)
  return parseSnapshot(initialized)
}

export async function saveSharedState(
  data: AppData,
  expectedRevision: number,
): Promise<SharedSnapshot> {
  const { data: result, error } = await getSupabaseClient().rpc('save_shared_app_state', {
    p_expected_revision: expectedRevision,
    p_data: data,
  })
  if (error) throw translateCloudError(error)
  return parseSnapshot(result)
}

export function subscribeToSharedState(
  onChange: () => void,
  onStatus: (status: CloudStatus) => void,
): RealtimeChannel {
  return getSupabaseClient()
    .channel('shared-app-state')
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'shared_app_state', filter: 'id=eq.active' },
      onChange,
    )
    .subscribe((status) => {
      if (status === 'SUBSCRIBED') onStatus('connected')
      else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
        onStatus('offline')
      } else {
        onStatus('connecting')
      }
    })
}

export async function removeCloudChannel(channel: RealtimeChannel): Promise<void> {
  const result = await getSupabaseClient().removeChannel(channel)
  if (result !== 'ok') throw new Error(`关闭实时同步频道失败：${result}`)
}
