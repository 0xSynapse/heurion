import { mountOrgTemplates } from './org-templates.ts'
import { powDelay, solvePow } from './pow.ts'
import { icon } from './icons.ts'

/**
 * 账户界面：登录 / 注册页（含邀请链接）、左栏底部的用户菜单、个人设置、
 * 机构管理（机构管理员：成员、邀请、设置、本机构审计）、平台运营（机构、用户、实例设置、审计）。
 * 令牌存 localStorage（heurion.token）；任何接口返回 401 都回到登录页。
 */

const KEY = 'heurion.token'
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T
const esc = (s: unknown) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!))

export interface Me {
  id: string
  username: string
  display_name: string
  email: string | null
  work_email_prefix?: string | null
  work_email?: string | null
  role: 'user' | 'admin'
  dev?: boolean
  dev_mode: boolean
  /** Aegis-OS 接入是否开放（未开放时不显示终端授权） */
  aegis?: boolean
  tenant: { id: string; name: string; kind: 'personal' | 'org'; role: 'admin' | 'member'; settings: TenantSettings; members: number; personal_id?: string | null; in_org?: boolean } | null
  /** 本实例的功能：dicom = 接了影像存储（Orthanc）；没有时不显示影像检查与影像相关的机构设置 */
  features?: { dicom: boolean }
}

/** 当前实例是否接了影像存储（initUserMenu 时记下；机构管理对话框据此显示影像相关设置） */
let dicomEnabled = false

interface TenantSettings { patient_module: boolean; external_model_for_patients: boolean; patient_visibility: 'care_team' | 'tenant'; ai_patient_writes: 'review' | 'direct'; accept_patient_shares?: boolean; imaging_ai_visibility?: 'visible' | 'shadow'; imaging_self_review?: boolean; aegis_modules?: string[] }

/** 邀请链接里的邀请码（/app?invite=…）。 */
export const inviteCode = (): string | null => new URLSearchParams(location.search).get('invite')
const inviteLink = (code: string) => `${location.origin}/app?invite=${code}`

export const storedToken = (): string => {
  try { return localStorage.getItem(KEY) ?? '' } catch { return '' }
}

function saveToken(token: string | null): void {
  try {
    if (token) localStorage.setItem(KEY, token)
    else localStorage.removeItem(KEY)
  } catch { /* 无痕模式等：只在本页有效 */ }
}

/** 未登录 / 令牌失效：清掉令牌，显示登录页。 */
export function signOut(): void {
  saveToken(null)
  location.reload()
}

async function post(path: string, body: unknown, token?: string): Promise<any> {
  const res = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.error || res.statusText)
  return data
}

// —— 防机器人：工作量证明（服务端见 src/auth/bot-guard.ts）；实现抽在 pow.ts，与知家共用 ——

// —— 登录 / 注册 ——

export async function showAuthScreen(): Promise<void> {
  const cpBtn = document.getElementById('btnCopilotToggle')
  if (cpBtn) cpBtn.hidden = true
  document.getElementById('copilotDrawer')?.classList.add('hidden')
  const cfg = await fetch('/api/auth/config').then(r => r.json()).catch(() => ({ has_users: true, dev_mode: false })) as { has_users: boolean; dev_mode: boolean }
  const screen = $('authScreen')
  screen.hidden = false
  let mode: 'login' | 'register' | 'reset' = cfg.has_users ? 'login' : 'register'
  // 邀请链接：直接进注册，提示加入哪个机构；邀请无效时如实说明，仍可正常登录 / 注册
  const code = inviteCode()
  let invite: { tenant: string; role: 'admin' | 'member' } | null = null
  if (code) {
    const r = await fetch(`/api/invites/${encodeURIComponent(code)}`)
    const data = await r.json().catch(() => ({}))
    if (r.ok) { invite = data; mode = 'register' } else $('authError').textContent = data.error ?? '邀请链接无效'
  }
  const render = () => {
    screen.querySelector('.auth-title')!.textContent = !cfg.has_users ? '创建管理员账户' : mode === 'login' ? '登录' : mode === 'reset' ? '找回密码' : '注册'
    screen.querySelector('.auth-sub')!.textContent = !cfg.has_users
      ? '这是第一个账户，将成为平台运营：可以新建机构、管理所有账户。'
      : mode === 'login' ? '登录后继续你的文档与幻灯片。'
        : mode === 'reset' ? '向你绑定的邮箱发送验证码。没有绑定邮箱的账户请联系管理员重置。'
          : invite ? `受邀加入「${invite.tenant}」（${invite.role === 'admin' ? '机构管理员' : '成员'}）。注册后即可开始；文档、资料只有你自己能看到。`
            : '注册后即可开始写作；文档、资料只有你自己能看到。'
    $('authForm').hidden = mode === 'reset'
    $('resetForm').hidden = mode !== 'reset'
    $('authDisplayRow').hidden = mode === 'login'
    $('authSubmit').textContent = mode === 'login' ? '登录' : '创建账户'
    $('authSwitch').innerHTML = !cfg.has_users ? '' : mode === 'login'
      ? '<a href="#" data-mode="reset">忘记密码？</a> · 还没有账户？<a href="#" data-mode="register">注册</a>'
      : mode === 'reset' ? '想起来了？<a href="#" data-mode="login">登录</a>'
        : '已有账户？<a href="#" data-mode="login">登录</a>'
    $('authHint').hidden = mode === 'login'
    if (!code || invite) $('authError').textContent = ''
    $<HTMLInputElement>('authPassword').autocomplete = mode === 'login' ? 'current-password' : 'new-password'
  }
  render()
  $('authDev').hidden = !cfg.dev_mode
  $('authSwitch').onclick = e => {
    const a = (e.target as HTMLElement).closest('[data-mode]') as HTMLElement | null
    if (!a) return
    e.preventDefault()
    mode = a.dataset.mode as typeof mode
    render()
  }
  $('authDev').onclick = e => {
    e.preventDefault()
    saveToken('dev')
    location.reload()
  }
  // 打开页面就在后台解题：用户填表期间算完，提交时通常无需等待；每题只能用一次，用后再领
  let pow = solvePow()
  pow.catch(() => {})
  $<HTMLFormElement>('authForm').onsubmit = async e => {
    e.preventDefault()
    const btn = $<HTMLButtonElement>('authSubmit')
    const label = btn.textContent
    btn.disabled = true
    btn.textContent = '正在进行人机校验…'
    $('authError').textContent = ''
    try {
      const body = {
        username: $<HTMLInputElement>('authUsername').value,
        password: $<HTMLInputElement>('authPassword').value,
        display_name: $<HTMLInputElement>('authDisplay').value,
        website: $<HTMLInputElement>('authWebsite').value,
      }
      const { solution, fetchedAt } = await pow
      // 服务端要求领题后至少 1.5 秒才提交（拦脚本）：按本机领题时刻补足，不受时钟偏差影响
      await powDelay(fetchedAt)
      btn.textContent = label
      const r = await post(mode === 'login' ? '/api/auth/login' : '/api/auth/register', { ...body, pow: solution, ...(mode === 'register' && invite ? { invite: code } : {}) })
      saveToken(r.token)
      if (code) history.replaceState(null, '', '/app')
      location.reload()
    } catch (err) {
      $('authError').textContent = (err as Error).message
      btn.textContent = label
      btn.disabled = false
      pow = solvePow()
      pow.catch(() => {})
    }
  }
  // 找回密码：发码（需人机校验）→ 验证码 + 新密码
  let resetPow = solvePow()
  resetPow.catch(() => {})
  let cooldown = 0
  $('resetSend').onclick = async () => {
    const btn = $<HTMLButtonElement>('resetSend')
    if (cooldown > Date.now()) return
    $('resetError').textContent = ''
    btn.disabled = true
    btn.textContent = '发送中…'
    try {
      const { solution, fetchedAt } = await resetPow
      await powDelay(fetchedAt)
      await post('/api/auth/password-code', { email: $<HTMLInputElement>('resetEmail').value, pow: solution, website: $<HTMLInputElement>('authWebsite').value })
      $('resetNote').textContent = '如果这个邮箱绑定了账户，验证码已发出（10 分钟内有效）。没收到请检查垃圾邮件。'
      $<HTMLInputElement>('resetCode').focus()
      cooldown = Date.now() + 60_000
      const tick = () => {
        const left = Math.ceil((cooldown - Date.now()) / 1000)
        if (left > 0) { btn.textContent = `${left} 秒后可重发`; setTimeout(tick, 1000) } else { btn.textContent = '重新发送'; btn.disabled = false }
      }
      tick()
    } catch (err) {
      $('resetError').textContent = (err as Error).message
      btn.textContent = '发送验证码'
      btn.disabled = false
    }
    resetPow = solvePow()
    resetPow.catch(() => {})
  }
  $<HTMLFormElement>('resetForm').onsubmit = async e => {
    e.preventDefault()
    $('resetError').textContent = ''
    try {
      const r = await post('/api/auth/reset-password', {
        email: $<HTMLInputElement>('resetEmail').value,
        code: $<HTMLInputElement>('resetCode').value,
        new_password: $<HTMLInputElement>('resetPassword').value,
      })
      saveToken(r.token)
      location.reload()
    } catch (err) {
      $('resetError').textContent = (err as Error).message
    }
  }
  $<HTMLInputElement>('authUsername').focus()
}

// —— 用户菜单 ——

const nudgeKey = (id: string) => `heurion.emailNudge.${id}`
const dismissed = (id: string) => { try { return localStorage.getItem(nudgeKey(id)) === '1' } catch { return false } }
const dismiss = (id: string) => { try { localStorage.setItem(nudgeKey(id), '1') } catch { /* 忽略 */ } }

export function initUserMenu(me: Me, api: <T = any>(path: string, opts?: RequestInit) => Promise<T>, notify: (msg: string, error?: boolean) => void): void {
  dicomEnabled = me.features?.dicom === true
  const initial = (me.display_name || me.username).trim().slice(0, 1).toUpperCase()
  $('userAvatar').textContent = initial
  $('userName').textContent = me.display_name
  const tenantRole = me.tenant?.role === 'admin' ? '管理员' : '成员'
  // 工作空间（医院或个人）+ 个人空间（知家）
  $('userRole').textContent = me.dev ? '开发用户' : me.tenant?.kind === 'org' ? `${me.tenant.name} · ${tenantRole}${me.tenant.in_org ? ' · 另有个人空间（知家）' : ''}` : me.role === 'admin' ? '平台运营' : `${me.username} · 个人空间`
  $('userMenuAdmin').hidden = me.role !== 'admin'
  $('userMenuTenant').hidden = me.dev || me.tenant?.role !== 'admin'
  $('userMenuTenant').textContent = me.tenant?.kind === 'org' ? '机构管理' : '机构与邀请'
  // 已登录时打开邀请链接：确认后用现有账户加入（个人空间 / 知家保留）
  const linkCode = inviteCode()
  if (linkCode && !me.dev) {
    history.replaceState(null, '', '/app')
    void openJoin(linkCode, api, notify)
  }
  // 外部 MCP 客户端的授权：OAuth 确认页（/app?mcp_authorize=<id>）；aegis-os 设备码链接（/app?aegis_device=<码>）直接打开设置并填好设备码
  const params = new URLSearchParams(location.search)
  const oauthReq = params.get('mcp_authorize')
  if (oauthReq && me.aegis) { history.replaceState(null, '', '/app'); void openMcpConsent(oauthReq, api, notify) }
  else if (params.get('aegis_device') && me.aegis) openSettings(me, api, notify)
  else if (params.get('action')) { history.replaceState(null, '', '/app'); $('userMenuActions').click() }
  $('userMenuLeave').hidden = !!me.dev || !me.tenant?.in_org
  $('userMenuPhr').hidden = !!me.dev
  if (!me.dev) void refreshInvites(api, notify)
  // 读视图是模型看到的文档表示，只在开发模式下作为排查工具提供
  $('userMenuReadView').hidden = !me.dev_mode
  $('userMenuSettings').hidden = !!me.dev
  $('userMenuEverywhere').hidden = !!me.dev
  const menu = $('userMenu')
  $('userButton').onclick = e => {
    e.stopPropagation()
    menu.hidden = !menu.hidden
  }
  document.addEventListener('click', e => { if (!menu.contains(e.target as Node)) menu.hidden = true })
  // 没绑邮箱：提醒一次（可关掉），忘记密码时才能自助找回
  if (!me.dev && !me.email && !dismissed(me.id)) {
    const bar = $('emailNudge')
    bar.hidden = false
    bar.onclick = e => {
      const t = (e.target as HTMLElement).closest('[data-nudge]') as HTMLElement | null
      if (!t) return
      bar.hidden = true
      if (t.dataset.nudge === 'bind') openSettings(me, api, notify)
      else dismiss(me.id)
    }
  }
  menu.onclick = async e => {
    const item = (e.target as HTMLElement).closest('[data-action]') as HTMLElement | null
    if (!item) return
    menu.hidden = true
    switch (item.dataset.action) {
      case 'help': document.dispatchEvent(new CustomEvent('heurion:help')); break
      case 'settings': openSettings(me, api, notify); break
      case 'admin': void openAdmin(me, api, notify); break
      case 'tenant': void openTenant(me, api, notify); break
      case 'invites': void openMyInvites(api, notify); break
      case 'phr': location.href = '/phr'; break
      case 'leave': void leaveHospital(me, api, notify); break
      case 'everywhere':
        await api('/api/auth/logout-everywhere', { method: 'POST' }).catch(() => {})
        signOut()
        break
      case 'readview': document.dispatchEvent(new CustomEvent('heurion:readview')); break
      case 'logout': signOut(); break
    }
  }
}

// —— 已有账户加入医院（双重身份：工作台按医院，知家仍是自己的个人空间）——

interface InviteView { code: string; tenant: string; tenant_id: string; role: 'admin' | 'member'; invited_by: string | null; expires_at: string }

/** 发给我的邀请：菜单里显示数目，页面顶部提醒一次（可「以后再说」）。 */
async function refreshInvites(api: ApiFn, notify: Notify): Promise<void> {
  const list = await api<InviteView[]>('/api/me/invites').catch(() => [] as InviteView[])
  const item = $('userMenuInvites')
  item.hidden = list.length === 0
  item.textContent = list.length ? `医院邀请（${list.length}）` : '医院邀请'
  const bar = $('inviteNudge')
  const key = list.map(i => i.code).join(',')
  let later = ''
  try { later = sessionStorage.getItem('heurion.inviteLater') ?? '' } catch { /* 无痕模式 */ }
  bar.hidden = list.length === 0 || later === key
  if (!list.length) return
  $('inviteNudgeText').textContent = list.length === 1 ? `${list[0]!.tenant} 邀请你加入（${list[0]!.role === 'admin' ? '机构管理员' : '成员'}）。` : `有 ${list.length} 家医院邀请你加入。`
  bar.onclick = e => {
    const t = (e.target as HTMLElement).closest<HTMLElement>('[data-join]')
    if (!t) return
    bar.hidden = true
    if (t.dataset.join === 'view') {
      void (list.length === 1 ? openJoin(list[0]!.code, api, notify) : openMyInvites(api, notify))
    } else { try { sessionStorage.setItem('heurion.inviteLater', key) } catch { /* 无痕模式 */ } }
  }
}

const JOIN_EXPLAIN = `<ul class="join-explain">
    <li>加入后，<b>工作台</b>里的患者、临床研究、科室、机构幻灯片模板都按这家医院走；管理员会把你分进科室，你就能收到发给科室的家庭分享。</li>
    <li>你的<b>个人文档、资料库、记忆</b>仍只属于你，医院管理员看不到。</li>
    <li><b>知家</b>（个人空间）里的家人健康档案不受影响，照常使用。</li>
    <li>同一时间只能加入一家医院；随时可以在头像菜单里「退出医院」。</li>
  </ul>`

/** 接受 / 拒绝一个邀请（邀请链接或按用户名的邀请）。 */
async function openJoin(code: string, api: ApiFn, notify: Notify): Promise<void> {
  let inv: InviteView
  try { inv = await api<InviteView>(`/api/me/invites/${encodeURIComponent(code)}`) } catch (err) { notify((err as Error).message, true); return }
  const dlg = openDialog(`加入「${inv.tenant}」`, `
    <p>${inv.invited_by ? `${esc(inv.invited_by)} ` : ''}邀请你以<b>${inv.role === 'admin' ? '机构管理员' : '成员'}</b>身份加入 <b>${esc(inv.tenant)}</b>。</p>
    ${JOIN_EXPLAIN}
    <p class="muted small">邀请有效期至 ${esc(when(inv.expires_at))}</p>
    <div class="row end"><button data-j="decline">拒绝</button><button data-j="later" class="quiet">以后再说</button><button class="primary" data-j="accept">接受加入</button></div>`)
  dlg.querySelector('.dialog-body')!.addEventListener('click', async e => {
    const b = (e.target as HTMLElement).closest<HTMLElement>('[data-j]')
    if (!b) return
    if (b.dataset.j === 'later') { closeDialog(); return }
    try {
      if (b.dataset.j === 'accept') {
        await api(`/api/me/invites/${encodeURIComponent(code)}/accept`, { method: 'POST' })
        notify(`已加入 ${inv.tenant}`); setTimeout(() => location.reload(), 700)
      } else {
        await api(`/api/me/invites/${encodeURIComponent(code)}/decline`, { method: 'POST' })
        notify('已拒绝'); closeDialog(); void refreshInvites(api, notify)
      }
    } catch (err) { notify((err as Error).message, true) }
  })
}

async function openMyInvites(api: ApiFn, notify: Notify): Promise<void> {
  const list = await api<InviteView[]>('/api/me/invites').catch(() => [] as InviteView[])
  const dlg = openDialog('医院邀请', list.length === 0 ? '<div class="muted">没有待处理的邀请</div>'
    : `<table class="users"><tbody>${list.map(i => `<tr><td><b>${esc(i.tenant)}</b><div class="muted">${i.invited_by ? `${esc(i.invited_by)} 邀请 · ` : ''}${i.role === 'admin' ? '机构管理员' : '成员'} · 有效期至 ${esc(when(i.expires_at))}</div></td>
      <td class="actions"><button class="primary" data-open="${esc(i.code)}">查看</button></td></tr>`).join('')}</tbody></table>`)
  dlg.querySelector('.dialog-body')!.addEventListener('click', e => {
    const code = (e.target as HTMLElement).closest<HTMLElement>('[data-open]')?.dataset.open
    if (code) { closeDialog(); void openJoin(code, api, notify) }
  })
}

async function leaveHospital(me: Me, api: ApiFn, notify: Notify): Promise<void> {
  const name = me.tenant?.name ?? '医院'
  const dlg = openDialog(`退出「${name}」`, `
    <p>退出后工作台回到你的个人空间：</p>
    <ul class="join-explain"><li>本院研究里的成员身份、科室归属会去掉；还负责本院研究的，要先转交给同事。</li>
      <li>本院患者你将看不到（诊疗组记录保留，重新加入后恢复）。</li><li>个人文档和知家不受影响。</li></ul>
    <div class="row end"><button data-l="cancel" class="quiet">取消</button><button class="danger" data-l="leave">退出医院</button></div>`)
  dlg.querySelector('.dialog-body')!.addEventListener('click', async e => {
    const b = (e.target as HTMLElement).closest<HTMLElement>('[data-l]')
    if (!b) return
    if (b.dataset.l === 'cancel') { closeDialog(); return }
    try { await api('/api/tenant/leave', { method: 'POST' }); notify('已退出医院'); setTimeout(() => location.reload(), 700) } catch (err) { notify((err as Error).message, true) }
  })
}

function closeDialog(): void { const d = $('dialog'); d.hidden = true; d.innerHTML = '' }

function openDialog(title: string, body: string, wide = false): HTMLElement {
  const dlg = $('dialog')
  dlg.innerHTML = `<div class="dialog-card${wide ? ' wide' : ''}" role="dialog" aria-modal="true" aria-label="${esc(title)}">
    <div class="dialog-head"><h2>${esc(title)}</h2><button class="quiet" data-close aria-label="关闭">✕</button></div>
    <div class="dialog-body">${body}</div></div>`
  dlg.hidden = false
  const close = () => { dlg.hidden = true; dlg.innerHTML = ''; document.removeEventListener('keydown', onKey) }
  const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close() }
  document.addEventListener('keydown', onKey)
  dlg.onclick = e => { if (e.target === dlg || (e.target as HTMLElement).closest('[data-close]')) close() }
  return dlg
}

function openSettings(me: Me, api: <T = any>(path: string, opts?: RequestInit) => Promise<T>, notify: (msg: string, error?: boolean) => void): void {
  const dlg = openDialog('个人设置', `
    <form id="profileForm" class="form">
      <label>用户名<input type="text" value="${esc(me.username)}" disabled></label>
      <label>显示名<input type="text" name="display_name" value="${esc(me.display_name)}" maxlength="40" required></label>
      <div class="row end"><button class="primary">保存</button></div>
    </form>
    <form id="workEmailForm" class="form">
      <h3>专属工作邮箱 (Heurion Mail)</h3>
      <div class="muted">配置您在院内与多中心科研协作中的专属发件/收件邮箱前缀：</div>
      <label>专属工作邮箱前缀
        <span class="field-row">
          <input type="text" id="workEmailPrefixInput" name="work_email_prefix" value="${esc(me.work_email_prefix || me.username.toLowerCase())}" placeholder="例如：${esc(me.username.toLowerCase())}" maxlength="32" required pattern="[a-zA-Z0-9._-]+">
          <span class="work-email-suffix" style="display:inline-flex;align-items:center;padding:0 8px;font-family:var(--mono);color:var(--muted);background:var(--bg-deep);border:1px solid var(--line);border-left:none;">@heurion.org</span>
        </span>
      </label>
      <div class="muted small work-email-preview">生效邮箱：<strong id="workEmailPreview">${esc(me.work_email || `${(me.work_email_prefix || me.username.toLowerCase())}@heurion.org`)}</strong>（外部真实来信与院内信件均直达此邮箱）</div>
      <div class="form-error" id="workEmailError"></div>
      <div class="row end"><button class="primary" id="workEmailSaveBtn">保存工作邮箱前缀</button></div>
    </form>
    <div class="form prov-settings" id="provSettings">
      <h3>AI 写作保护</h3>
      <label><input type="checkbox" id="provSafeEdits" checked><span>允许 AI 直接对我写的文字做小改动<br><span class="muted small">只限短小、不涉及数字、引用、否定词和措辞强度的改动；关掉后，AI 对你写的文字的任何修改都要你采纳后才生效。</span></span></label>
      <label><input type="checkbox" id="provShade" checked><span>在正文里用底纹标出 AI 写的、还没确认的文字</span></label>
    </div>
    <form id="emailForm" class="form">
      <h3>找回密码邮箱</h3>
      <div class="muted">${me.email ? `已绑定 <b>${esc(me.email)}</b>。忘记密码时可以用它自助找回；要换绑，在下面填新邮箱。` : '还没有绑定邮箱：绑定后忘记密码可以自助找回，否则只能找管理员重置。'}</div>
      <label>${me.email ? '新邮箱' : '邮箱'}<span class="field-row"><input type="text" name="email" inputmode="email" autocomplete="email" required><button type="button" id="emailSend">发送验证码</button></span></label>
      <label>验证码<input type="text" name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="6" required></label>
      <div class="form-error" id="emailError"></div>
      <div class="row end"><button class="primary">绑定</button></div>
    </form>
    <form id="passwordForm" class="form">
      <h3>修改密码</h3>
      <label>当前密码<input type="password" name="current_password" autocomplete="current-password" required></label>
      <label>新密码<input type="password" name="new_password" autocomplete="new-password" required minlength="8"></label>
      <div class="muted">至少 8 位，同时包含字母和数字。修改后其他设备上的登录会失效。</div>
      <div class="form-error" id="passwordError"></div>
      <div class="row end"><button class="primary">修改密码</button></div>
    </form>
    ${me.aegis ? `<div id="aegisGrantsSection" class="form">
      <h3>MCP 访问令牌（外部智能体）</h3>
      <div class="muted small">任何支持 MCP（Streamable HTTP）的智能体或客户端（Claude Code、Cursor、agy 等）都可以用访问令牌接入 Heurion，以你的身份、只在你勾选的模块里操作。写进稿件同样经过平台的写作保护；高风险操作要你在「待确认操作」里批准。</div>
      <div id="aegisGrantsBox" class="muted small" style="margin-top:8px">加载中…</div>
    </div>` : ''}`, true)
  // AI 写作保护（docs/design/PROVENANCE.md）：两个开关，改了立即保存
  const safeBox = dlg.querySelector<HTMLInputElement>('#provSafeEdits')!
  const shadeBox = dlg.querySelector<HTMLInputElement>('#provShade')!
  void api<{ safe_edits: boolean; shade: boolean }>('/api/me/provenance').then(p => { safeBox.checked = p.safe_edits; shadeBox.checked = p.shade }).catch(() => {})
  const saveProv = async (patch: Record<string, boolean>) => {
    try {
      const p = await api<{ safe_edits: boolean; shade: boolean }>('/api/me/provenance', { method: 'PUT', body: JSON.stringify(patch) })
      document.body.classList.toggle('hide-prov', !p.shade)
      const shadeBtn = document.getElementById('provShadeBtn')
      if (shadeBtn) shadeBtn.textContent = p.shade ? '隐藏底纹' : '显示底纹'
      notify('已保存')
    } catch (err) { notify((err as Error).message, true) }
  }
  safeBox.onchange = () => void saveProv({ safe_edits: safeBox.checked })
  shadeBox.onchange = () => void saveProv({ shade: shadeBox.checked })
  dlg.querySelector<HTMLFormElement>('#profileForm')!.onsubmit = async e => {
    e.preventDefault()
    const name = new FormData(e.target as HTMLFormElement).get('display_name') as string
    try {
      await api('/api/me', { method: 'PATCH', body: JSON.stringify({ display_name: name }) })
      $('userName').textContent = name
      notify('已保存')
    } catch (err) { notify((err as Error).message, true) }
  }

  const workEmailForm = dlg.querySelector<HTMLFormElement>('#workEmailForm')!
  const prefixInput = dlg.querySelector<HTMLInputElement>('#workEmailPrefixInput')!
  const previewEl = dlg.querySelector<HTMLElement>('#workEmailPreview')!
  prefixInput.oninput = () => {
    const raw = prefixInput.value.trim().toLowerCase().replace(/[^a-z0-9._-]/g, '')
    previewEl.textContent = `${raw || me.username.toLowerCase()}@heurion.org`
  }
  workEmailForm.onsubmit = async e => {
    e.preventDefault()
    const prefix = prefixInput.value.trim().toLowerCase()
    const errEl = dlg.querySelector('#workEmailError')!
    errEl.textContent = ''
    try {
      const res = await api<{ user: any }>('/api/me', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ work_email_prefix: prefix }),
      })
      me.work_email_prefix = res.user?.work_email_prefix || prefix
      me.work_email = res.user?.work_email || `${prefix}@heurion.org`
      notify(`专属工作邮箱已更新为：${me.work_email}`)
      document.dispatchEvent(new CustomEvent('heurion:user-updated', { detail: me }))
    } catch (err) {
      errEl.textContent = (err as Error).message
    }
  }
  const emailForm = dlg.querySelector<HTMLFormElement>('#emailForm')!
  dlg.querySelector<HTMLButtonElement>('#emailSend')!.onclick = async () => {
    const btn = dlg.querySelector<HTMLButtonElement>('#emailSend')!
    try {
      await api('/api/me/email-code', { method: 'POST', body: JSON.stringify({ email: (emailForm.elements.namedItem('email') as HTMLInputElement).value }) })
      btn.disabled = true
      btn.textContent = '已发送'
      notify('验证码已发送，10 分钟内有效')
      setTimeout(() => { btn.disabled = false; btn.textContent = '重新发送' }, 60_000)
    } catch (err) { dlg.querySelector('#emailError')!.textContent = (err as Error).message }
  }
  emailForm.onsubmit = async e => {
    e.preventDefault()
    const f = new FormData(emailForm)
    try {
      const u = await api('/api/me/email', { method: 'POST', body: JSON.stringify({ email: f.get('email'), code: f.get('code') }) })
      me.email = u.email
      notify('邮箱已绑定')
      openSettings(me, api, notify)
    } catch (err) { dlg.querySelector('#emailError')!.textContent = (err as Error).message }
  }
  dlg.querySelector<HTMLFormElement>('#passwordForm')!.onsubmit = async e => {
    e.preventDefault()
    const f = new FormData(e.target as HTMLFormElement)
    try {
      const r = await api('/api/me', { method: 'PATCH', body: JSON.stringify({ current_password: f.get('current_password'), new_password: f.get('new_password') }) })
      if (r.token) saveToken(r.token)
      notify('密码已修改')
      setTimeout(() => location.reload(), 700)
    } catch (err) { dlg.querySelector('#passwordError')!.textContent = (err as Error).message }
  }
  if (me.aegis) void mountAegisGrants(dlg.querySelector<HTMLElement>('#aegisGrantsBox')!, api, notify)
}

interface AegisGrantItem {
  id: string
  name: string
  token_prefix: string
  aegis_node_pubkey: string | null
  tool_scope: 'all' | 'canvas' | 'clinical' | 'research' | 'readonly'
  /** pat = 个人访问令牌；oauth = MCP 客户端经 OAuth 授权；aap = Aegis-OS 设备码 / AAP-1.0 令牌 */
  kind?: 'pat' | 'oauth' | 'aap'
  /** 实际生效的模块权限（旧授权由 tool_scope 换算） */
  modules: Record<string, 'r' | 'rw'>
  /** 授权了、但所在机构没有允许给外部智能体的模块 */
  blocked_by_org?: string[]
  write_mode: 'direct' | 'tracked'
  created_at: string
  expires_at: string | null
  last_used_at: string | null
  last_agent_id: string | null
  revoked_at: string | null
}

interface AegisModuleItem { id: string; title: string; summary: string; external: 'open' | 'org_opt_in' | 'readonly_default'; org_allowed?: boolean }

/** 签发表单里每个模块的默认权限：默认开放的读写，管理只读，患者 / 影像 / 研究 / 分析默认不开。 */
const MODULE_DEFAULT: Record<AegisModuleItem['external'], '' | 'r' | 'rw'> = { open: 'rw', readonly_default: 'r', org_opt_in: '' }

function modulesLabel(mods: Record<string, 'r' | 'rw'>, catalog: AegisModuleItem[]): string {
  const parts = catalog.filter(m => mods[m.id]).map(m => `${m.title}${mods[m.id] === 'r' ? '（只读）' : ''}`)
  return parts.length ? parts.join('、') : '无'
}

/** OAuth 授权确认：某个 MCP 客户端请求访问 Heurion，用户逐个模块选择后批准或拒绝，然后跳回客户端。 */
async function openMcpConsent(id: string, api: <T = any>(path: string, opts?: RequestInit) => Promise<T>, notify: (msg: string, error?: boolean) => void): Promise<void> {
  let req: { client_name: string; redirect_host: string; requested: Record<string, 'r' | 'rw'>; modules: AegisModuleItem[] }
  try { req = await api(`/api/oauth/requests/${encodeURIComponent(id)}`) } catch (err) { notify((err as Error).message, true); return }
  const dlg = openDialog('授权 MCP 客户端', `
    <p><b>${esc(req.client_name)}</b> 请求以你的身份访问 Heurion。批准后会跳回 <code>${esc(req.redirect_host)}</code>。</p>
    <p class="muted small">它只能使用下面勾选的模块，权限不超过你本人；写进稿件同样经过平台的写作保护，高风险操作仍要你在「待确认操作」里批准。授权可随时在「设置 → MCP 访问令牌」里吊销。</p>
    <form id="mcpConsentForm" class="form">
      <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:6px">
        ${req.modules.map(m => `
          <label class="small" title="${esc(m.summary)}" style="display:flex;align-items:center;gap:6px">
            <span style="flex:1">${esc(m.title)}</span>
            ${m.org_allowed === false ? '<span class="muted small" title="机构管理员在机构设置里开启后才能授权">机构未开启</span>' : `<select name="module_${esc(m.id)}" aria-label="${esc(m.title)} 权限">
              <option value=""${!req.requested[m.id] ? ' selected' : ''}>不开放</option>
              <option value="r"${req.requested[m.id] === 'r' ? ' selected' : ''}>只读</option>
              <option value="rw"${req.requested[m.id] === 'rw' ? ' selected' : ''}>读写</option>
            </select>`}
          </label>`).join('')}
      </div>
      <div class="row end" style="gap:8px;margin-top:12px"><button type="button" id="mcpConsentDeny">拒绝</button><button class="primary" type="submit">批准</button></div>
    </form>`)
  const form = dlg.querySelector<HTMLFormElement>('#mcpConsentForm')!
  const decide = async (approve: boolean) => {
    const f = new FormData(form)
    const modules = Object.fromEntries(req.modules.map(m => [m.id, String(f.get(`module_${m.id}`) ?? '')]).filter(([, v]) => v))
    if (approve && !Object.keys(modules).length) { notify('至少选一个模块', true); return }
    form.querySelectorAll('button').forEach(b => { b.disabled = true })
    try {
      const r = await api<{ redirect: string }>(`/api/oauth/requests/${encodeURIComponent(id)}/decision`, { method: 'POST', body: JSON.stringify({ approve, modules }) })
      location.href = r.redirect
    } catch (err) {
      notify((err as Error).message, true)
      form.querySelectorAll('button').forEach(b => { b.disabled = false })
    }
  }
  form.onsubmit = e => { e.preventDefault(); void decide(true) }
  dlg.querySelector<HTMLButtonElement>('#mcpConsentDeny')!.onclick = () => void decide(false)
}

async function mountAegisGrants(
  box: HTMLElement,
  api: <T = any>(path: string, opts?: RequestInit) => Promise<T>,
  notify: (msg: string, error?: boolean) => void,
): Promise<void> {
  let newlyIssuedToken: string | null = null
  const urlDeviceCode = new URLSearchParams(location.search).get('aegis_device')?.trim() ?? ''
  const render = async () => {
    const res = await api<{ grants: AegisGrantItem[]; modules?: AegisModuleItem[] }>('/api/me/mcp-tokens').catch(() => ({ grants: [], modules: [] }))
    const grants = res.grants ?? []
    const catalog = res.modules ?? []
    box.className = ''
    box.innerHTML = `
      <form id="aegisGrantIssueForm" class="inline-form" style="display:flex;flex-wrap:wrap;gap:8px;margin-bottom:10px">
        <input type="text" name="name" placeholder="令牌名称（如：Claude Code / 实验室 Mac）" maxlength="60" required style="flex:1 1 200px">
        <div class="aegis-modules" style="flex:1 1 100%;display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:6px">
          ${catalog.map(m => `
            <label class="small" title="${esc(m.summary)}" style="display:flex;align-items:center;gap:6px">
              <span style="flex:1">${esc(m.title)}</span>
              ${m.org_allowed === false ? '<span class="muted small" title="机构管理员在机构设置里开启后才能授权">机构未开启</span>' : `<select name="module_${esc(m.id)}" aria-label="${esc(m.title)} 权限">
                <option value=""${MODULE_DEFAULT[m.external] === '' ? ' selected' : ''}>不开放</option>
                <option value="r"${MODULE_DEFAULT[m.external] === 'r' ? ' selected' : ''}>只读</option>
                <option value="rw"${MODULE_DEFAULT[m.external] === 'rw' ? ' selected' : ''}>读写</option>
              </select>`}
            </label>`).join('')}
        </div>
        <select name="write_mode" aria-label="写入模式">
          <option value="tracked">留痕修订 (tracked)</option>
          <option value="direct">直接生效 (direct)</option>
        </select>
        <button class="primary" type="submit">签发访问令牌</button>
      </form>
      ${newlyIssuedToken ? `
        <div class="invite-link" style="margin-bottom:10px">
          <div class="muted small">新签发的访问令牌（请立即复制，关闭后不再显示明文）。MCP 地址：<code>${esc(location.origin)}/api/mcp</code>（全部已授权模块），或 <code>${esc(location.origin)}/api/mcp/&lt;模块&gt;</code>；请求头 <code>Authorization: Bearer &lt;令牌&gt;</code>。</div>
          <div class="field-row" style="margin-top:4px">
            <input type="text" id="aegisIssuedTokenInput" readonly value="${esc(newlyIssuedToken)}">
            <button type="button" id="aegisCopyTokenBtn">复制令牌</button>
            <button type="button" class="primary" id="aegisCopyCmdBtn">复制 Claude Code 接入命令</button>
          </div>
        </div>
      ` : ''}
      <details style="margin-bottom:10px"${urlDeviceCode ? ' open' : ''}><summary class="muted small">经 Aegis-OS 接入（设备码，AAP-1.0 兼容方式，计划停用）</summary>
        <form id="aegisDeviceApproveForm" class="inline-form" style="display:flex;flex-wrap:wrap;gap:8px;margin-top:6px">
          <input type="text" name="user_code" placeholder="输入终端显示的 8 位设备码（如 HEUR-8492-K7QW）" value="${esc(urlDeviceCode)}" maxlength="16" required style="flex:1 1 220px;font-family:var(--mono);text-transform:uppercase">
          <button class="primary" type="submit">确认设备码绑定</button>
        </form>
      </details>
      ${grants.length === 0
        ? '<div class="muted small">还没有签发过访问令牌。</div>'
        : `<table class="users">
            <thead><tr><th>令牌名称</th><th>模块权限 / 写模式</th><th>最近调用 Agent</th><th>状态</th><th></th></tr></thead>
            <tbody>${grants.map(g => `
              <tr data-gid="${esc(g.id)}" class="${g.revoked_at ? 'disabled' : ''}">
                <td>
                  <b>${esc(g.name)}</b>
                  <div class="muted small" style="font-family:var(--mono)">${esc(g.token_prefix)}…${g.kind === 'aap' ? ' · Aegis-OS（AAP）' : g.kind === 'oauth' ? ' · OAuth 授权（自动续期）' : ''}${g.aegis_node_pubkey ? ' · 已绑节点公钥' : ''}</div>
                </td>
                <td class="small">${esc(modulesLabel(g.modules ?? {}, catalog))}${g.blocked_by_org?.length ? `<div class="muted small">机构未开启：${esc(catalog.filter(m => g.blocked_by_org!.includes(m.id)).map(m => m.title).join('、'))}（暂不可用）</div>` : ''}<div class="muted small">${g.write_mode === 'tracked' ? '留痕修订' : '直接写入'}</div></td>
                <td class="muted small">${g.last_agent_id ? `<code>${esc(g.last_agent_id)}</code><br>${when(g.last_used_at)}` : '尚未使用'}</td>
                <td>${g.revoked_at ? '<span class="pill off">已吊销</span>' : '<span class="pill ok">生效中</span>'}</td>
                <td class="actions">${g.revoked_at ? '' : `<button type="button" class="danger" data-revoke-grant="${esc(g.id)}">吊销</button>`}</td>
              </tr>`).join('')}
            </tbody>
          </table>`}
    `
    const deviceForm = box.querySelector<HTMLFormElement>('#aegisDeviceApproveForm')
    if (deviceForm) {
      deviceForm.onsubmit = async e => {
        e.preventDefault()
        const f = new FormData(deviceForm)
        const userCode = String(f.get('user_code') ?? '').trim().toUpperCase()
        if (!userCode) return
        try {
          await api('/api/aegis/auth/device/approve', {
            method: 'POST',
            body: JSON.stringify({ user_code: userCode }),
          })
          notify(`已确认绑定终端设备码 ${userCode}，终端将自动完成登录`)
          deviceForm.reset()
          await render()
        } catch (err) {
          notify((err as Error).message, true)
        }
      }
    }
    const form = box.querySelector<HTMLFormElement>('#aegisGrantIssueForm')
    if (form) {
      form.onsubmit = async e => {
        e.preventDefault()
        const f = new FormData(form)
        try {
          const issued = await api<{ token: string }>('/api/me/mcp-tokens', {
            method: 'POST',
            body: JSON.stringify({
              name: String(f.get('name') ?? '').trim(),
              modules: Object.fromEntries(catalog.map(m => [m.id, String(f.get(`module_${m.id}`) ?? '')]).filter(([, v]) => v)),
              write_mode: String(f.get('write_mode') ?? 'tracked'),
            }),
          })
          newlyIssuedToken = issued.token
          notify('已签发访问令牌')
          await render()
        } catch (err) {
          notify((err as Error).message, true)
        }
      }
    }
    box.querySelector<HTMLButtonElement>('#aegisCopyTokenBtn')?.addEventListener('click', async () => {
      if (!newlyIssuedToken) return
      await navigator.clipboard.writeText(newlyIssuedToken).catch(() => {})
      notify('已复制访问令牌')
    })
    box.querySelector<HTMLButtonElement>('#aegisCopyCmdBtn')?.addEventListener('click', async () => {
      if (!newlyIssuedToken) return
      const cmd = `claude mcp add --transport http heurion ${location.origin}/api/mcp --header "Authorization: Bearer ${newlyIssuedToken}"`
      await navigator.clipboard.writeText(cmd).catch(() => {})
      notify('已复制 Claude Code 接入命令')
    })
    box.querySelectorAll<HTMLButtonElement>('[data-revoke-grant]').forEach(btn => {
      btn.onclick = async () => {
        const gid = btn.dataset.revokeGrant
        if (!gid) return
        try {
          await api(`/api/me/mcp-tokens/${encodeURIComponent(gid)}`, { method: 'DELETE' })
          notify('已吊销该访问令牌，立即失效')
          await render()
        } catch (err) {
          notify((err as Error).message, true)
        }
      }
    })
  }
  await render()
}

async function openAdmin(me: Me, api: <T = any>(path: string, opts?: RequestInit) => Promise<T>, notify: (msg: string, error?: boolean) => void): Promise<void> {
  const dlg = openDialog('平台运营', `
    <div class="org-tabs" id="adminTabs">
      <button class="org-tab active" data-tab="tenants">${icon('building')} 机构大盘</button>
      <button class="org-tab" data-tab="users">${icon('users')} 全局用户</button>
      <button class="org-tab" data-tab="settings">${icon('template')} 实例设置</button>
      <button class="org-tab" data-tab="audit">${icon('shield')} 全局审计</button>
      <button class="org-tab" data-tab="surveys">${icon('chart')} 研究问卷</button>
      <button class="org-tab" data-tab="reviewq">${icon('microscope')} 审稿质量</button>
    </div>
    <div class="org-panel" id="tabAdminTenants">
      <div id="platformTenants" class="muted">加载中…</div>
    </div>
    <div class="org-panel" id="tabAdminUsers" hidden>
      <div class="member-search-row">
        <input type="search" id="adminUserSearch" class="member-search-input" placeholder="按姓名、用户名或机构筛选用户..." autocomplete="off">
      </div>
      <div id="adminUsers" class="muted">加载中…</div>
    </div>
    <div class="org-panel" id="tabAdminSettings" hidden>
      <div id="adminSettings" class="admin-settings"></div>
    </div>
    <div class="org-panel" id="tabAdminAudit" hidden>
      ${AUDIT_HTML}
    </div>
    <div class="org-panel" id="tabAdminSurveys" hidden>
      <div id="adminSurveys" class="admin-surveys">加载中…</div>
      <div id="adminExpertReviews" class="admin-surveys">加载中…</div>
    </div>
    <div class="org-panel" id="tabAdminReviewQ" hidden>
      <div id="adminReviewQ" class="admin-surveys">加载中…</div>
    </div>`, true)

  const tabs = dlg.querySelectorAll<HTMLButtonElement>('#adminTabs .org-tab')
  const panels: Record<string, HTMLElement> = {
    tenants: dlg.querySelector('#tabAdminTenants')!,
    users: dlg.querySelector('#tabAdminUsers')!,
    settings: dlg.querySelector('#tabAdminSettings')!,
    audit: dlg.querySelector('#tabAdminAudit')!,
    surveys: dlg.querySelector('#tabAdminSurveys')!,
    reviewq: dlg.querySelector('#tabAdminReviewQ')!,
  }
  tabs.forEach(btn => btn.addEventListener('click', () => {
    const t = btn.dataset.tab!
    tabs.forEach(b => b.classList.toggle('active', b === btn))
    Object.entries(panels).forEach(([k, p]) => { p.hidden = k !== t })
  }))

  void renderTenants(dlg, me, api, notify).catch(err => notify((err as Error).message, true))
  mountAudit(dlg, '/api/admin/audit', api, notify)
  // 实例设置：记忆总开关（停用会删除所有用户的记忆，页内二次确认）
  const renderSettings = async () => {
    const st = await api<{ memory_enabled: boolean }>('/api/admin/settings')
    const box = dlg.querySelector('#adminSettings')!
    box.innerHTML = `<label class="toggle"><input type="checkbox" id="adminMemory" ${st.memory_enabled ? 'checked' : ''}> 本实例启用记忆</label>
      <span class="muted small">AI 记住用户确认过的偏好与事实；停用会删除所有用户的记忆。</span>`
    const cb = box.querySelector<HTMLInputElement>('#adminMemory')!
    cb.onchange = async e => {
      e.stopPropagation()
      if (cb.checked) { await api('/api/admin/settings', { method: 'PUT', body: JSON.stringify({ memory_enabled: true }) }); notify('已启用记忆'); return }
      cb.checked = true
      box.insertAdjacentHTML('beforeend', `<div class="danger-confirm" id="memOffConfirm">停用后所有用户的记忆会被<b>彻底删除</b>，重新启用后从头开始。
        <button class="danger" id="memOffYes">停用并删除</button><button id="memOffNo">取消</button></div>`)
      box.querySelector<HTMLButtonElement>('#memOffNo')!.onclick = () => box.querySelector('#memOffConfirm')?.remove()
      box.querySelector<HTMLButtonElement>('#memOffYes')!.onclick = async () => {
        const r = await api<{ deleted: number }>('/api/admin/settings', { method: 'PUT', body: JSON.stringify({ memory_enabled: false }) })
        notify(`已停用记忆，删除 ${r.deleted} 条`)
        await renderSettings()
      }
    }
  }
  void renderSettings().catch(err => notify((err as Error).message, true))
  // 研究问卷：官网 /survey 收到的匿名答卷，管理员导出 CSV / JSON
  const renderSurveys = async () => {
    const st = await api<{ id: string; version: string; count: number; latest: string | null }>('/api/admin/surveys/clinician-writing')
    const box = dlg.querySelector('#adminSurveys')!
    const latest = st.latest ? new Date(st.latest).toLocaleString('zh-CN', { hour12: false }) : '—'
    box.innerHTML = `<div><b>医生科研写作与 AI 使用</b> <span class="muted small">题目版本 ${st.version}</span></div>
      <div class="muted small">已收到 <b>${st.count}</b> 份答卷 · 最近一份 ${latest} · 问卷地址 <a href="/survey" target="_blank" rel="noopener">${location.origin}/survey</a></div>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <button id="surveyCsv" ${st.count ? '' : 'disabled'}>${icon('download')} 导出 CSV</button>
        <button id="surveyJson" ${st.count ? '' : 'disabled'}>${icon('download')} 导出 JSON</button>
      </div>
      <span class="muted small">CSV 每份答卷一行，多选题每个选项一列（选了记 1），可直接用 Excel、SPSS 或 R 打开；JSON 带题目原文。</span>`
    const save = async (format: 'csv' | 'json') => {
      try {
        const r = await api<{ filename: string; mime: string; count: number; content: string }>(`/api/admin/surveys/clinician-writing/export?format=${format}`)
        const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob([r.content], { type: r.mime })), download: r.filename })
        a.click()
        setTimeout(() => URL.revokeObjectURL(a.href), 10_000)
        notify(`已导出 ${r.count} 份答卷`)
      } catch (err) { notify((err as Error).message, true) }
    }
    box.querySelector<HTMLButtonElement>('#surveyCsv')!.onclick = () => void save('csv')
    box.querySelector<HTMLButtonElement>('#surveyJson')!.onclick = () => void save('json')
  }
  void renderSurveys().catch(err => notify((err as Error).message, true))
  // 专家审阅页（review/expert-review.ts）：上传题目包与私密参考对照表，自动存库；新建时私密链接只显示这一次；支持按单份或全部汇总导出 CSV / JSON
  const renderExpertReviews = async () => {
    const list = await api<Array<{ id: string; title: string; created_at: string; updated_at: string; answers: number; has_reference_key?: boolean; last_answer_at?: string | null; progress?: { answered: number; total: number } }>>('/api/admin/expert-reviews')
    const box = dlg.querySelector('#adminExpertReviews')!
    const t = (s: string) => new Date(s).toLocaleString('zh-CN', { hour12: false })
    const totalAnswers = list.reduce((s, r) => s + r.answers, 0)
    const keysCount = list.filter(r => r.has_reference_key).length
    box.innerHTML = `<div><b>专家审阅</b> <span class="muted small">给受邀医生的私密页面：凭链接免登录作答，答案与参考对照表均存后台库（不进 git）</span></div>
      <div class="muted small">共 <b>${list.length}</b> 份审阅 · 已收 <b>${totalAnswers}</b> 条答案 · 已绑定参考对照表 <b>${keysCount}</b>/${list.length}</div>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <button id="erNew">新建专家审阅…</button>
        <button id="erAllCsv" ${list.length ? '' : 'disabled'}>${icon('download')} 汇总导出 CSV</button>
        <button id="erAllJson" ${list.length ? '' : 'disabled'}>${icon('download')} 汇总导出 JSON</button>
      </div>
      <span class="muted small">CSV 每题一行（UTF-8 BOM），自动拼接后台已存的参考结果对照列，可直接用 Excel、SPSS 或 R 打开；JSON 含题目原文、答案与对照表。</span>
      ${list.length ? `<table class="mini-table"><tbody>${list.map(r => {
        const progText = r.progress ? `必答 ${r.progress.answered}/${r.progress.total}` : `已答 ${r.answers} 问`
        const lastText = r.last_answer_at ? ` · 最近作答 ${t(r.last_answer_at)}` : ''
        const keyBadge = r.has_reference_key ? '<span style="color:var(--green,#1B6B4A)">已存参考对照表</span>' : '<span class="muted">未传参考对照表</span>'
        return `<tr data-er="${esc(r.id)}">
          <td>${esc(r.title)}<div class="muted small">建于 ${t(r.created_at)} · 更新于 ${t(r.updated_at)} · ${progText}（共 ${r.answers} 条）${lastText} · ${keyBadge}</div></td>
          <td style="white-space:nowrap">
            <button data-act="replace">替换题目</button>
            <button data-act="key">上传参考结果</button>
            <button data-act="csv">${icon('download')} CSV</button>
            <button data-act="json">${icon('download')} JSON</button>
          </td></tr>`
      }).join('')}</tbody></table>` : '<div class="muted small">还没有专家审阅</div>'}
      <div id="erLink" hidden></div>
      <input type="file" id="erFile" accept="application/json,.json" hidden>`
    const file = box.querySelector<HTMLInputElement>('#erFile')!
    let mode: 'new' | 'replace' | 'key' = 'new'
    let target: string | null = null
    const pick = (m: 'new' | 'replace' | 'key', id: string | null) => { mode = m; target = id; file.value = ''; file.click() }
    const exportReview = async (format: 'csv' | 'json', id?: string) => {
      try {
        const qs = new URLSearchParams({ format, ...(id ? { id } : {}) }).toString()
        const r = await api<{ filename: string; mime: string; reviews_count: number; count: number; content: string }>(`/api/admin/expert-reviews/export?${qs}`)
        const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob([r.content], { type: r.mime })), download: r.filename })
        a.click()
        setTimeout(() => URL.revokeObjectURL(a.href), 10_000)
        notify(`已导出 ${r.reviews_count} 份审阅共 ${r.count} 条答案`)
      } catch (err) { notify((err as Error).message, true) }
    }
    box.querySelector<HTMLButtonElement>('#erNew')!.onclick = () => pick('new', null)
    box.querySelector<HTMLButtonElement>('#erAllCsv')!.onclick = () => void exportReview('csv')
    box.querySelector<HTMLButtonElement>('#erAllJson')!.onclick = () => void exportReview('json')
    file.onchange = async () => {
      const f = file.files?.[0]
      if (!f) return
      try {
        const parsed = JSON.parse(await f.text()) as unknown
        if (mode === 'key' && target) {
          const r = await api<{ id: string; has_reference_key: boolean; keys: number }>(`/api/admin/expert-reviews/${encodeURIComponent(target)}/reference-key`, { method: 'PUT', body: JSON.stringify(parsed) })
          await renderExpertReviews()
          notify(r.has_reference_key ? `已存后台对照表（${r.keys} 条键，盲评链接不可见）` : '已清空参考对照表')
          return
        }
        const body = parsed as Record<string, unknown>
        if (mode === 'replace' && target) body.id = target
        const r = await api<{ id: string; token?: string; path?: string; replaced?: boolean; has_reference_key?: boolean }>('/api/admin/expert-reviews', { method: 'POST', body: JSON.stringify(body) })
        await renderExpertReviews()
        if (r.path) {
          // 链接只在这里显示一次（服务器只存哈希）：请复制后发给医生
          const url = `${location.origin}${r.path}`
          const link = box.querySelector<HTMLElement>('#erLink')!
          link.hidden = false
          link.innerHTML = `<div class="danger-confirm">医生的私密链接只显示这一次，请现在复制并妥善发送：<br><code style="word-break:break-all">${esc(url)}</code><br><button id="erCopy">复制链接</button></div>`
          link.querySelector<HTMLButtonElement>('#erCopy')!.onclick = () => void navigator.clipboard.writeText(url).then(() => notify('已复制'))
        } else notify(`题目已替换，链接和已填答案不变${r.has_reference_key ? '（参考对照表已在后台保存）' : ''}`)
      } catch (err) { notify((err as Error).message, true) }
    }
    box.querySelectorAll<HTMLTableRowElement>('tr[data-er]').forEach(row => {
      const id = row.dataset.er!
      row.querySelector<HTMLButtonElement>('[data-act="replace"]')!.onclick = () => pick('replace', id)
      row.querySelector<HTMLButtonElement>('[data-act="key"]')!.onclick = () => pick('key', id)
      row.querySelector<HTMLButtonElement>('[data-act="csv"]')!.onclick = () => void exportReview('csv', id)
      row.querySelector<HTMLButtonElement>('[data-act="json"]')!.onclick = () => void exportReview('json', id)
    })
  }
  void renderExpertReviews().catch(err => notify((err as Error).message, true))
  // 审稿质量（docs/design/REVIEW_QUALITY.md）：由真实审稿与医生对意见的处理统计，不另跑测试集
  const renderReviewQuality = async () => {
    const q = await api<any>('/api/admin/review-quality?days=30')
    const box = dlg.querySelector('#adminReviewQ')!
    const n = (x: number | null, d = 1) => x === null || x === undefined ? '—' : Number(x).toFixed(d)
    const pct = (x: number | null) => x === null || x === undefined ? '—' : `${Math.round(x * 100)}%`
    const f = q.findings
    box.innerHTML = `${q.alert ? `<div class="danger-confirm">${esc(q.alert)}</div>` : ''}
      <div><b>最近 ${q.days} 天</b> <span class="muted small">共 ${q.runs} 次审稿${q.errors ? `，${q.errors} 次出错` : ''}；模型 ${esc(q.models.join('、') || '—')}；开着深度思考的占 ${pct(q.thinking_share)}</span></div>
      <table class="mini-table"><tbody>
        <tr><td>中位耗时</td><td>${n(q.median_duration_s, 0)} 秒（每千字 ${n(q.median_ms_per_k / 1000)} 秒）</td></tr>
        <tr><td>每千字输出 token</td><td>${n(q.median_out_tokens_per_k, 0)}</td></tr>
        <tr><td>每千字意见数</td><td>${n(q.median_comments_per_k, 2)}</td></tr>
        <tr><td>覆盖范围</td><td>章节 ${q.coverage.sections}/${q.coverage.sections_total}，表格 ${q.coverage.tables}/${q.coverage.tables_total}</td></tr>
        <tr><td>意见结局</td><td>共 ${f.total} 条：采纳 ${f.accepted}，驳回 ${f.rejected}，解决但没改 ${f.dismissed}，未处理 ${f.open}</td></tr>
        <tr><td>精确率（下限）</td><td>${pct(f.precision)} <span class="muted small">明确表态的意见里被采纳的比例</span></td></tr>
      </tbody></table>
      ${q.by_category.length ? `<div class="muted small">按类别</div><table class="mini-table"><thead><tr><th>类别</th><th>采纳</th><th>驳回</th><th>没改</th><th>未处理</th></tr></thead><tbody>${q.by_category.map((c: any) => `<tr><td>${esc(c.category)}</td><td>${c.accepted}</td><td>${c.rejected}</td><td>${c.dismissed}</td><td>${c.open}</td></tr>`).join('')}</tbody></table>` : ''}
      ${q.daily.length ? `<div class="muted small">每天（中位数，每千字）</div><table class="mini-table"><thead><tr><th>日期</th><th>次数</th><th>耗时 秒</th><th>输出 token</th><th>意见</th><th>思考</th></tr></thead><tbody>${q.daily.slice(-14).reverse().map((d: any) => `<tr><td>${d.day}</td><td>${d.runs}</td><td>${n(d.median_ms_per_k / 1000)}</td><td>${n(d.median_out_tokens_per_k, 0)}</td><td>${n(d.median_comments_per_k, 2)}</td><td>${pct(d.thinking_share)}</td></tr>`).join('')}</tbody></table>` : ''}
      <span class="muted small">召回率无法只靠医生的操作测出（没报的问题医生不会去处理），这里不显示；漏报信号在下一步加入。</span>`
  }
  void renderReviewQuality().catch(err => notify((err as Error).message, true))
  const render = async () => {
    const users: any[] = await api('/api/admin/users')
    dlg.querySelector('#adminUsers')!.outerHTML = `<table class="users" id="adminUsers">
      <thead><tr><th>用户</th><th>机构</th><th>平台角色</th><th>状态</th><th>文档</th><th>最近登录</th><th></th></tr></thead>
      <tbody>${users.map(u => `<tr data-uid="${esc(u.id)}" class="${u.status === 'disabled' ? 'disabled' : ''}">
        <td><b>${esc(u.display_name)}</b><div class="muted">${esc(u.username)}${u.imported ? ' · 从 1.0 导入' : ''}${u.id === me.id ? ' · 我' : ''}</div></td>
        <td>${esc(u.tenant)}</td>
        <td><select data-field="role"><option value="user"${u.role === 'user' ? ' selected' : ''}>普通用户</option><option value="admin"${u.role === 'admin' ? ' selected' : ''}>平台运营</option></select></td>
        <td>${u.status === 'active' ? '<span class="pill ok">正常</span>' : '<span class="pill off">已停用</span>'}</td>
        <td>${u.doc_count}</td>
        <td class="muted">${u.last_login_at ? new Date(u.last_login_at).toLocaleString('zh-CN', { hour12: false }) : '—'}</td>
        <td class="actions"><div class="actions-row">
          <button data-act="${u.status === 'active' ? 'disable' : 'enable'}">${u.status === 'active' ? '停用' : '启用'}</button>
          <button data-act="reset">重置密码</button>
          <button data-act="logout" title="让该用户所有设备上的登录失效">强制下线</button>
        </div></td></tr>`).join('')}</tbody></table>`

    const searchInput = dlg.querySelector<HTMLInputElement>('#adminUserSearch')
    if (searchInput) {
      searchInput.oninput = () => {
        const q = searchInput.value.trim().toLowerCase()
        dlg.querySelectorAll<HTMLElement>('#adminUsers tbody tr').forEach(tr => {
          if (tr.classList.contains('reset-row')) return
          const text = tr.innerText.toLowerCase()
          tr.hidden = Boolean(q && !text.includes(q))
        })
      }
    }
  }
  await render().catch(err => notify((err as Error).message, true))
  dlg.onchange = async e => {
    const sel = e.target as HTMLSelectElement
    const uid = (sel.closest('[data-uid]') as HTMLElement | null)?.dataset.uid
    if (!uid || sel.dataset.field !== 'role') return
    try { await api(`/api/admin/users/${uid}`, { method: 'PATCH', body: JSON.stringify({ role: sel.value }) }); notify('角色已更新') } catch (err) { notify((err as Error).message, true) }
    await render()
  }
  dlg.addEventListener('click', async e => {
    const btn = (e.target as HTMLElement).closest('[data-act]') as HTMLElement | null
    const uid = (btn?.closest('[data-uid]') as HTMLElement | null)?.dataset.uid
    if (!btn || !uid) return
    try {
      if (btn.dataset.act === 'disable' || btn.dataset.act === 'enable') {
        await api(`/api/admin/users/${uid}`, { method: 'PATCH', body: JSON.stringify({ status: btn.dataset.act === 'disable' ? 'disabled' : 'active' }) })
        notify(btn.dataset.act === 'disable' ? '已停用，该用户的登录立即失效' : '已启用')
      } else if (btn.dataset.act === 'reset') {
        const row = btn.closest('tr')!
        const box = document.createElement('tr')
        box.className = 'reset-row'
        box.innerHTML = `<td colspan="7"><form class="inline-form"><input type="text" name="pw" placeholder="新密码（至少 8 位，含字母和数字）" required minlength="8"><button class="primary">设置</button></form></td>`
        row.after(box)
        box.querySelector('form')!.onsubmit = async ev => {
          ev.preventDefault()
          const pw = (box.querySelector('input') as HTMLInputElement).value
          try { await api(`/api/admin/users/${uid}/reset-password`, { method: 'POST', body: JSON.stringify({ password: pw }) }); notify('密码已重置，请告知该用户'); box.remove() } catch (err) { notify((err as Error).message, true) }
        }
        return
      } else if (btn.dataset.act === 'logout') {
        await api(`/api/admin/users/${uid}/logout`, { method: 'POST' })
        notify('已让该用户所有设备下线')
      }
    } catch (err) { notify((err as Error).message, true) }
    await render()
  })
}

const AUDIT_HTML = '<div class="audit"><div class="row"><span class="eyebrow">审计日志</span><span class="grow"></span><input id="auditActor" type="search" placeholder="按用户名筛选" autocomplete="off"><select id="auditAction"><option value="">全部操作</option><option value="auth.">登录与账户</option><option value="aegis.">Aegis-OS 智能体授权与租约</option><option value="doc.">文档（导出、删除）</option><option value="kb.">参考资料</option><option value="dataset.">数据</option><option value="memory.">记忆</option><option value="tenant.">机构管理</option><option value="admin.">平台运营</option><option value="platform.">机构开停</option></select></div><div id="auditList" class="muted">加载中…</div><button id="auditMore" hidden>更早的记录</button></div>'

/** 审计日志列表（平台运营看全部，机构管理员看本机构）。 */
function mountAudit(dlg: HTMLElement, endpoint: string, api: <T = any>(path: string, opts?: RequestInit) => Promise<T>, notify: (msg: string, error?: boolean) => void): void {
  // 审计日志：谁、什么时候、从哪里、对什么做了什么
  const AUDIT_LABEL: Record<string, string> = {
    'auth.login': '登录', 'auth.login_failed': '登录失败', 'auth.register': '注册', 'auth.register_failed': '注册失败',
    'auth.reset_password': '找回密码', 'auth.reset_password_failed': '找回密码失败', 'auth.logout_everywhere': '退出所有设备',
    'account.update': '修改个人资料', 'account.bind_email': '绑定邮箱',
    'aegis.grant_issue': '签发 Aegis 终端授权', 'aegis.grant_revoke': '吊销 Aegis 终端授权',
    'aegis.device_approve': '确认 Aegis 终端设备码绑定',
    'aegis.lease_approve': '批准 Aegis 提权租约', 'aegis.lease_reject': '拒绝 Aegis 提权租约',
    'doc.export': '导出文档', 'doc.trash': '移到回收站', 'doc.purge': '彻底删除文档', 'doc.restore': '恢复文档', 'project.delete': '删除项目',
    'kb.download': '下载资料原文', 'kb.delete': '删除资料', 'memory.clear': '清空记忆', 'memory.export': '导出记忆', 'memory.import': '导入记忆',
    'dataset.upload': '上传数据', 'dataset.delete': '删除数据', 'dataset.phi_resolve': '处理身份信息列',
    'tenant.update': '修改机构设置', 'tenant.member_update': '修改成员', 'tenant.invite': '发出邀请', 'tenant.invite_revoke': '撤销邀请',
    'platform.tenant_create': '新建机构', 'platform.tenant_status': '停用 / 恢复机构',
    'admin.user_update': '修改用户', 'admin.user_reset_password': '重置用户密码', 'admin.user_logout': '强制下线', 'admin.settings': '修改实例设置',
  }
  let auditRows: any[] = []
  const loadAudit = async (more = false) => {
    const q = new URLSearchParams()
    const actor = (dlg.querySelector('#auditActor') as HTMLInputElement).value.trim()
    const action = (dlg.querySelector('#auditAction') as HTMLSelectElement).value
    if (actor) q.set('actor', actor)
    if (action) q.set('action', action)
    if (more && auditRows.length) q.set('before', String(auditRows.at(-1).id))
    const rows: any[] = await api(`${endpoint}?${q}`)
    auditRows = more ? [...auditRows, ...rows] : rows
    const box = dlg.querySelector('#auditList')!
    box.className = auditRows.length ? '' : 'muted'
    box.innerHTML = auditRows.length === 0 ? '没有记录' : `<table class="users audit-table"><thead><tr><th>时间</th><th>用户</th><th>操作</th><th>对象</th><th>来源 IP</th></tr></thead><tbody>${auditRows.map(r =>
      `<tr class="${r.status >= 400 || /failed/.test(r.action) ? 'audit-failed' : ''}"><td class="muted">${new Date(r.at).toLocaleString('zh-CN', { hour12: false })}</td><td>${esc(r.actor_name ?? '—')}</td><td>${esc(AUDIT_LABEL[r.action] ?? r.action)}${r.status >= 400 ? ` <span class="muted">(${r.status})</span>` : ''}</td><td class="muted">${esc(r.target ?? r.detail ?? '')}</td><td class="muted">${esc(r.ip ?? '')}</td></tr>`).join('')}</tbody></table>`
    ;(dlg.querySelector('#auditMore') as HTMLElement).hidden = rows.length < 100
  }
  void loadAudit().catch(err => notify((err as Error).message, true))
  let auditTimer: ReturnType<typeof setTimeout> | undefined
  dlg.querySelector('#auditActor')!.addEventListener('input', () => { clearTimeout(auditTimer); auditTimer = setTimeout(() => void loadAudit(), 300) })
  dlg.querySelector('#auditAction')!.addEventListener('change', e => { e.stopPropagation(); void loadAudit() })
  ;(dlg.querySelector('#auditMore') as HTMLButtonElement).onclick = () => void loadAudit(true)
}

type ApiFn = <T = any>(path: string, opts?: RequestInit) => Promise<T>
type Notify = (msg: string, error?: boolean) => void
const when = (t: string | null) => t ? new Date(t).toLocaleString('zh-CN', { hour12: false }) : '—'

/** 平台运营：机构列表、新建机构（得到首位管理员的邀请链接）、停用 / 恢复。 */
async function renderTenants(dlg: HTMLElement, me: Me, api: ApiFn, notify: Notify): Promise<void> {
  const list: any[] = await api('/api/platform/tenants')
  const box = dlg.querySelector<HTMLElement>('#platformTenants')!
  box.className = ''
  box.innerHTML = `<form class="inline-form" id="newTenant"><input type="text" name="name" placeholder="新机构名称，例如：某某医院心内科" required maxlength="60"><input type="text" name="email" placeholder="首位管理员邮箱（可选）" inputmode="email"><button class="primary">新建机构</button></form>
    <div id="newTenantLink"></div>
    <table class="users"><thead><tr><th>机构</th><th>类型</th><th>成员</th><th>文档</th><th>状态</th><th></th></tr></thead><tbody>
    ${list.filter(t => t.kind === 'org').concat(list.filter(t => t.kind !== 'org')).map(t => `<tr data-tid="${esc(t.id)}" class="${t.status === 'suspended' ? 'disabled' : ''}">
      <td><b>${esc(t.name)}</b><div class="muted small">建于 ${when(t.created_at)}${t.id === me.tenant?.id ? ' · 我所在' : ''}</div></td>
      <td>${t.kind === 'org' ? '机构' : '个人'}</td><td>${t.members}${t.admins ? `（管理员 ${t.admins}）` : ''}</td><td>${t.docs}</td>
      <td>${t.status === 'active' ? '<span class="pill ok">正常</span>' : '<span class="pill off">已停用</span>'}</td>
      <td class="actions">${t.id === me.tenant?.id ? '' : `<button data-tact="${t.status === 'active' ? 'suspend' : 'restore'}">${t.status === 'active' ? '停用' : '恢复'}</button>`}</td></tr>`).join('')}
    </tbody></table>`
  box.querySelector<HTMLFormElement>('#newTenant')!.onsubmit = async e => {
    e.preventDefault()
    const f = new FormData(e.target as HTMLFormElement)
    try {
      const r = await api('/api/platform/tenants', { method: 'POST', body: JSON.stringify({ name: f.get('name'), admin_email: f.get('email') }) })
      await renderTenants(dlg, me, api, notify)
      showLink(dlg.querySelector('#newTenantLink')!, inviteLink(r.invite.code), `把这个链接发给「${r.tenant.name}」的首位管理员（30 天内有效，只能用一次）：`, notify)
    } catch (err) { notify((err as Error).message, true) }
  }
  box.onclick = async e => {
    const btn = (e.target as HTMLElement).closest<HTMLElement>('[data-tact]')
    const tid = btn?.closest<HTMLElement>('[data-tid]')?.dataset.tid
    if (!btn || !tid) return
    e.stopPropagation()
    try {
      await api(`/api/platform/tenants/${tid}`, { method: 'PATCH', body: JSON.stringify({ status: btn.dataset.tact === 'suspend' ? 'suspended' : 'active' }) })
      notify(btn.dataset.tact === 'suspend' ? '已停用：该机构的成员立即下线、不能登录' : '已恢复')
      await renderTenants(dlg, me, api, notify)
    } catch (err) { notify((err as Error).message, true) }
  }
}

function showLink(box: Element, link: string, label: string, notify: Notify): void {
  box.innerHTML = `<div class="invite-link"><div class="muted small">${esc(label)}</div><div class="field-row"><input type="text" readonly value="${esc(link)}"><button type="button" class="primary">复制</button></div></div>`
  box.querySelector('button')!.onclick = async () => { await navigator.clipboard.writeText(link).catch(() => {}); notify('已复制邀请链接') }
  box.querySelector('input')!.select()
}

/** 机构管理（机构管理员）：名称与设置、成员、邀请、本机构审计。 */
/**
 * 科室（知家家庭分享按科室投递：家人选「医院 → 科室」，科室里的医生都能看到）。
 * 管理员建 / 改名 / 删科室、勾选成员（一人可在多个科室）；成员只能看。
 */
async function mountDepartments(box: HTMLElement, api: ApiFn, notify: Notify, admin: boolean, onMembersChange?: () => Promise<void>): Promise<void> {
  type Dept = { id: string; name: string; members: Array<{ id: string; display_name: string }> }
  const render = async () => {
    const list: Dept[] = await api('/api/tenant/departments')
    box.className = 'dept-box'
    box.innerHTML = `<div class="muted small" style="margin-bottom: 8px">家人在知家里分享档案时选「本院 → 科室」，科室里的医生都能在「患者 → 家庭分享」里看到。一人可在多个科室。</div>
      ${list.length ? `<table class="users"><thead><tr><th>科室</th><th>科室医生 (${list.reduce((acc, d) => acc + d.members.length, 0)} 人次)</th><th></th></tr></thead><tbody>${list.map(d => `<tr data-dept="${esc(d.id)}">
        <td style="min-width: 140px">${admin ? `<input class="dept-name" value="${esc(d.name)}" maxlength="40" aria-label="科室名称">` : `<b>${esc(d.name)}</b>`}</td>
        <td>${d.members.length ? d.members.map(m => `<span class="chip">${esc(m.display_name)}</span>`).join(' ') : '<span class="muted">还没有成员</span>'}</td>
        <td class="actions">${admin ? '<div class="actions-row"><button data-dact="members">设置成员</button><button data-dact="delete" class="danger">删除</button></div>' : ''}</td></tr>`).join('')}</tbody></table>` : '<div class="muted">还没有科室。</div>'}
      ${admin ? '<form class="inline-form" id="deptForm" style="margin-top: 10px"><input type="text" name="name" placeholder="新科室名称，如：心血管内科" maxlength="40" required><button class="primary">新建科室</button></form>' : ''}`
    box.querySelector<HTMLFormElement>('#deptForm')?.addEventListener('submit', async e => {
      e.preventDefault()
      try { await api('/api/tenant/departments', { method: 'POST', body: JSON.stringify({ name: new FormData(e.target as HTMLFormElement).get('name') }) }); notify('科室已建好'); await render() } catch (err) { notify((err as Error).message, true) }
    })
    box.querySelectorAll<HTMLInputElement>('.dept-name').forEach(inp => inp.addEventListener('change', async () => {
      const id = inp.closest<HTMLElement>('[data-dept]')!.dataset.dept!
      try { await api(`/api/tenant/departments/${id}`, { method: 'PATCH', body: JSON.stringify({ name: inp.value }) }); notify('已改名') } catch (err) { notify((err as Error).message, true) }
    }))
    box.querySelectorAll<HTMLButtonElement>('[data-dact]').forEach(btn => btn.addEventListener('click', async () => {
      const id = btn.closest<HTMLElement>('[data-dept]')!.dataset.dept!
      const d = list.find(x => x.id === id)!
      if (btn.dataset.dact === 'delete') {
        btn.dataset.dact = 'delete-confirm'
        btn.textContent = '再点一次删除（发给该科室的家庭分享会失效）'
        return
      }
      if (btn.dataset.dact === 'delete-confirm') {
        try { await api(`/api/tenant/departments/${id}`, { method: 'DELETE' }); notify('已删除'); await render(); await onMembersChange?.() } catch (err) { notify((err as Error).message, true) }
        return
      }
      // 设置成员：带实时搜索过滤、全选/清空、已选计数
      const all: Array<{ id: string; display_name: string; username: string; status: string }> = await api('/api/tenant/members')
      const activeMembers = all.filter(u => u.status === 'active')
      const have = new Set(d.members.map(m => m.id))
      const row = btn.closest('tr')!
      const editor = document.createElement('tr')
      editor.className = 'dept-editor'
      editor.innerHTML = `<td colspan="3"><div class="dept-editor-inner">
        <div class="dept-filter-row">
          <input type="search" class="dept-member-filter" placeholder="搜索成员姓名、用户名..." autocomplete="off">
          <span class="muted small dept-count-info">已选 <b>${have.size}</b> / ${activeMembers.length} 人</span>
          <button type="button" class="quiet small-btn dept-select-all">全选</button>
          <button type="button" class="quiet small-btn dept-clear-all">清空</button>
        </div>
        <div class="dept-pick dept-pick-scroll">${activeMembers.map(u => `<label class="toggle dept-pick-item" data-text="${esc(u.display_name.toLowerCase())} ${esc(u.username.toLowerCase())}"><input type="checkbox" value="${esc(u.id)}" ${have.has(u.id) ? 'checked' : ''}> <b>${esc(u.display_name)}</b> <span class="muted">${esc(u.username)}</span></label>`).join('')}</div>
        <div class="actions-row" style="margin-top: 8px"><button class="primary" data-save>保存成员</button><button data-cancel>取消</button></div>
      </div></td>`
      box.querySelector('.dept-editor')?.remove()
      row.after(editor)

      const filterInput = editor.querySelector<HTMLInputElement>('.dept-member-filter')!
      const countInfo = editor.querySelector<HTMLElement>('.dept-count-info')!
      const updateCount = () => {
        const checkedCount = editor.querySelectorAll<HTMLInputElement>('.dept-pick-item input:checked').length
        countInfo.innerHTML = `已选 <b>${checkedCount}</b> / ${activeMembers.length} 人`
      }
      filterInput.addEventListener('input', () => {
        const q = filterInput.value.trim().toLowerCase()
        editor.querySelectorAll<HTMLElement>('.dept-pick-item').forEach(item => {
          const match = !q || (item.dataset.text ?? '').includes(q)
          item.hidden = !match
        })
      })
      editor.querySelector('.dept-select-all')?.addEventListener('click', () => {
        editor.querySelectorAll<HTMLElement>('.dept-pick-item:not([hidden]) input').forEach(i => { (i as HTMLInputElement).checked = true })
        updateCount()
      })
      editor.querySelector('.dept-clear-all')?.addEventListener('click', () => {
        editor.querySelectorAll<HTMLElement>('.dept-pick-item:not([hidden]) input').forEach(i => { (i as HTMLInputElement).checked = false })
        updateCount()
      })
      editor.querySelectorAll<HTMLInputElement>('.dept-pick-item input').forEach(i => i.addEventListener('change', updateCount))

      editor.querySelector('[data-cancel]')!.addEventListener('click', () => editor.remove())
      editor.querySelector('[data-save]')!.addEventListener('click', async () => {
        const ids = [...editor.querySelectorAll<HTMLInputElement>('input:checked')].map(i => i.value)
        try {
          await api(`/api/tenant/departments/${id}/members`, { method: 'PUT', body: JSON.stringify({ user_ids: ids }) })
          notify('科室成员已更新')
          await render()
          await onMembersChange?.()
        } catch (err) { notify((err as Error).message, true) }
      })
    }))
  }
  await render()
}

/** 机构开启后外部智能体才能用的模块（mcp/modules.ts 的 org_opt_in）。 */
const AEGIS_ORG_MODULES: Array<[string, string]> = [['patients', '患者与知家'], ['imaging', '影像'], ['research', '临床研究'], ['analysis', '数据分析']]

async function openTenant(me: Me, api: ApiFn, notify: Notify): Promise<void> {
  const t = await api('/api/tenant')
  const title = t.kind === 'org' ? (t.name ? `机构管理 · ${t.name}` : '机构管理') : (t.name ? `机构与邀请 · ${t.name}` : '机构与邀请')
  // 影像效率统计（T2.10）：只在接了影像存储的实例、机构（非个人空间）、机构管理员本人可见；接口同样只给管理员
  const metricsTab = dicomEnabled && t.kind === 'org' && t.role === 'admin'
  const dlg = openDialog(title, `
    <div class="org-tabs" id="tenantTabs">
      <button class="org-tab active" data-tab="overview">${icon('template')} 概览与设置</button>
      ${t.kind === 'org' ? `<button class="org-tab" data-tab="depts">${icon('hospital')} 科室管理</button>` : ''}
      <button class="org-tab" data-tab="members">${icon('users')} 成员与邀请</button>
      <button class="org-tab" data-tab="templates">${icon('template')} 机构模板</button>
      ${metricsTab ? `<button class="org-tab" data-tab="metrics">${icon('chart')} 影像效率统计</button>` : ''}
      <button class="org-tab" data-tab="audit">${icon('shield')} 安全审计</button>
    </div>

    <!-- Tab 1: Overview & Settings -->
    <div class="org-panel" id="tTabOverview">
      <div class="org-stats-grid" id="tStatsGrid"></div>
      <form id="tenantForm" class="form">
        <label>机构名称<span class="field-row"><input type="text" name="name" value="${esc(t.name)}" maxlength="60" required><button class="primary">保存名称</button></span></label>
      </form>
      ${t.kind === 'personal' ? '<div class="muted">现在是个人账户。邀请同事加入后，这里就成为一个机构：成员的文档、资料仍各自私有；以后的患者数据按机构隔离。</div>' : ''}
      <h3 class="mem-h">患者数据与合规规则</h3>
      <div class="tenant-settings">
        <label class="toggle"><input type="checkbox" data-set="patient_module" ${t.settings.patient_module ? 'checked' : ''}> 启用患者模块</label>
        <label class="toggle"><input type="checkbox" data-set="external_model_for_patients" ${t.settings.external_model_for_patients ? 'checked' : ''}> 患者数据可以交给外部模型分析（只发代号，不发姓名）</label>
        <label class="toggle">AI 修改患者记录 <select data-set="ai_patient_writes"><option value="review"${t.settings.ai_patient_writes !== 'direct' ? ' selected' : ''}>需医生确认（进待确认）</option><option value="direct"${t.settings.ai_patient_writes === 'direct' ? ' selected' : ''}>直接生效（和人一样）</option></select></label>
        ${t.kind === 'org' ? `<label class="toggle"><input type="checkbox" data-set="accept_patient_shares" ${t.settings.accept_patient_shares !== false ? 'checked' : ''}> 接受知家家庭分享（家人可在知家里选本院的科室分享档案）</label>` : ''}
        <label class="toggle">患者默认可见范围 <select data-set="patient_visibility"><option value="care_team"${t.settings.patient_visibility === 'care_team' ? ' selected' : ''}>创建者 + 诊疗组</option><option value="tenant"${t.settings.patient_visibility === 'tenant' ? ' selected' : ''}>本机构全员</option></select></label>
        ${dicomEnabled ? `<label class="toggle">影像 AI 自动分析结果 <select data-set="imaging_ai_visibility"><option value="visible"${t.settings.imaging_ai_visibility !== 'shadow' ? ' selected' : ''}>显示给医生</option><option value="shadow"${t.settings.imaging_ai_visibility === 'shadow' ? ' selected' : ''}>影子模式（后台运行，结果不显示，只进对照报告）</option></select></label>
        <div class="muted small">影子模式用于上线前评估：AI 照常分析，结果对医生、阅片器和 AI 助手都不可见；医生在阅片器里标的结节作为参照。切回「显示」后，影子期的结果仍不显示。</div>
        ${t.kind === 'org' ? `<label class="toggle"><input type="checkbox" data-set="imaging_self_review" ${t.settings.imaging_self_review ? 'checked' : ''}> 影像定稿允许自审（审核医师可以定稿自己初写的检查）</label>
        <div class="muted small">影像检查的定稿只允许「审核」阅片角色的成员，在「成员与邀请」里设置。默认初写与审核须为不同的人。</div>` : ''}
        <div><button type="button" class="small-btn" id="shadowReportBtn">查看影子期对照报告</button></div>
        <div id="shadowReport" class="small"></div>` : ''}
        ${me.aegis ? `<h3 class="mem-h">外部智能体（Aegis-OS）可访问的模块</h3>
        <div class="muted small">写作、文献、资料库、记忆默认可以授权给外部智能体；下面这些含患者或研究数据的模块要在这里打开后，成员才能授权。外部智能体背后是别家大模型，这些模块返回的化验、报告、影像结论、数据会交给那家厂商；每次调用都记入安全审计。关闭「患者数据可以交给外部模型分析」时一律不开放。</div>
        ${AEGIS_ORG_MODULES.map(([id, label]) => `<label class="toggle"><input type="checkbox" data-aegis-mod="${id}" ${(t.settings.aegis_modules ?? []).includes(id) ? 'checked' : ''}> ${label}</label>`).join('')}` : ''}
      </div>
    </div>

    <!-- Tab 2: Departments -->
    ${t.kind === 'org' ? `<div class="org-panel" id="tTabDepts" hidden>
      <div id="tenantDepts" class="muted">加载中…</div>
    </div>` : ''}

    <!-- Tab 3: Members & Invites -->
    <div class="org-panel" id="tTabMembers" hidden>
      <div class="member-search-row">
        <input type="search" id="memberSearch" class="member-search-input" placeholder="按姓名、用户名或科室筛选成员..." autocomplete="off">
      </div>
      <div id="tenantMembers" class="muted">加载中…</div>
      <h3 class="mem-h" style="margin-top: 20px">邀请新成员</h3>
      <div class="org-sub-section">
        ${t.kind === 'org' ? `<form class="inline-form" id="inviteUserForm"><input type="text" name="username" placeholder="平台已有账户用户名（如知家注册账户）" required autocomplete="off"><select name="role"><option value="member">普通成员</option><option value="admin">机构管理员</option></select><button class="primary">按用户名邀请</button></form>
        <div class="muted small">已注册用户：对方在头像菜单收到邀请并接受后加入，个人空间（知家）予以保留。</div>` : ''}
        <form class="inline-form" id="inviteForm"><select name="role"><option value="member">普通成员</option><option value="admin">机构管理员</option></select><input type="text" name="email" placeholder="对方邮箱（可选，仅备注）" inputmode="email"><select name="days"><option value="7">7 天内有效</option><option value="1">1 天</option><option value="30">30 天</option></select><button class="primary">生成邀请链接</button></form>
        <div id="inviteLink"></div><div id="inviteList"></div>
      </div>
    </div>

    <!-- Tab 4: Templates -->
    <div class="org-panel" id="tTabTemplates" hidden>
      <div id="orgTemplates" class="muted">加载中…</div>
    </div>

    ${metricsTab ? `<!-- 影像效率统计 -->
    <div class="org-panel" id="tTabMetrics" hidden>
      <form class="inline-form" id="metricsForm">
        <label>从 <input type="date" name="from"></label>
        <label>到 <input type="date" name="to"></label>
        <select name="department"><option value="">全部科室</option></select>
        <button class="primary">统计</button>
        <button type="button" class="small-btn" id="metricsCsv">导出明细 CSV</button>
      </form>
      <div class="muted small">口径见设计文档「效率埋点（T2.10）」：按同一医生在同一检查上的操作时间点累加，长时间无操作截断；影子期的阅片算「无 AI」对照。只有统计与内部 id，不含患者标识。</div>
      <div id="metricsBox" class="small"></div>
    </div>` : ''}

    <!-- Tab 5: Audit -->
    <div class="org-panel" id="tTabAudit" hidden>
      ${AUDIT_HTML}
    </div>`, true)

  const tabs = dlg.querySelectorAll<HTMLButtonElement>('#tenantTabs .org-tab')
  const panels: Record<string, HTMLElement> = {
    overview: dlg.querySelector('#tTabOverview')!,
    depts: dlg.querySelector('#tTabDepts') as HTMLElement,
    members: dlg.querySelector('#tTabMembers')!,
    templates: dlg.querySelector('#tTabTemplates')!,
    metrics: dlg.querySelector('#tTabMetrics') as HTMLElement,
    audit: dlg.querySelector('#tTabAudit')!,
  }
  tabs.forEach(btn => btn.addEventListener('click', () => {
    const tabName = btn.dataset.tab!
    tabs.forEach(b => b.classList.toggle('active', b === btn))
    Object.entries(panels).forEach(([k, p]) => { if (p) p.hidden = k !== tabName })
  }))

  mountAudit(dlg, '/api/tenant/audit', api, notify)
  const orgBox = dlg.querySelector<HTMLElement>('#orgTemplates')!
  orgBox.classList.remove('muted')
  void mountOrgTemplates(orgBox, api, notify, t.role === 'admin').catch(err => { orgBox.textContent = (err as Error).message })

  let currentMembersList: any[] = []
  let currentInvitesList: any[] = []
  let currentDeptsList: any[] = []

  const updateStats = () => {
    const grid = dlg.querySelector('#tStatsGrid')
    if (!grid) return
    const adminsCount = currentMembersList.filter(m => m.tenant_role === 'admin' && m.status === 'active').length
    grid.innerHTML = `
      <div class="org-stat-card"><span class="org-stat-num">${currentMembersList.length}</span><span class="org-stat-lbl">机构成员 (管理员 ${adminsCount})</span></div>
      ${t.kind === 'org' ? `<div class="org-stat-card"><span class="org-stat-num">${currentDeptsList.length}</span><span class="org-stat-lbl">临床科室</span></div>` : ''}
      <div class="org-stat-card"><span class="org-stat-num">${currentInvitesList.length}</span><span class="org-stat-lbl">待加入邀请</span></div>
      <div class="org-stat-card"><span class="org-stat-num">${t.settings.patient_module ? '已启用' : '未开放'}</span><span class="org-stat-lbl">患者数据模块</span></div>
    `
  }

  const deptBox = dlg.querySelector<HTMLElement>('#tenantDepts')
  if (deptBox) {
    void mountDepartments(deptBox, api, notify, t.role === 'admin', async () => {
      await renderMembers()
    }).catch(err => { deptBox.textContent = (err as Error).message })
  }

  dlg.querySelector<HTMLFormElement>('#tenantForm')!.onsubmit = async e => {
    e.preventDefault()
    const newName = String(new FormData(e.target as HTMLFormElement).get('name') ?? '').trim()
    try {
      await api('/api/tenant', { method: 'PATCH', body: JSON.stringify({ name: newName }) })
      t.name = newName
      const h2 = dlg.querySelector('.dialog-head h2')
      if (h2) h2.textContent = t.kind === 'org' ? `机构管理 · ${newName}` : `机构与邀请 · ${newName}`
      notify('已保存')
    } catch (err) {
      notify((err as Error).message, true)
    }
  }
  const metricsForm = dlg.querySelector<HTMLFormElement>('#metricsForm')
  if (metricsForm) mountMetrics(dlg, metricsForm, api)
  const shadowBtn = dlg.querySelector<HTMLButtonElement>('#shadowReportBtn')
  if (shadowBtn) shadowBtn.onclick = async () => {
    const box = dlg.querySelector<HTMLElement>('#shadowReport')!
    box.textContent = '正在读取…'
    try { box.innerHTML = shadowReportHtml(await api('/api/imaging/shadow-report')) } catch (err) { box.textContent = `读取失败：${(err as Error).message}` }
  }
  dlg.querySelector('.tenant-settings')!.addEventListener('change', async e => {
    e.stopPropagation()
    const el = e.target as HTMLInputElement | HTMLSelectElement
    if ((el as HTMLInputElement).dataset.aegisMod) {
      const mods = [...dlg.querySelectorAll<HTMLInputElement>('[data-aegis-mod]')].filter(x => x.checked).map(x => x.dataset.aegisMod!)
      try { await api('/api/tenant', { method: 'PATCH', body: JSON.stringify({ settings: { aegis_modules: mods } }) }); notify('设置已保存') } catch (err) { notify((err as Error).message, true) }
      return
    }
    const key = el.dataset.set
    if (!key) return
    const value = el instanceof HTMLInputElement && el.type === 'checkbox' ? el.checked : el.value
    try { await api('/api/tenant', { method: 'PATCH', body: JSON.stringify({ settings: { [key]: value } }) }); notify('设置已保存') } catch (err) { notify((err as Error).message, true) }
  })

  const renderMembers = async () => {
    currentMembersList = await api('/api/tenant/members')
    if (t.kind === 'org') {
      try { currentDeptsList = await api('/api/tenant/departments') } catch { currentDeptsList = [] }
    }
    // 影像阅片角色（T2.7）：初写 / 审核；患者模块未开或个人空间时不显示
    let readingRoles: Map<string, string> | null = null
    if (t.kind === 'org' && dicomEnabled) {
      try { readingRoles = new Map((await api('/api/imaging/reading-roles') as Array<{ user_id: string; role: string }>).map(r => [r.user_id, r.role])) } catch { readingRoles = null }
    }
    updateStats()
    const box = dlg.querySelector('#tenantMembers')!
    box.className = ''
    box.innerHTML = `<table class="users"><thead><tr><th>成员</th><th>角色</th>${readingRoles ? '<th title="影像检查：审核医师才能定稿">阅片角色</th>' : ''}<th>状态</th><th>文档</th><th>最近登录</th><th></th></tr></thead><tbody>
      ${currentMembersList.map(u => `<tr data-mid="${esc(u.id)}" class="${u.status === 'disabled' ? 'disabled' : ''}">
        <td><b>${esc(u.display_name)}</b><div class="muted">${esc(u.username)}${u.id === me.id ? ' · 我' : ''}${u.joined ? ' · 已有账户加入' : ''}</div>
          ${u.departments?.length ? `<div style="margin-top: 4px">${u.departments.map((d: any) => `<span class="member-dept-badge">${esc(d.name)}</span>`).join('')}</div>` : ''}</td>
        <td><select data-mrole><option value="member"${u.tenant_role === 'member' ? ' selected' : ''}>普通成员</option><option value="admin"${u.tenant_role === 'admin' ? ' selected' : ''}>机构管理员</option></select></td>
        ${readingRoles ? `<td><select data-mreading><option value="reader"${readingRoles.get(u.id) !== 'reviewer' ? ' selected' : ''}>初写</option><option value="reviewer"${readingRoles.get(u.id) === 'reviewer' ? ' selected' : ''}>审核</option></select></td>` : ''}
        <td>${u.status === 'active' ? '<span class="pill ok">正常</span>' : '<span class="pill off">已停用</span>'}</td><td>${u.doc_count}</td><td class="muted">${when(u.last_login_at)}</td>
        <td class="actions">${u.id === me.id ? '' : `<div class="actions-row"><button data-mact="${u.status === 'active' ? 'disable' : 'enable'}">${u.status === 'active' ? '停用' : '启用'}</button>${t.kind === 'org' ? '<button data-mact="remove" class="danger">移出</button>' : ''}</div>`}</td></tr>`).join('')}</tbody></table>`

    const searchInput = dlg.querySelector<HTMLInputElement>('#memberSearch')
    if (searchInput) {
      searchInput.oninput = () => {
        const q = searchInput.value.trim().toLowerCase()
        box.querySelectorAll<HTMLElement>('tbody tr').forEach(tr => {
          const text = tr.innerText.toLowerCase()
          tr.hidden = Boolean(q && !text.includes(q))
        })
      }
    }
  }

  const renderInvites = async () => {
    currentInvitesList = await api('/api/tenant/invites')
    updateStats()
    dlg.querySelector('#inviteList')!.innerHTML = currentInvitesList.length === 0 ? '' : `<table class="users" style="margin-top: 10px"><thead><tr><th>待使用的邀请</th><th>角色</th><th>有效期至</th><th></th></tr></thead><tbody>
      ${currentInvitesList.map(i => `<tr data-code="${esc(i.code)}"><td class="muted">${i.target_username ? `发给用户 <b>${esc(i.target_username)}</b>` : esc(i.email ?? '（未注明）')} · ${when(i.created_at)} 发出</td><td>${i.role === 'admin' ? '机构管理员' : '普通成员'}</td><td class="muted">${when(i.expires_at)}</td>
        <td class="actions"><div class="actions-row">${i.target_username ? '' : '<button data-iact="copy">复制链接</button>'}<button data-iact="revoke" class="danger">撤销</button></div></td></tr>`).join('')}</tbody></table>`
  }

  await Promise.all([renderMembers(), renderInvites()]).catch(err => notify((err as Error).message, true))

  const userForm = dlg.querySelector<HTMLFormElement>('#inviteUserForm')
  if (userForm) userForm.onsubmit = async e => {
    e.preventDefault()
    const f = new FormData(userForm)
    try {
      await api('/api/tenant/invites', { method: 'POST', body: JSON.stringify({ username: String(f.get('username') ?? '').trim(), role: f.get('role') }) })
      notify(`已邀请「${String(f.get('username'))}」，对方登录后接受即加入`); userForm.reset(); await renderInvites()
    } catch (err) { notify((err as Error).message, true) }
  }
  dlg.querySelector<HTMLFormElement>('#inviteForm')!.onsubmit = async e => {
    e.preventDefault()
    const f = new FormData(e.target as HTMLFormElement)
    try {
      const inv = await api('/api/tenant/invites', { method: 'POST', body: JSON.stringify({ role: f.get('role'), email: f.get('email'), days: Number(f.get('days')) }) })
      showLink(dlg.querySelector('#inviteLink')!, inviteLink(inv.code), '把这个链接发给对方，对方用它注册即加入本机构（只能用一次）：', notify)
      await renderInvites()
    } catch (err) { notify((err as Error).message, true) }
  }
  dlg.addEventListener('change', async e => {
    const rsel = (e.target as HTMLElement).closest<HTMLSelectElement>('select[data-mreading]')
    const ruid = rsel?.closest<HTMLElement>('[data-mid]')?.dataset.mid
    if (rsel && ruid) {
      try { await api(`/api/imaging/reading-roles/${ruid}`, { method: 'PUT', body: JSON.stringify({ role: rsel.value }) }); notify('阅片角色已更新') } catch (err) { notify((err as Error).message, true) }
      return
    }
    const sel = (e.target as HTMLElement).closest<HTMLSelectElement>('select[data-mrole]')
    const uid = sel?.closest<HTMLElement>('[data-mid]')?.dataset.mid
    if (!sel || !uid) return
    try { await api(`/api/tenant/members/${uid}`, { method: 'PATCH', body: JSON.stringify({ tenant_role: sel.value }) }); notify('角色已更新') } catch (err) { notify((err as Error).message, true) }
    await renderMembers()
  })
  dlg.addEventListener('click', async e => {
    const t2 = e.target as HTMLElement
    const mact = t2.closest<HTMLElement>('[data-mact]')
    const uid = mact?.closest<HTMLElement>('[data-mid]')?.dataset.mid
    if (mact && uid && mact.dataset.mact === 'remove') {
      mact.dataset.mact = 'remove-confirm'; mact.textContent = '确认移出'
      mact.title = '他回到自己的个人空间（知家不受影响），本院研究成员身份与科室归属会去掉'
      return
    }
    if (mact && uid && mact.dataset.mact === 'remove-confirm') {
      try { await api(`/api/tenant/members/${uid}`, { method: 'DELETE' }); notify('已移出') } catch (err) { notify((err as Error).message, true) }
      await renderMembers()
      return
    }
    if (mact && uid) {
      try {
        await api(`/api/tenant/members/${uid}`, { method: 'PATCH', body: JSON.stringify({ status: mact.dataset.mact === 'disable' ? 'disabled' : 'active' }) })
        notify(mact.dataset.mact === 'disable' ? '已停用，该成员的登录立即失效' : '已启用')
      } catch (err) { notify((err as Error).message, true) }
      await renderMembers()
      return
    }
    const iact = t2.closest<HTMLElement>('[data-iact]')
    const code = iact?.closest<HTMLElement>('[data-code]')?.dataset.code
    if (!iact || !code) return
    if (iact.dataset.iact === 'copy') { await navigator.clipboard.writeText(inviteLink(code)).catch(() => {}); notify('已复制邀请链接'); return }
    try { await api(`/api/tenant/invites/${code}`, { method: 'DELETE' }); notify('已撤销') } catch (err) { notify((err as Error).message, true) }
    await renderInvites()
  })
}

interface Dist { n: number; median_ms: number | null; p90_ms: number | null }
interface Split { all: Dist; ai: Dist; no_ai: Dist }
interface EfficiencyReport {
  period: { from: string; to: string }
  department: { id: string; name: string } | null
  mode: 'visible' | 'shadow'
  config: { idle_min: number; break_min: number }
  reading: { first_round: Split; amend: Dist; no_activity: number }
  review: { first_round: Split; amend: Dist; by_mode: Record<string, number>; no_activity: number }
  writing: { drafts: number; copied: number; stats: Dist }
  read_write: Split
  pipeline: { opened_not_submitted: number; submitted_not_finalized: number }
  lesions: {
    studies: number
    ai: { total: number; confirmed: number; rejected: number; pending: number; superseded: number; confirm_rate: number | null; first_decision_confirm_rate: number | null; decision_changed: number }
    reject_reasons: Array<{ reason: string; n: number }>
    manual: { added: number; withdrawn: number; studies: number }
  }
  drafts: { drafts: number; trashed: number; blocks: number; unchanged: number; edited_by_user: number; edited_by_ai: number; deleted: number; modified_ratio: number | null; drafts_modified: number; user_added_blocks: number }
  weekly: Array<{ week_start: string; active_users: number; readers: number; reviewers: number; studies_opened: number; submissions: number; signoffs: number }>
  data_quality: { clock_anomalies: number; future_events: number }
}

/** 影像效率统计（T2.10）：按时间段与科室读汇总；CSV 明细走同一接口（?format=csv，带令牌下载） */
function mountMetrics(dlg: HTMLElement, form: HTMLFormElement, api: ApiFn): void {
  const box = dlg.querySelector<HTMLElement>('#metricsBox')!
  const day = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10)
  const today = new Date()
  ;(form.elements.namedItem('to') as HTMLInputElement).value = day(today)
  ;(form.elements.namedItem('from') as HTMLInputElement).value = day(new Date(today.getTime() - 27 * 86400000))
  const sel = form.elements.namedItem('department') as HTMLSelectElement
  void api<Array<{ id: string; name: string }>>('/api/tenant/departments').then(list => {
    sel.insertAdjacentHTML('beforeend', list.map(d => `<option value="${esc(d.id)}">${esc(d.name)}</option>`).join(''))
  }).catch(() => {})
  const query = () => {
    const f = new FormData(form)
    const q = new URLSearchParams()
    for (const k of ['from', 'to', 'department']) { const v = String(f.get(k) ?? ''); if (v) q.set(k, v) }
    return q
  }
  const run = async () => {
    box.textContent = '正在统计…'
    try { box.innerHTML = metricsHtml(await api<EfficiencyReport>(`/api/imaging/efficiency-report?${query()}`)) } catch (err) { box.textContent = `读取失败：${(err as Error).message}` }
  }
  form.onsubmit = e => { e.preventDefault(); void run() }
  dlg.querySelector<HTMLButtonElement>('#metricsCsv')!.onclick = () => {
    const q = query()
    q.set('format', 'csv')
    q.set('token', storedToken())
    location.href = `/api/imaging/efficiency-report?${q}`
  }
  const tab = dlg.querySelector<HTMLButtonElement>('#tenantTabs .org-tab[data-tab="metrics"]')
  let loaded = false
  tab?.addEventListener('click', () => { if (!loaded) { loaded = true; void run() } })
}

function metricsHtml(r: EfficiencyReport): string {
  const min = (v: number | null) => v === null ? '—' : `${(v / 60000).toFixed(1)} 分钟`
  const pct = (v: number | null) => v === null ? '—' : `${(v * 100).toFixed(1)}%`
  const d = (x: Dist) => x.n ? `${x.n} 例；中位 ${min(x.median_ms)}，P90 ${min(x.p90_ms)}` : '没有数据'
  const row = (name: string, s: Split) => `<tr><td>${name}</td><td>${d(s.all)}</td><td>${d(s.ai)}</td><td>${d(s.no_ai)}</td></tr>`
  const a = r.lesions.ai, dr = r.drafts
  return `<div>${esc(r.period.from)} 至 ${esc(r.period.to)}${r.department ? ` · ${esc(r.department.name)}` : ' · 全部科室'}；空闲截断：两次操作间隔超过 ${r.config.idle_min} 分钟按 ${r.config.idle_min} 分钟计，超过 ${r.config.break_min} 分钟不计。${r.mode === 'shadow' ? '<b>机构当前处于影子模式</b>：此期间的阅片计入「无 AI」。' : ''}</div>
  <table class="users"><thead><tr><th>耗时（首轮）</th><th>全部</th><th>有 AI 结果</th><th>无 AI（含影子期）</th></tr></thead><tbody>
    ${row('初写：阅片 + 写所见', r.read_write)}${row('初写：打开 → 初写完成', r.reading.first_round)}${row('审核：→ 定稿', r.review.first_round)}
  </tbody></table>
  <div>定稿后修改轮：初写 ${d(r.reading.amend)}；审核 ${d(r.review.amend)}。写所见（草稿生成 → 复制 RIS）：${d(r.writing.stats)}（草稿 ${r.writing.drafts} 份，复制过 ${r.writing.copied} 份）。</div>
  <div>定稿模式：${Object.entries(r.review.by_mode).map(([k, n]) => `${({ dual: '双人', self: '自审', single: '单人' } as Record<string, string>)[k] ?? esc(k)} ${n}`).join('，') || '—'}；无法计时（窗口里没有操作）：初写 ${r.reading.no_activity}、审核 ${r.review.no_activity}。流程中：打开未提交 ${r.pipeline.opened_not_submitted} 例，提交未定稿 ${r.pipeline.submitted_not_finalized} 例。</div>
  <h4>采纳</h4>
  <div>AI 检出 ${a.total} 个（${r.lesions.studies} 个检查）：确认 ${a.confirmed}、否决 ${a.rejected}、待确认 ${a.pending}、被重新分析取代 ${a.superseded}；确认率 ${pct(a.confirm_rate)}（首次判断 ${pct(a.first_decision_confirm_rate)}，改判 ${a.decision_changed} 个）。</div>
  <div>否决原因：${r.lesions.reject_reasons.map(x => `${esc(x.reason)} ${x.n}`).join('，') || '—'}。医生补充结节 ${r.lesions.manual.added} 个（${r.lesions.manual.studies} 个检查，其中撤销 ${r.lesions.manual.withdrawn}）。</div>
  <div>所见草稿 ${dr.drafts} 份（回收站 ${dr.trashed}）：生成的 ${dr.blocks} 段中未改 ${dr.unchanged}、医生改 ${dr.edited_by_user}、仅 AI 润色 ${dr.edited_by_ai}、删除 ${dr.deleted}，修改比例 ${pct(dr.modified_ratio)}；有修改的草稿 ${dr.drafts_modified} 份，医生另加 ${dr.user_added_blocks} 段。</div>
  <h4>每周使用</h4>
  <table class="users"><thead><tr><th>周（周一起）</th><th>活跃医生</th><th>提交初写</th><th>定稿</th><th>打开检查</th></tr></thead><tbody>${r.weekly.map(w => `<tr><td>${esc(w.week_start)}</td><td>${w.active_users}</td><td>${w.readers} 人 / ${w.submissions} 次</td><td>${w.reviewers} 人 / ${w.signoffs} 次</td><td>${w.studies_opened}</td></tr>`).join('')}</tbody></table>
  ${r.data_quality.clock_anomalies || r.data_quality.future_events ? `<div class="muted">数据质量：时间戳乱序 ${r.data_quality.clock_anomalies} 处、晚于当前时间 ${r.data_quality.future_events} 处（服务器时钟可能被调过），相关计时可能偏差。</div>` : ''}`
}

interface ShadowReport {
  runs: { total: number; done: number; failed: number; pending: number; turnaround_ms: { p50: number; p90: number; max: number } | null }
  studies: Array<{ study_id: string; study_date: string | null; ai: number; reference: number; matched: number; ai_only: number; missed: Array<{ mean_diameter_mm: number | null; location: string | null }> }>
  totals: { studies: number; studies_with_reference: number; reference: number; matched: number; ai_only: number; sensitivity: number | null; ai_only_per_study: number | null }
}

/** 影子期对照报告（T1.8）的摘要：运行情况、按检查的配对结果；敏感度只按有医生标注的检查算 */
function shadowReportHtml(r: ShadowReport): string {
  const min = (ms: number) => `${(ms / 60000).toFixed(1)} 分钟`
  const t = r.totals
  const runs = `影子分析 ${r.runs.total} 次：完成 ${r.runs.done}，失败 ${r.runs.failed}，未完成 ${r.runs.pending}` +
    (r.runs.turnaround_ms ? `；入队到结果就绪 P50 ${min(r.runs.turnaround_ms.p50)}，P90 ${min(r.runs.turnaround_ms.p90)}` : '')
  const head = `<div>${runs}</div><div>有医生标注的检查 ${t.studies_with_reference} / ${t.studies} 个：医生标注 ${t.reference} 个结节，AI 检出其中 ${t.matched} 个` +
    `${t.sensitivity === null ? '' : `（敏感度 ${(t.sensitivity * 100).toFixed(1)}%）`}；只有 AI 检出 ${t.ai_only} 个${t.ai_only_per_study === null ? '' : `（每例 ${t.ai_only_per_study}）`}</div>` +
    '<div class="muted">参照只有医生在阅片器里补充或确认的结节；没有标注的检查不计入敏感度。「只有 AI 检出」可能是假阳性，也可能是医生没标，需复核。</div>'
  if (!r.studies.length) return head
  return head + `<table class="users"><thead><tr><th>检查</th><th>日期</th><th>AI</th><th>医生</th><th>配对</th><th>只有 AI</th><th>漏检</th></tr></thead><tbody>${r.studies.map(s => `<tr>
    <td>${esc(s.study_id)}</td><td>${esc(s.study_date ?? '未知')}</td><td>${s.ai}</td><td>${s.reference}</td><td>${s.matched}</td><td>${s.reference ? s.ai_only : '—'}</td>
    <td>${s.missed.map(m => esc(`${m.mean_diameter_mm === null ? '?' : m.mean_diameter_mm.toFixed(1)} mm${m.location ? ` ${m.location}` : ''}`)).join('、') || '—'}</td></tr>`).join('')}</tbody></table>`
}
