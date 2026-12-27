import { Declined } from '../core/sync.ts'

// Only inspect X's own navigation. Never infer the author from the URL,
// article content, a post, profile page title, or a suggested account.
export function readIdentity() {
  if (location.origin !== 'https://x.com') throw new Declined('请打开 X 首页。')
  const visible = (selector: string) =>
    Array.from(document.querySelectorAll<HTMLElement>(selector)).filter(
      (el) =>
        el.getClientRects().length &&
        !el.closest('article,[data-testid="tweet"],[aria-hidden="true"],[hidden]') &&
        getComputedStyle(el).visibility !== 'hidden',
    )
  if (
    /^\/(?:login|logout|i\/flow\/(?:login|signup)|account\/access)(?:\/|$)/.test(location.pathname) ||
    visible('[data-testid="loginButton"],[data-testid="login"]').length
  )
    throw new Declined('X 正在显示登录或验证页面。请在 X 中完成登录，再打开首页。')
  const profiles = visible(
    'a[data-testid="AppTabBar_Profile_Link"],:is(header,nav,[role="navigation"]) a[aria-label="Profile" i],:is(header,nav,[role="navigation"]) a[aria-label="个人资料"],:is(header,nav,[role="navigation"]) a[aria-label="個人資料"]',
  )
  const menus = visible(
    '[data-testid="SideNav_AccountSwitcher_Button"],:is(header,nav,[role="navigation"],body) :is(button,[role="button"])[aria-label="Account menu" i],:is(header,nav,[role="navigation"],body) :is(button,[role="button"])[aria-label="账号菜单"],:is(header,nav,[role="navigation"],body) :is(button,[role="button"])[aria-label="帳號選單"]',
  )
  const compose = visible(
    '[data-testid="SideNav_NewTweet_Button"],[data-testid="AppTabBar_Notifications_Link"],[data-testid="AppTabBar_DirectMessage_Link"]',
  )
  const names = new Set<string>()
  for (const el of profiles) {
    if (!(el instanceof HTMLAnchorElement) || el.origin !== location.origin) continue
    const name = /^\/([a-z0-9_]{1,15})\/?$/i.exec(el.pathname)?.[1]?.toLowerCase()
    if (
      name &&
      !/^(?:home|settings|login|logout|compose|explore|notifications|messages|search|i|account|intent|tos|privacy)$/.test(
        name,
      )
    )
      names.add(name)
  }
  for (const menu of menus) {
    // Handle appears on its own line below the display name. Ambiguity stops the operation.
    const lines = [
      ...menu.innerText.split(/\n/),
      ...Array.from(menu.querySelectorAll('span'), (s) => s.innerText),
    ]
    for (const line of lines) {
      const m = /^@([a-z0-9_]{1,15})$/i.exec(line.trim())
      if (m) names.add(m[1].toLowerCase())
    }
  }
  if (names.size > 1) throw new Declined('页面账号信息不一致。请刷新 X 首页并确认当前账号。')
  const handle = [...names][0]
  if (!handle)
    throw new Declined('未找到本人的账号菜单或个人资料入口。请打开 X 首页，等左侧导航加载完成后重新检测。')
  if (!menus.length && !compose.length)
    throw new Declined('页面只有个人资料链接，无法确认当前账号。请打开 X 首页并展开左侧导航。')
  return handle
}
