// Optional, service-worker-only adapter. The browser handles login credentials.
// Never serialize a cookie, request, response, or numeric viewer ID into RPC/storage.
import { DEFAULT_BEARER_TOKEN } from '@kaitox/x-article'
import { accountName, Declined } from '../core/sync.ts'
import { createWebSite } from './x-api.ts'

const origin = 'https://x.com/'
const viewerURL =
  origin +
  'i/api/graphql/TpQxQtWMTMnIAMPlMGMqNw/Viewer?' +
  new URLSearchParams({
    variables: JSON.stringify({ withCommunitiesMemberships: false }),
    features: JSON.stringify({
      subscriptions_upsells_api_enabled: false,
      profile_label_improvements_pcf_label_in_post_enabled: true,
      responsive_web_profile_redirect_enabled: true,
      rweb_tipjar_consumption_enabled: false,
      verified_phone_label_enabled: false,
      creator_subscriptions_tweet_preview_api_enabled: true,
      responsive_web_graphql_timeline_navigation_enabled: true,
    }),
    fieldToggles: JSON.stringify({
      isDelegate: false,
      withPayments: false,
      withDmBlocks: false,
      withAuxiliaryUserLabels: false,
    }),
  })
export class ViewerUnavailable extends Declined {}
const invalid = () => new Declined('X 会话已变化或已失效。请确认当前登录账号，再重新检测。')

export function parseViewer(body: any) {
  const user = body?.data?.viewer?.user_results?.result
  const id = user?.rest_id
  const names = [user?.core?.screen_name, user?.legacy?.screen_name].filter((v) => v != null)
  if (
    body?.errors?.length ||
    (user?.__typename && user.__typename !== 'User') ||
    typeof id !== 'string' ||
    !/^[1-9]\d{0,19}$/.test(id) ||
    !names.length
  )
    throw invalid()
  const handles = new Set(names.map(accountName))
  if (handles.size !== 1) throw invalid()
  return { id, handle: [...handles][0] }
}
export async function sessionEnabled() {
  return (
    (await chrome.storage.local.get('sessionMode')).sessionMode === true &&
    (await chrome.permissions.contains({
      permissions: ['cookies'],
      origins: ['https://x.com/*', 'https://upload.x.com/*'],
    }))
  )
}
async function marker() {
  // This account marker is only a consistency check. Never use it as login proof.
  const item = await chrome.cookies.get({ url: origin, name: 'twid' })
  if (!item) return
  const id = /^u(?:=|%3D)([1-9]\d{0,19})$/i.exec(item.value.replace(/^(?:"|%22)(.*)(?:"|%22)$/i, '$1'))?.[1]
  if (!id) throw invalid()
  return id
}
async function guard() {
  const value = (await chrome.cookies.get({ url: origin, name: 'ct0' }))?.value
  if (!value) throw new Declined('未检测到 X 网页防伪信息，请在当前浏览器登录 X。')
  return value
}

let generation = 0
let cached: { id: string; handle: string; at: number; marker?: string } | undefined
let pending: Promise<NonNullable<typeof cached>> | undefined
let retryAfter = 0
let unavailableUntil = 0
let lastVerified: { handle: string; marker?: string } | undefined
let allowFallback = true
export async function checkFallback(handle: string) {
  if (
    !allowFallback ||
    (lastVerified && (lastVerified.handle !== handle || (await marker()) !== lastVerified.marker))
  )
    throw new Declined('无法核对上次会话与当前页面账号，请在 X 确认登录后再检测。')
}
export function invalidateViewer() {
  generation++
  cached = undefined
  pending = undefined
}
function checkGeneration(epoch: number) {
  if (epoch !== generation) throw invalid()
}

async function readViewer(epoch: number) {
  const before = await marker()
  const csrf = await guard()
  checkGeneration(epoch)
  if (retryAfter > Date.now()) throw new Declined('X 账号核验受限，请稍后再试。')
  if (unavailableUntil > Date.now()) throw new ViewerUnavailable('X 会话接口暂不可用，请打开 X 首页。')
  let response: Response
  try {
    response = await fetch(viewerURL, {
      method: 'GET',
      credentials: 'include',
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
      headers: {
        authorization: 'Bearer ' + DEFAULT_BEARER_TOKEN,
        'x-csrf-token': csrf,
        'x-twitter-auth-type': 'OAuth2Session',
        'x-twitter-active-user': 'yes',
      },
    })
  } catch {
    throw new Declined('无法连接 X 核验账号，请检查网络。')
  }
  checkGeneration(epoch)
  if (response.status === 404) {
    unavailableUntil = Date.now() + 5 * 60_000
    throw new ViewerUnavailable('X 会话接口暂不可用，请打开 X 首页。')
  }
  if (response.status === 429) {
    retryAfter = Date.now() + Math.max(60, Number(response.headers.get('retry-after')) || 60) * 1000
    throw new Declined('X 账号核验受限，请稍后再试。')
  }
  if (!response.ok) throw new Declined('X 未通过会话核验（' + response.status + '），请在 X 检查登录状态。')
  const viewer = parseViewer(await response.json().catch(() => null))
  const after = await marker()
  checkGeneration(epoch)
  if (before !== after || (after && after !== viewer.id)) throw invalid()
  return { ...viewer, at: Date.now(), marker: after }
}
async function verified(force: boolean) {
  if (!force && cached && cached.at + 60_000 > Date.now()) return cached
  if (!pending) {
    cached = undefined
    const epoch = generation
    pending = readViewer(epoch)
      .then((v) => {
        checkGeneration(epoch)
        allowFallback = true
        lastVerified = { handle: v.handle, marker: v.marker }
        cached = v
        return v
      })
      .catch((e) => {
        if (epoch === generation && !(e instanceof ViewerUnavailable)) allowFallback = false
        throw e
      })
      .finally(() => {
        if (epoch === generation) pending = undefined
      })
  }
  return pending
}
export async function browserSession(force: boolean) {
  const epoch = generation
  if (!(await sessionEnabled())) throw invalid()
  checkGeneration(epoch)
  const viewer = await verified(force)
  async function check() {
    if (!(await sessionEnabled())) throw invalid()
    const current = await marker()
    if (current !== viewer.marker) throw invalid()
    const csrf = await guard()
    checkGeneration(epoch)
    return csrf
  }
  await check()
  const site = createWebSite(
    async (url, options) => {
      // The adapter accepts only its own fixed endpoints. Never forward a request
      // after account changes, including between multipart upload chunks.
      checkGeneration(epoch)
      const response = await fetch(url, options)
      if (response.status === 401 || response.status === 403) {
        allowFallback = false
        invalidateViewer()
      }
      return response
    },
    check,
    () => viewer.handle,
  )
  return { handle: viewer.handle, site }
}
