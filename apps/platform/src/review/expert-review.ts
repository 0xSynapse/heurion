/**
 * 专家审阅页（论文一需要医生配合的工作：使用与公开的同意、文献全文核对、测试稿真实性抽查、结果判定）。
 *
 * - 题目包由平台管理员上传（含测试稿 docx），存在数据库里，不进代码仓库（仓库公开，题目包含未公开的测试稿与实验输出）。
 * - 医生用私密链接 /review/<token> 打开，免登录；库里只存 token 的哈希。答案逐题自动保存，可以分几次做完。
 * - 重新上传题目包（补题、改题）时链接不变、已填答案按题目键保留。
 * - 页面只拿到题目本身：实验组别、评分脚本的结论等「答案」放在本地的对照表里，不进题目包（盲评）。
 */
import { createHash, randomBytes } from 'node:crypto'

export class ReviewError extends Error {
  constructor(readonly code: string, message: string) { super(message) }
}

export interface ReviewQuestion {
  key: string
  label: string
  type: 'choice' | 'text'
  options?: string[]
  /** 选了这些选项之一时才需要回答（例如「没有」时填写说明） */
  when?: { key: string; values: string[] }
  optional?: boolean
}
export interface ReviewBlock {
  label: string
  text: string
  /** 要在文字里标出的片段（例如待核对的数字） */
  highlight?: string[]
  /** 对照显示：与 text 一起左右并排（修改前 / 修改后） */
  compare?: { label: string; text: string; highlight?: string[] }
}
export interface ReviewItem {
  key: string
  title?: string
  blocks?: ReviewBlock[]
  links?: Array<{ label: string; url: string }>
  files?: string[]
  questions: ReviewQuestion[]
}
export interface ReviewSection {
  id: string
  title: string
  /** 说明文字：段落数组 */
  intro?: string[]
  /** 预计耗时（分钟），显示在目录里 */
  minutes?: number
  items: ReviewItem[]
}
export interface ReviewPackage {
  title: string
  intro?: string[]
  sections: ReviewSection[]
}
export type ReferenceKey = Record<string, unknown>
export interface ReviewFile { name: string; mime: string; bytes: Uint8Array }

const KEY = /^[A-Za-z0-9_.-]{1,80}$/
const FILE = /^[A-Za-z0-9_.-]{1,120}$/
const str = (v: unknown, max: number, what: string): string => {
  if (typeof v !== 'string' || !v.trim() || v.length > max) throw new ReviewError('bad_package', `${what} 缺失或过长`)
  return v
}
const strs = (v: unknown, max: number, what: string): string[] | undefined => {
  if (v === undefined) return undefined
  if (!Array.isArray(v)) throw new ReviewError('bad_package', `${what} 应为数组`)
  return v.map((x, i) => str(x, max, `${what}[${i}]`))
}

/** 校验上传的题目包与附件；返回规整后的题目包（只保留已知字段）。 */
export function validatePackage(raw: unknown, fileNames: Set<string>): ReviewPackage {
  if (!raw || typeof raw !== 'object') throw new ReviewError('bad_package', '题目包格式不对')
  const p = raw as Record<string, unknown>
  if (!Array.isArray(p.sections) || p.sections.length === 0) throw new ReviewError('bad_package', '题目包没有章节')
  const itemKeys = new Set<string>()
  const sections = p.sections.map((s0, si): ReviewSection => {
    const s = s0 as Record<string, unknown>
    const id = str(s.id, 40, `章节 ${si} 的 id`)
    if (!KEY.test(id)) throw new ReviewError('bad_package', `章节 id「${id}」不合法`)
    if (!Array.isArray(s.items)) throw new ReviewError('bad_package', `章节 ${id} 没有题目`)
    const items = s.items.map((i0, ii): ReviewItem => {
      const it = i0 as Record<string, unknown>
      const key = str(it.key, 80, `${id} 第 ${ii} 题的键`)
      if (!KEY.test(key) || itemKeys.has(key)) throw new ReviewError('bad_package', `题目键「${key}」不合法或重复`)
      itemKeys.add(key)
      const qs = Array.isArray(it.questions) ? it.questions : []
      if (qs.length === 0) throw new ReviewError('bad_package', `题目 ${key} 没有问题`)
      const qKeys = new Set<string>()
      const questions = qs.map((q0): ReviewQuestion => {
        const q = q0 as Record<string, unknown>
        const qk = str(q.key, 40, `${key} 的问题键`)
        if (!KEY.test(qk) || qKeys.has(qk)) throw new ReviewError('bad_package', `${key} 的问题键「${qk}」不合法或重复`)
        qKeys.add(qk)
        const type = q.type === 'choice' ? 'choice' : q.type === 'text' ? 'text' : null
        if (!type) throw new ReviewError('bad_package', `${key}.${qk} 的类型只能是 choice 或 text`)
        const options = type === 'choice' ? strs(q.options, 200, `${key}.${qk} 的选项`) : undefined
        if (type === 'choice' && (!options || options.length < 2)) throw new ReviewError('bad_package', `${key}.${qk} 至少要两个选项`)
        const w = q.when as { key?: unknown; values?: unknown } | undefined
        const when = w ? { key: str(w.key, 40, `${key}.${qk} 的条件`), values: strs(w.values, 200, `${key}.${qk} 的条件值`) ?? [] } : undefined
        if (when && !qKeys.has(when.key)) throw new ReviewError('bad_package', `${key}.${qk} 的条件要指向它前面的问题`)
        return { key: qk, label: str(q.label, 1000, `${key}.${qk} 的题干`), type, ...(options ? { options } : {}), ...(when ? { when } : {}), ...(q.optional ? { optional: true } : {}) }
      })
      const blocks = it.blocks === undefined ? undefined : (Array.isArray(it.blocks) ? it.blocks : []).map((b0): ReviewBlock => {
        const b = b0 as Record<string, unknown>
        const c = b.compare as Record<string, unknown> | undefined
        return {
          label: str(b.label, 200, `${key} 的材料标题`), text: str(b.text, 20000, `${key} 的材料`),
          ...(b.highlight ? { highlight: strs(b.highlight, 200, `${key} 的标注`) } : {}),
          ...(c ? { compare: { label: str(c.label, 200, `${key} 的对照标题`), text: str(c.text, 20000, `${key} 的对照材料`), ...(c.highlight ? { highlight: strs(c.highlight, 200, `${key} 的对照标注`) } : {}) } } : {}),
        }
      })
      const links = it.links === undefined ? undefined : (Array.isArray(it.links) ? it.links : []).map(l0 => {
        const l = l0 as Record<string, unknown>
        const url = str(l.url, 500, `${key} 的链接`)
        if (!/^https:\/\//.test(url)) throw new ReviewError('bad_package', `${key} 的链接只能是 https`)
        return { label: str(l.label, 200, `${key} 的链接文字`), url }
      })
      const files = strs(it.files, 120, `${key} 的附件`)
      for (const f of files ?? []) if (!fileNames.has(f)) throw new ReviewError('bad_package', `${key} 引用的附件 ${f} 没有上传`)
      return { key, ...(it.title ? { title: str(it.title, 300, `${key} 的标题`) } : {}), ...(blocks ? { blocks } : {}), ...(links ? { links } : {}), ...(files ? { files } : {}), questions }
    })
    return { id, title: str(s.title, 200, `章节 ${id} 的标题`), ...(s.intro ? { intro: strs(s.intro, 4000, `章节 ${id} 的说明`) } : {}), ...(typeof s.minutes === 'number' ? { minutes: s.minutes } : {}), items }
  })
  return { title: str(p.title, 200, '标题'), ...(p.intro ? { intro: strs(p.intro, 4000, '说明') } : {}), sections }
}

export function validateReferenceKey(raw: unknown): ReferenceKey {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ReviewError('bad_reference_key', '参考对照表应为 JSON 对象')
  }
  const serialized = JSON.stringify(raw)
  if (serialized.length > 10_000_000) {
    throw new ReviewError('bad_reference_key', '参考对照表过大（上限 10 MB）')
  }
  return raw as ReferenceKey
}

/** 上传请求体：{ package, files: { 文件名: { mime, b64 } }, reference_key? } */
export function parseUpload(body: unknown): { pkg: ReviewPackage; files: ReviewFile[]; referenceKey?: ReferenceKey } {
  const b = (body ?? {}) as { package?: unknown; files?: Record<string, { mime?: unknown; b64?: unknown }>; reference_key?: unknown; key?: unknown }
  const files: ReviewFile[] = Object.entries(b.files ?? {}).map(([name, f]) => {
    if (!FILE.test(name)) throw new ReviewError('bad_package', `附件名「${name}」不合法`)
    if (typeof f?.b64 !== 'string') throw new ReviewError('bad_package', `附件 ${name} 没有内容`)
    const mime = typeof f.mime === 'string' && /^[\w.+-]+\/[\w.+-]+$/.test(f.mime) ? f.mime : 'application/octet-stream'
    return { name, mime, bytes: new Uint8Array(Buffer.from(f.b64, 'base64')) }
  })
  const rawKey = b.reference_key !== undefined ? b.reference_key : b.key
  const referenceKey = rawKey !== undefined && rawKey !== null ? validateReferenceKey(rawKey) : undefined
  return { pkg: validatePackage(b.package, new Set(files.map(f => f.name))), files, ...(referenceKey !== undefined ? { referenceKey } : {}) }
}

/** 找到题目里的某个问题 */
function findQuestion(pkg: ReviewPackage, answerKey: string): ReviewQuestion | null {
  const dot = answerKey.lastIndexOf('.')
  if (dot <= 0) return null
  const itemKey = answerKey.slice(0, dot)
  const qKey = answerKey.slice(dot + 1)
  for (const s of pkg.sections) for (const it of s.items) if (it.key === itemKey) return it.questions.find(q => q.key === qKey) ?? null
  return null
}

/** 校验一条答案（键是「题目键.问题键」）；value 为 null、空串或纯空白串表示清除。 */
export function validateAnswer(pkg: ReviewPackage, key: unknown, value: unknown): { key: string; value: string | null } {
  if (typeof key !== 'string') throw new ReviewError('bad_answer', '答案缺少题目')
  const q = findQuestion(pkg, key)
  if (!q) throw new ReviewError('bad_answer', `没有这道题：${key}`)
  if (value === null || value === '') return { key, value: null }
  if (typeof value !== 'string' || value.length > 4000) throw new ReviewError('bad_answer', '答案过长')
  if (value.trim() === '') return { key, value: null }
  if (q.type === 'choice' && !q.options!.includes(value)) throw new ReviewError('bad_answer', `「${value}」不是这道题的选项`)
  return { key, value }
}

/** 进度：必答题里已答的数量（条件题只在条件满足时计入） */
export function progress(pkg: ReviewPackage, answers: Record<string, string>): { answered: number; total: number; bySection: Record<string, { answered: number; total: number }> } {
  const bySection: Record<string, { answered: number; total: number }> = {}
  let answered = 0, total = 0
  for (const s of pkg.sections) {
    const t = { answered: 0, total: 0 }
    for (const it of s.items) for (const q of it.questions) {
      if (q.optional) continue
      if (q.when && !q.when.values.includes(answers[`${it.key}.${q.when.key}`] ?? '')) continue
      t.total++
      if (answers[`${it.key}.${q.key}`]?.trim()) t.answered++
    }
    bySection[s.id] = t
    answered += t.answered
    total += t.total
  }
  return { answered, total, bySection }
}

export interface ExpertReviewExportEntry {
  id: string
  title: string
  created_at: string
  updated_at: string
  pkg: ReviewPackage
  answers: Array<{ key: string; value: string; updated_at: string }>
  reference_key?: ReferenceKey | null
}

function lookupReference(refKey: ReferenceKey | null | undefined, itemKey: string): Record<string, unknown> | null {
  if (!refKey) return null
  const direct = refKey[itemKey]
  const nested = refKey.items && typeof refKey.items === 'object' && !Array.isArray(refKey.items)
    ? (refKey.items as Record<string, unknown>)[itemKey]
    : undefined
  const hit = direct !== undefined ? direct : nested
  if (hit === undefined || hit === null) return null
  return typeof hit === 'object' && !Array.isArray(hit) ? hit as Record<string, unknown> : { value: hit }
}

function extractRefFields(ref: Record<string, unknown> | null) {
  const strOrEmpty = (v: unknown): string => v == null ? '' : typeof v === 'string' ? v : JSON.stringify(v)
  return {
    ref_arm: strOrEmpty(ref?.arm),
    ref_case: strOrEmpty(ref?.case ?? ref?.paper),
    ref_task: strOrEmpty(ref?.task),
    ref_kind: strOrEmpty(ref?.kind ?? ref?.category ?? ref?.rule),
    ref_verdict: strOrEmpty(ref?.script_verdict ?? ref?.verdict ?? ref?.script ?? ref?.silent ?? ref?.reason),
    ref_raw_json: ref ? JSON.stringify(ref) : '',
  }
}

/** 管理员导出 JSON（支持单份或汇总全部审阅，默认拼接后台参考对照表）。 */
export function exportReviewsJson(entries: ExpertReviewExportEntry[], includeKey = true) {
  let answersCount = 0
  const reviews = entries.map(e => {
    answersCount += e.answers.length
    const ansMap = new Map(e.answers.map(a => [a.key, a]))
    const rows = []
    for (const s of e.pkg.sections) {
      for (const it of s.items) {
        const ref = includeKey ? extractRefFields(lookupReference(e.reference_key, it.key)) : null
        for (const q of it.questions) {
          const hit = ansMap.get(`${it.key}.${q.key}`)
          rows.push({
            review_id: e.id,
            review_title: e.title,
            section_id: s.id,
            section_title: s.title,
            item_key: it.key,
            item_title: it.title ?? '',
            question_key: q.key,
            question_label: q.label,
            question_type: q.type,
            answer: hit?.value ?? '',
            answered_at: hit?.updated_at ?? '',
            ...(ref ?? {}),
          })
        }
      }
    }
    const ansRecord = Object.fromEntries(e.answers.map(a => [a.key, a.value]))
    return {
      id: e.id,
      title: e.title,
      created_at: e.created_at,
      updated_at: e.updated_at,
      progress: progress(e.pkg, ansRecord),
      has_reference_key: e.reference_key != null,
      ...(includeKey ? { reference_key: e.reference_key ?? null } : {}),
      package: e.pkg,
      answers: e.answers,
      rows,
    }
  })
  return {
    exported_at: new Date().toISOString(),
    reviews_count: entries.length,
    answers_count: answersCount,
    include_key: includeKey,
    reviews,
  }
}

const csvCell = (v: unknown): string => {
  const s = v == null ? '' : String(v)
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

/**
 * 管理员导出 CSV（UTF-8 BOM，Excel / SPSS / R 可直接读）：
 * 每道问题一行，支持多份汇总及自动拼接后台参考对照列（ref_arm / ref_case / ref_task / ref_kind / ref_verdict / ref_raw_json）。
 */
export function exportReviewsCsv(entries: ExpertReviewExportEntry[], includeKey = true): string {
  const header = [
    'review_id', 'review_title', 'section_id', 'section_title',
    'item_key', 'item_title', 'question_key', 'question_label', 'answer', 'answered_at',
    ...(includeKey ? ['ref_arm', 'ref_case', 'ref_task', 'ref_kind', 'ref_verdict', 'ref_raw_json'] : []),
  ]
  const lines = [header.map(csvCell).join(',')]
  for (const e of entries) {
    const ansMap = new Map(e.answers.map(a => [a.key, a]))
    for (const s of e.pkg.sections) {
      for (const it of s.items) {
        const ref = includeKey ? extractRefFields(lookupReference(e.reference_key, it.key)) : null
        for (const q of it.questions) {
          const hit = ansMap.get(`${it.key}.${q.key}`)
          const cells: unknown[] = [
            e.id, e.title, s.id, s.title, it.key, it.title ?? '', q.key, q.label, hit?.value ?? '', hit?.updated_at ?? '',
            ...(ref ? [ref.ref_arm, ref.ref_case, ref.ref_task, ref.ref_kind, ref.ref_verdict, ref.ref_raw_json] : []),
          ]
          lines.push(cells.map(csvCell).join(','))
        }
      }
    }
  }
  return '\uFEFF' + lines.join('\r\n') + '\r\n'
}

export const newReviewToken = () => randomBytes(24).toString('base64url')
export const hashReviewToken = (token: string) => createHash('sha256').update(token).digest('hex')
