// 上次成功同步所基于的云端版本（替代本机 dirtyAt 与服务端 updatedAt 的墙钟比较）。
// 账号绑定：读取时 userId 不一致视为无基线。

import type { CloudDataResult } from './supabase'
import { getCurrentTabId } from './account-cache'

export const CLOUD_BASE_KEY_PREFIX = 'property-manager-cloud-base:'

function getCloudBaseKey(): string {
  return `${CLOUD_BASE_KEY_PREFIX}${getCurrentTabId()}`
}

export interface CloudBaseRecord {
  userId: string
  exists: boolean
  version: string | null
}

export interface CloudBaseState {
  exists: boolean
  version: string | null
}

export function getCloudBase(userId: string): CloudBaseState | null {
  try {
    const raw = localStorage.getItem(getCloudBaseKey())
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<CloudBaseRecord>
    if (parsed.userId !== userId || typeof parsed.exists !== 'boolean') return null
    const version = typeof parsed.version === 'string' && parsed.version ? parsed.version : null
    if (parsed.exists && !version) return null
    return { exists: parsed.exists, version: parsed.exists ? version : null }
  } catch {
    return null
  }
}

export function setCloudBase(userId: string, base: CloudBaseState): void {
  try {
    const record: CloudBaseRecord = {
      userId,
      exists: base.exists,
      version: base.exists ? (base.version || null) : null,
    }
    localStorage.setItem(getCloudBaseKey(), JSON.stringify(record))
  } catch { /* 归属/时间戳无法落盘时，后续会按“无基线”保守处理 */ }
}

export function clearCloudBase(): void {
  try { localStorage.removeItem(getCloudBaseKey()) } catch { /* ignore */ }
}

/** 当前云端状态是否仍等于上次成功同步的基线。 */
export function cloudStateMatchesBase(
  base: CloudBaseState | null,
  cloud: Extract<CloudDataResult, { status: 'found' | 'empty' }>,
): boolean {
  if (!base) return false
  if (cloud.status === 'empty') return base.exists === false
  if (!base.exists) return false
  return base.version !== null && base.version === cloud.updatedAt
}
