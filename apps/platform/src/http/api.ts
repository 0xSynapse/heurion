/**
 * Heurion 2.0 平台 HTTP REST + SSE 路由网关。
 */
import { OrgTemplateService } from '../auth/org-templates.ts'
import { ORG_BASES, orgLogo, PRESET_AHSLYY, setOrgTenantResolver, themeAllowed, themeKeysFor } from '../model/org-templates.ts'
import { Hono, type Context, type MiddlewareHandler } from 'hono'
import { H_AS, internalVia, makeInvoker, type Invoke, type ViaInfo } from './invoke.ts'
import { chmodIfOwned, CONFIRM_ROUTES } from '../mcp/admin-tools.ts'
import { AEGIS_APP_MANIFEST } from '../aegis/manifest.ts'
import { AegisAuthService } from '../aegis/auth.ts'
import { buildMcpBundleManifest } from '../aegis/bundle.ts'
import { authServerMetadata, OAuthError, OAuthService, protectedResourceMetadata, scopeToModules, type OAuthServiceOptions } from '../aegis/oauth.ts'
import { cors } from 'hono/cors'
import { HTTP_PUT_MAX, listDir, readTarget, WorkspaceFileError, writeWorkspaceFile } from '../aegis/files.ts'
import { aegisEffectiveModules, handleAegisMcpRequest, type McpDeps } from '../mcp/server.ts'
import { ToolCatalog } from '../mcp-hub/catalog.ts'
import { handleHubMcpRequest } from '../mcp-hub/gateway.ts'
import { handlePublicDeepReviewMcpRequest, handlePublicMcpRequest } from '../mcp-hub/public-mcp.ts'
import { handleVerticalMcpRequest, VERTICAL_REQUIRED_SCOPE, type VerticalMcpId } from '../mcp-hub/verticals.ts'
import type { Embedder } from '../kb/embedder.ts'
import { formatModuleGrant, grantModules, MODULE_IDS, MODULES, moduleOf, orgAllowedModules, READ_ONLY_TOOLS, type ModuleId } from '../mcp/modules.ts'
import { moduleSkillDoc } from '../mcp/skills.ts'
import { TurnRegistry } from '../mcp/turns.ts'
import { ClaimService, DeepReviewLimitError, type DeepReviewMode, type ReviewProgress } from '../claims/service.ts'
import { detectRegression, reviewQualityReport, trackReview } from '../claims/review-quality.ts'
import { PubMedClient } from '../literature/pubmed.ts'
import { tmpdir } from 'node:os'
import { Transform } from 'prosemirror-transform'
import { streamSSE } from 'hono/streaming'
import { getConnInfo } from '@hono/node-server/conninfo'
import { AuthError, RateLimiter, type Accounts } from '../auth/accounts.ts'
import { duplicateDoc } from '../model/duplicate.ts'
import type { SearchIndex } from '../model/search-index.ts'
import { ExtractError, extractText } from '../kb/extract.ts'
import type { KbService } from '../kb/service.ts'
import type { DatasetService } from '../datasets/service.ts'
import { TenantError, TenantService, tenantSettings } from '../auth/tenants.ts'
import type { StudyService } from '../research/service.ts'
import { PatientError, type PatientService } from '../tenancy/patients.ts'
import { ShareService } from '../tenancy/shares.ts'
import { PatientClaimService } from '../tenancy/claims.ts'
import { scanPhi, redactPhi } from '../ops/phi-scan.ts'
import type { CohortService } from '../research/cohort.ts'
import { apiSecurityHeaders, userFileHeaders } from './file-headers.ts'
import { registerImagingRoutes } from './routes/imaging.ts'
import { registerDicomRoutes, viewerHostOf } from './routes/dicom.ts'
import { registerImagingReviewRoutes } from './routes/imaging-review.ts'
import { draftFailure, registerImagingDraftRoutes } from './routes/imaging-draft.ts'
import { registerImagingStage3Routes } from './routes/imaging-stage3.ts'
import type { PacsForwardConfig } from '../imaging/pacs-forward.ts'
import { FindingsDraftService } from '../imaging/findings-draft.ts'
import { risPlainText } from '../imaging/ris-text.ts'
import { ImagingMetricsService } from '../imaging/metrics.ts'
import { registerImagingMetricsRoutes } from './routes/imaging-metrics.ts'
import { orthancFromEnv, type Orthanc } from '../imaging/orthanc.ts'
import { sharedPipeline, type ImagingPipeline } from '../imaging/pipeline.ts'
import { sharedInteractive, type ImagingInteractive } from '../imaging/interactive.ts'
import { sharedFollowup, type ImagingFollowup } from '../imaging/followup.ts'
import { registerMailCalendarRoutes } from './routes/mail-calendar.ts'
import { registerResearchRoutes } from './routes/research.ts'
import { registerPublicToolsApi } from './routes/public-tools-api.ts'
import { SURVEY_ID, SURVEY_VERSION, SurveyError, exportCsv, exportJson, validateSubmission, type SurveyResponseRow } from '../survey/clinician-survey.ts'
import { ReviewError, exportReviewsCsv, exportReviewsJson, hashReviewToken, newReviewToken, parseUpload as parseReviewUpload, progress as reviewProgress, validateAnswer as validateReviewAnswer, validateReferenceKey, type ExpertReviewExportEntry, type ReferenceKey, type ReviewPackage } from '../review/expert-review.ts'
import type { MemoryEvolution } from '../memory/evolve.ts'
import { MemoryError, type MemoryService } from '../memory/service.ts'
import { SkillTrainingService } from '../memory/skill-trainer.ts'
import type { SkillDomain } from '../memory/domain-adapters.ts'
import type { Notice, PostCheck } from '../collab/postcheck.ts'
import { verifyPrompt } from '../claims/service.ts'
import { docxFor, pptxFor } from '../convert/exports.ts'
import { bindDeckAssets, importPptx, PptxImportError } from '../convert/pptx-import.ts'
import { pptxTemplate } from '../convert/pptx-template.ts'
import { PptxVisuals, type ShapeVisuals } from '../convert/pptx-visuals.ts'
import { sourceIndex } from '../convert/source-pages.ts'
import { rebindSourceMap } from '../convert/source-rebind.ts'
import { indexById } from '../model/ids.ts'
import { aiStats, confirmBlocks } from '../model/provenance.ts'
import { aiDisclosure, provenanceProof } from '../model/provenance-report.ts'
import { ResultError, registerResult, visibleResults } from '../research/results.ts'
import { tableSourceProvider } from '../convert/pdf-crop.ts'
import type { Complete, VisionComplete } from '../harness/complete.ts'
import type { FullTextClient } from '../literature/fulltext.ts'
import { exportFontsParam, withFonts } from '../convert/fonts.ts'
import { templateCatalog } from '../model/deck-templates.ts'
import { DECK_THEMES, DEFAULT_THEME } from '../model/deck-themes.ts'
import { newTemplateDeck } from '../ops/deck.ts'
import { randomBytes, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { slideRenderKey, type SlideRenderer } from '../render/slides.ts'
import type { CrossrefClient } from '../literature/crossref.ts'
import { importReferences, parseReferences } from '../literature/import-refs.ts'
import { formatAma, formatCitation, normalizeDoi } from '../literature/format.ts'
import type { Article } from '../literature/types.ts'
import type { OpenAlexClient } from '../literature/openalex.ts'
import { newCommentId, type AgentGrantRow, type DocRow } from '../store/db.ts'
import { bindAssets, bindComments, DocxImportError, importDocx } from '../convert/docx-import.ts'
import type { DocParser } from '../convert/doc-parser.ts'
import type { Alerts } from '../ops-alert/alerts.ts'
import { importPdf, PdfImportError } from '../convert/pdf-import.ts'
import type { Ocr } from '../kb/ocr.ts'
import { AnchorError, attachComment, locate, threadMarks } from '../model/anchors.ts'
import { parseBlocks } from '../model/markdown.ts'
import type { CommitEvent, Documents } from '../model/runtime.ts'
import { schema } from '../model/schema.ts'
import type { OpService } from '../ops/service.ts'
import { pendingGroups, resolveSuggestions, slidePreviewView, withoutPending } from '../ops/suggest.ts'
import { EditBatch, OpError } from '../ops/types.ts'
import { acceptRevisionAndRetry, type RevisionFollowup } from '../ops/revision-decision.ts'
import { DeckEditBatch } from '../ops/deck.ts'
import { commentPrompt, wantsAi, phrBriefPrompt, type TurnBusEvent, type TurnOptions, type TurnService } from '../turns/service.ts'
import { referencePlan } from '../model/references.ts'
import { diff, read, ReadError } from '../views/read.ts'
import { deckRead } from '../views/deck.ts'
import { exportMarkdown, renderHtml } from '../views/render.ts'
import { MeasurementError, MeasurementService, measureSpace, SOURCE_KINDS, type SourceKind } from '../measurements/service.ts'
import { themePhoto } from '../model/theme-photos.ts'
import { Access, allows, type Level } from '../research/access.ts'
import type { ImageService } from '../images/service.ts'
import { UnsplashError } from '../images/unsplash.ts'
import { MailService } from '../mail/service.ts'
import { CalendarService } from '../calendar/service.ts'

export interface ApiDeps {
  docs: Documents
  /** 审稿时按页面图像核对表格用的图像模型（可选；没有时表格只按文字规则判断可信度） */
  reviewVision?: VisionComplete | null
  ops: OpService
  turns: TurnService
  postcheck: PostCheck
  crossref: CrossrefClient
  /** 参考文献导入时给只有 PMID 的条目补 DOI（可选）。 */
  pubmed?: PubMedClient
  /** OpenAlex 学术文献搜索与元数据解析（可选）。 */
  openalex?: OpenAlexClient
  /** 开放获取全文客户端（PMC / Unpaywall）；用于论断核对与 MCP oa_fulltext（可选）。 */
  fulltext?: FullTextClient | null
  /** 论断核对与四阶段深度审稿服务（可选；不传时在 buildApi 内按 docs + pubmed + fulltext 创建）。 */
  claims?: ClaimService
  /** 深度审稿使用的文本大模型完成函数（可选；优先于从 skillTrainer / evolution 提取）。 */
  reviewComplete?: Complete | null
  renderer: SlideRenderer
  accounts: Accounts
  /** 开发模式：允许把开发用户的数据转给正式账户。 */
  devMode: boolean
  /** Aegis-OS 接入是否开放（config.aegisEnabled）；关闭时相关接口一律 404。 */
  aegisEnabled?: boolean
  /** 固定对外公开 Origin（优先用于 OAuth/MCP 发现元数据，防 Host/Forwarded 头投毒）。 */
  publicOrigin?: string
  /** 是否信任反向代理发送的 X-Forwarded-Host / X-Forwarded-Proto: http。 */
  trustProxy?: boolean
  /** 语义检索嵌入服务（bge-m3，可选；供 KB 与 MCP Hub 工具目录混合排序使用）。 */
  embedder?: Embedder | null
  /** 外部注入的持久化工具目录（可选，默认按 store 创建）。 */
  toolCatalog?: ToolCatalog
  /** OAuth / CIMD 可选依赖注入（测试与自定义抓取器用）。 */
  oauthOpts?: OAuthServiceOptions
  /** 全文索引（改名、复制后立即更新）。 */
  search?: SearchIndex
  /** 参考资料库。 */
  kb?: KbService
  memory?: MemoryService
  /** 记忆演进（整理建议）；没有模型 key 时不可用。 */
  evolution?: MemoryEvolution
  /** 跨领域自监督退化-重构技能训练器（Track A）。 */
  skillTrainer?: SkillTrainingService
  /** 数据集（实验室数据分析）。 */
  datasets?: DatasetService
  /** 患者（按机构分库，见 docs/design/TENANCY.md）。 */
  patients?: PatientService
  /** 临床研究项目。 */
  studies?: StudyService
  /** 影像存储（Orthanc）；不给时按 ORTHANC_URL 组装，没配置为 null（上传与 DICOMweb 返回 503）。 */
  orthanc?: Orthanc | null
  /** 手工上传 DICOM 时接收未经去标识的原件（院内部署，config.imagingAcceptIdentified）；默认 false。 */
  imagingAcceptIdentified?: boolean
  /** 影像分析流水线；不给时有 Orthanc 就用进程内共用的一条，null 表示上传后不自动分析。 */
  imagingPipeline?: ImagingPipeline | null
  /** 阅片器点选分割（T2.3）；不给时有 Orthanc 就用进程内共用的，null 表示阅片器里不能点选。 */
  imagingInteractive?: ImagingInteractive | null
  /** 随访对比（T2.4）；不给时用进程内共用的，null 表示不开放。 */
  imagingFollowup?: ImagingFollowup | null
  /** PACS 自动转发配置（T3.8，默认关闭，院内部署传入共享密钥与 AE Title / IP 白名单）。 */
  pacsConfig?: Partial<PacsForwardConfig>
  /** 研究入组与研究数据集（不给时由 studies + patients 组装）。 */
  cohort?: CohortService
  /** 用户的 AI 工作区（对话里贴的图片放这里，AI 用 read_image 看）。 */
  workspaceDir?: (userId: string) => string
  /** Unsplash 图库（幻灯片搜图插图）；服务器没配 key 时 configured=false。 */
  images?: ImageService
  /** 知家分享给医生（不给时由 patients 组装）。 */
  shares?: ShareService
  /** 机构认领码与患者绑定（不给时由 patients 组装）。 */
  claims_patient?: PatientClaimService
  /** 访问判定（研究团队协作）；不给时按 store 新建一个。 */
  access?: Access
  /** 邮件工作流服务。 */
  mail?: MailService
  /** PDF 导入时给扫描页做 OCR（kb/ocr.ts）；不给时扫描页退回整页图片。 */
  pdfOcr?: Ocr
  /** PDF 导入主路径：本地 doc-parser 服务（Docling）；不给或不可用时退回 poppler */
  docParser?: DocParser | null
  /** 运维告警（PDF 解析服务不可用等） */
  alerts?: Alerts
  /** 日历与排期服务。 */
  calendar?: CalendarService
  /** Aegis-OS / MCP 共享回合注册表（可选；不传时在 buildApi 内自动创建）。 */
  turnRegistry?: TurnRegistry
  /**
   * 平台内 dsh 回合用的 MCP 依赖（index.ts 的 mcpDeps）。给了就让 Aegis 网关用同一份，
   * 保证外部智能体与 dsh 的工具行为一致；只在测试里不给，此时按本函数的依赖现拼一份。
   */
  mcpDeps?: McpDeps
  devUser: string
}

/**
 * 给 web 前端的 REST + SSE。用户写入（编辑、评论锚点、回滚）以 actor=user 进入同一操作层，
 * 不受 AI 守卫阻挡（PLATFORM.md §5.3）。
 */
export function buildApi(deps: ApiDeps): Hono<{ Variables: { user: string } }> {
  const { docs, ops, turns } = deps
  const store = docs.store
  const tenants = new TenantService(store, { devMode: deps.devMode })
  // 访问判定（研究团队协作，research/access.ts）：文档、数据集、资产谁能看谁能改都问它
  const access = deps.access ?? new Access(store)
  access.docText ??= (id: string) => JSON.stringify(docs.get(id).toJSON())
  if (deps.datasets && !deps.datasets.access) deps.datasets.access = access
  if (deps.images && !deps.images.access) deps.images.access = access
  const tenantFailure = (c: Context, err: unknown) => {
    if (err instanceof TenantError) return c.json({ error: err.message, code: err.code }, err.status)
    throw err
  }
  // 机构幻灯片模板：运行时登记按调用者机构过滤（MCP 也用同一份登记）
  const orgTemplates = new OrgTemplateService(store, tenants)
  setOrgTenantResolver(uid => tenants.of(uid).id)
  orgTemplates.loadAll()
  const mail = deps.mail ?? new MailService(store)
  const calendar = deps.calendar ?? new CalendarService(store, mail)
  const app = new Hono<{ Variables: { user: string } }>()
  // 阅片器子域名（VIEWER_HOST，docs/design/IMAGING_STUDIES.md「阅片器」）：该主机的请求全部交给阅片器入口，
  // 不进主站的任何路由（主站登录令牌、页面、其它接口在那里都不可用）。处理函数在影像路由注册时绑定。
  let viewerSurface: ((c: Context) => Promise<Response>) | null = null
  app.use('*', async (c, next) => {
    const vh = viewerHostOf()
    // 只看 Host（Caddy 原样转发；X-Forwarded-Host 可被客户端伪造，不用于分流）
    if (vh && viewerSurface && (c.req.header('host') ?? new URL(c.req.url).host) === vh) return viewerSurface(c)
    await next()
  })
  app.use('/api/*', apiSecurityHeaders)
  // Aegis-OS 尚未正式并入工作台：关闭时它的接口与发现清单都当作不存在（路由照常注册，打开开关即恢复）
  if (!deps.aegisEnabled) {
    const aegisOff: MiddlewareHandler = async c => c.json({ error: 'not found' }, 404)
    app.use('/api/aegis/*', aegisOff)
    app.use('/api/mcp', aegisOff)
    app.use('/api/mcp/*', aegisOff)
    app.use('/api/me/mcp-tokens', aegisOff)
    app.use('/api/me/mcp-tokens/*', aegisOff)
    app.use('/.well-known/aegis-*', aegisOff)
    app.use('/.well-known/mcp-bundle.json', aegisOff)
    for (const p of ['/.well-known/oauth-authorization-server', '/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/*', '/oauth/*', '/api/oauth/*']) app.use(p, aegisOff)
  }
  app.onError((err, c) => {
    const anyErr = err as any
    if (anyErr && typeof anyErr.status === 'number' && typeof anyErr.code === 'string') {
      return c.json({ error: anyErr.message, message: anyErr.message, code: anyErr.code }, anyErr.status as any)
    }
    console.error('[api.onError]', err)
    return c.json({ error: 'internal_error', message: err?.message || '服务器内部错误' }, 500)
  })
  /** 进程内 AI 调用的来源（审计写 via / confirmed_by；患者操作按来源走审核门） */
  const viaByReq = new WeakMap<Request, ViaInfo>()
  const invoke: Invoke = makeInvoker(app)
  // 健康检查（部署脚本、容器 healthcheck、反向代理用）：数据库可读即健康；嵌入服务状态只报告不影响结果
  app.get('/healthz', async c => {
    store.db.prepare('SELECT 1').get()
    return c.json({ ok: true, vector: deps.kb ? (await deps.kb.status()).vector : false })
  })

  // AAP-1.0 应用自描述清单（供本地 Aegis-OS Daemon `aegis app search/info/install/login` 发现）
  app.get('/.well-known/aegis-app.json', c => {
    c.header('Cache-Control', 'public, max-age=300')
    return c.json(AEGIS_APP_MANIFEST)
  })

  // 请求方看到的站点地址：优先取显式配置的 publicOrigin；未配置时校验 Host（仅当 trustProxy=true 时采信 X-Forwarded-Host 或降级 http）
  const VALID_HOST_RE = /^(?:\[[0-9a-fA-F:]+\]|[a-zA-Z0-9.-]+)(?::\d{1,5})?$/
  const requestOrigin = (c: Context) => {
    if (deps.publicOrigin) return deps.publicOrigin
    const u = new URL(c.req.url)
    const rawProto = c.req.header('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase()
    let proto = u.protocol.replace(':', '')
    if (rawProto === 'https') proto = 'https'
    else if (rawProto === 'http' && deps.trustProxy) proto = 'http'
    const rawXfHost = deps.trustProxy ? c.req.header('x-forwarded-host')?.split(',')[0]?.trim() : undefined
    const rawHost = c.req.header('host')?.trim()
    const host = (rawXfHost && VALID_HOST_RE.test(rawXfHost) ? rawXfHost : undefined)
      || (rawHost && VALID_HOST_RE.test(rawHost) ? rawHost : undefined)
      || u.host
    return `${proto}://${host}`
  }

  // aegis-os v0.9 的声明式 MCP 清单（aegis-mcp-bundle/v1）：地址按请求的 origin 生成完整 URL
  app.get('/.well-known/mcp-bundle.json', async c => {
    c.header('Cache-Control', 'public, max-age=300')
    c.header('Vary', 'Host, X-Forwarded-Host, X-Forwarded-Proto')
    return c.json(await buildMcpBundleManifest(requestOrigin(c)))
  })

  // 按模块的技能文档（MCP_MODULES.md §3.4）：说明与工具清单由模块注册表生成
  app.get('/.well-known/aegis-skills/:skill/SKILL.md', async (c, next) => {
    const m = /^heurion-([a-z]+)$/.exec(c.req.param('skill'))
    if (!m || !(MODULE_IDS as readonly string[]).includes(m[1]!)) return next()
    c.header('Cache-Control', 'public, max-age=300')
    return c.body(await moduleSkillDoc(m[1] as ModuleId), 200, { 'Content-Type': 'text/markdown; charset=utf-8' })
  })

  // AAP-1.0 第一方智能体技能包（供 `aegis-os app install heurion` 自动拉取至本地 Agent Skills 目录）
  app.get('/.well-known/aegis-skills/heurion-clinical-research/SKILL.md', c => {
    c.header('Cache-Control', 'public, max-age=300')
    const candidates = [
      join(process.cwd(), 'skills/heurion-clinical-research/SKILL.md'),
      join(process.cwd(), '../../skills/heurion-clinical-research/SKILL.md'),
    ]
    for (const p of candidates) {
      if (existsSync(p)) {
        return c.body(readFileSync(p, 'utf8'), 200, { 'Content-Type': 'text/markdown; charset=utf-8' })
      }
    }
    return c.body(
      `---\nname: heurion-clinical-research\ndescription: 知衡 (Heurion 2.0) 临床与科研智能工作台 SOP\n---\n# 知衡 (Heurion 2.0) AAP-1.0 Skill\n`,
      200,
      { 'Content-Type': 'text/markdown; charset=utf-8' },
    )
  })

  const aegisAuth = new AegisAuthService(store, 'heurion')
  const mcpAs = new OAuthService(store, aegisAuth, deps.oauthOpts)
  const mcpToolCatalog = deps.toolCatalog ?? new ToolCatalog(store)
  const aegisTurnRegistry = deps.turnRegistry ?? ((turns as unknown as { registry?: TurnRegistry })?.registry ?? new TurnRegistry())
  const aegisPubmed = deps.pubmed ?? new PubMedClient(fetch)
  const sharedClaims = deps.claims ?? new ClaimService(docs, aegisPubmed, deps.fulltext ?? null)
  const aegisMcpDeps: McpDeps = deps.mcpDeps ?? {
    docs,
    ops,
    claims: sharedClaims,
    renderer: deps.renderer,
    turns: aegisTurnRegistry,
    pubmed: aegisPubmed,
    crossref: deps.crossref,
    openalex: deps.openalex,
    ...(deps.fulltext ? { fulltext: deps.fulltext } : {}),
    // 以下两项只给 dsh 的 /mcp 校验平台签发的令牌用；Aegis 网关用授权令牌（AegisAuthService），不经过它们
    secret: randomBytes(32).toString('hex'), // 每进程随机，防止将来有人误用它签名时落到空密钥
    devMode: deps.devMode,
    devUser: deps.devUser,
    workspaceDir: deps.workspaceDir ?? (() => tmpdir()),
    isLiveSession: () => true,
    kb: deps.kb,
    memory: deps.memory,
    evolution: deps.evolution,
    datasets: deps.datasets,
    patients: deps.patients,
    shares: deps.shares,
    studies: deps.studies,
    cohort: deps.cohort,
    images: deps.images,
    access,
    invoke,
  }

  const { accounts } = deps
  const requestToken = (c: Context) => {
    const header = c.req.header('authorization')
    return header?.startsWith('Bearer ') ? header.slice(7) : c.req.query('token')
  }
  /**
   * 客户端 IP：生产里请求都经 Caddy 转发，直连方是内网 / 本机地址时取 Caddy 写的 X-Real-IP
   * （否则所有人共用一个 IP——登录限流变成全站共用、审计记不到真实来源）。直连公网地址时不信任这个头。
   */
  const clientIp = (c: Context) => {
    let remote = 'unknown'
    try { remote = getConnInfo(c).remote.address ?? 'unknown' } catch { /* 测试环境没有连接信息 */ }
    const forwarded = c.req.header('x-real-ip')?.trim()
    const viaProxy = /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|::1$|::ffff:(127|10|192\.168|172\.(1[6-9]|2\d|3[01]))\.|fc|fd)/i.test(remote)
    if (forwarded && (viaProxy || (remote === 'unknown' && (deps.trustProxy === true || Boolean(process.env.VITEST))))) {
      return forwarded
    }
    return remote
  }
  /** 审计：谁、什么时候、从哪里、对什么做了什么（M2；管理员在「用户管理 → 审计日志」查看）。 */
  const audit = (c: Context, action: string, e: { actor?: string | null; target?: string | null; detail?: string | null; status?: number } = {}) => {
    try {
      const v = viaByReq.get(c.req.raw)
      store.addAudit({ actor: e.actor !== undefined ? e.actor : (c.get('user') as string | undefined) ?? null, action, target: e.target ?? null, detail: e.detail ?? null, ip: v ? 'ai' : clientIp(c), status: e.status ?? null, via: v?.via ?? null, confirmed_by: v?.confirmedBy ?? null })
    } catch (err) { console.error('[audit]', err) }
  }
  const AUDITED: Array<{ method: string; re: RegExp; action: string }> = [
    { method: 'GET', re: /^\/api\/docs\/[^/]+\/export\.(docx|pptx|md)$/, action: 'doc.export' },
    { method: 'DELETE', re: /^\/api\/docs\/[^/]+$/, action: 'doc.trash' },
    { method: 'POST', re: /^\/api\/docs\/[^/]+\/slides\/[^/]+\/photo$/, action: 'deck.add_photo' },
    { method: 'DELETE', re: /^\/api\/docs\/[^/]+\/purge$/, action: 'doc.purge' },
    { method: 'POST', re: /^\/api\/docs\/[^/]+\/restore$/, action: 'doc.restore' },
    { method: 'DELETE', re: /^\/api\/projects\/[^/]+$/, action: 'project.delete' },
    { method: 'GET', re: /^\/api\/kb\/[^/]+\/file$/, action: 'kb.download' },
    { method: 'DELETE', re: /^\/api\/kb\/[^/]+$/, action: 'kb.delete' },
    { method: 'DELETE', re: /^\/api\/memory$/, action: 'memory.clear' },
    { method: 'GET', re: /^\/api\/memory-export$/, action: 'memory.export' },
    { method: 'POST', re: /^\/api\/memory-import$/, action: 'memory.import' },
    { method: 'POST', re: /^\/api\/datasets$/, action: 'dataset.upload' },
    { method: 'DELETE', re: /^\/api\/studies\/[^/]+$/, action: 'study.delete' },
    { method: 'POST', re: /^\/api\/studies\/[^/]+\/members$/, action: 'study.member_add' },
    { method: 'PATCH', re: /^\/api\/studies\/[^/]+\/members\/[^/]+$/, action: 'study.member_role' },
    { method: 'DELETE', re: /^\/api\/studies\/[^/]+\/members\/[^/]+$/, action: 'study.member_remove' },
    { method: 'POST', re: /^\/api\/studies\/[^/]+\/transfer$/, action: 'study.transfer' },
    { method: 'POST', re: /^\/api\/studies\/[^/]+\/handover$/, action: 'study.handover' },
    { method: 'POST', re: /^\/api\/studies\/[^/]+\/cohort$/, action: 'study.enroll' },
    { method: 'DELETE', re: /^\/api\/studies\/[^/]+\/cohort\/[^/]+$/, action: 'study.unenroll' },
    { method: 'POST', re: /^\/api\/studies\/[^/]+\/cohort\/dataset$/, action: 'study.cohort_dataset' },
    { method: 'PATCH', re: /^\/api\/tenant$/, action: 'tenant.update' },
    { method: 'POST', re: /^\/api\/patients$/, action: 'patient.create' },
    { method: 'POST', re: /^\/api\/tenant\/departments$/, action: 'tenant.department_create' },
    { method: 'PATCH', re: /^\/api\/tenant\/departments\/[^/]+$/, action: 'tenant.department_rename' },
    { method: 'DELETE', re: /^\/api\/tenant\/departments\/[^/]+$/, action: 'tenant.department_delete' },
    { method: 'PUT', re: /^\/api\/tenant\/departments\/[^/]+\/members$/, action: 'tenant.department_members' },
    { method: 'POST', re: /^\/api\/phr\/[^/]+\/shares$/, action: 'phr.share_create' },
    { method: 'DELETE', re: /^\/api\/phr\/shares\/[^/]+$/, action: 'phr.share_revoke' },
    { method: 'POST', re: /^\/api\/shares\/[^/]+\/import$/, action: 'share.import' },
    { method: 'GET', re: /^\/api\/shares\/[^/]+\/files\/[^/]+$/, action: 'share.file_download' },
    { method: 'POST', re: /^\/api\/phr\/[^/]+\/archive$/, action: 'phr.archive_doc' },
    { method: 'POST', re: /^\/api\/phr\/[^/]+\/brief$/, action: 'phr.brief' },
    { method: 'POST', re: /^\/api\/patients\/[^/]+\/labs$/, action: 'patient.lab_add' },
    { method: 'DELETE', re: /^\/api\/patients\/[^/]+$/, action: 'patient.delete' },
    { method: 'GET', re: /^\/api\/patients\/[^/]+\/files\/[^/]+$/, action: 'patient.file_download' },
    { method: 'POST', re: /^\/api\/patients\/[^/]+\/team$/, action: 'patient.team_add' },
    { method: 'DELETE', re: /^\/api\/patients\/[^/]+\/team\/[^/]+$/, action: 'patient.team_remove' },
    { method: 'PATCH', re: /^\/api\/tenant\/members\/[^/]+$/, action: 'tenant.member_update' },
    { method: 'POST', re: /^\/api\/tenant\/invites$/, action: 'tenant.invite' },
    { method: 'POST', re: /^\/api\/me\/invites\/[^/]+\/accept$/, action: 'tenant.join' },
    { method: 'POST', re: /^\/api\/me\/invites\/[^/]+\/decline$/, action: 'tenant.invite_decline' },
    { method: 'POST', re: /^\/api\/tenant\/leave$/, action: 'tenant.leave' },
    { method: 'DELETE', re: /^\/api\/tenant\/members\/[^/]+$/, action: 'tenant.member_remove' },
    { method: 'POST', re: /^\/api\/tenant\/templates$/, action: 'tenant.template_create' },
    { method: 'PATCH', re: /^\/api\/tenant\/templates\/[^/]+$/, action: 'tenant.template_update' },
    { method: 'DELETE', re: /^\/api\/tenant\/templates\/[^/]+$/, action: 'tenant.template_delete' },
    { method: 'PUT', re: /^\/api\/tenant\/templates\/[^/]+\/logo$/, action: 'tenant.template_logo' },
    { method: 'DELETE', re: /^\/api\/tenant\/templates\/[^/]+\/logo$/, action: 'tenant.template_logo_clear' },
    { method: 'DELETE', re: /^\/api\/tenant\/invites\/[^/]+$/, action: 'tenant.invite_revoke' },
    { method: 'POST', re: /^\/api\/platform\/tenants$/, action: 'platform.tenant_create' },
    { method: 'PATCH', re: /^\/api\/platform\/tenants\/[^/]+$/, action: 'platform.tenant_status' },
    { method: 'POST', re: /^\/api\/datasets\/[^/]+\/phi$/, action: 'dataset.phi_resolve' },
    { method: 'DELETE', re: /^\/api\/datasets\/[^/]+$/, action: 'dataset.delete' },
    { method: 'PATCH', re: /^\/api\/admin\/users\/[^/]+$/, action: 'admin.user_update' },
    { method: 'POST', re: /^\/api\/admin\/users\/[^/]+\/reset-password$/, action: 'admin.user_reset_password' },
    { method: 'POST', re: /^\/api\/admin\/users\/[^/]+\/logout$/, action: 'admin.user_logout' },
    { method: 'PUT', re: /^\/api\/admin\/settings$/, action: 'admin.settings' },
    { method: 'POST', re: /^\/api\/auth\/logout-everywhere$/, action: 'auth.logout_everywhere' },
    { method: 'PATCH', re: /^\/api\/me$/, action: 'account.update' },
    { method: 'POST', re: /^\/api\/me\/email$/, action: 'account.bind_email' },
  ]
  /** 审计目标：文档记「文档 id《标题》」，资料记文件名，用户记用户名。 */
  // 只有操作者自己的资源才记标题：越权尝试（别人的 id）只记 id——否则别的机构的标题会进到操作者所在机构的审计里
  const auditTarget = (path: string, actor: string | null): string | null => {
    const doc = /^\/api\/docs\/([^/]+)/.exec(path)?.[1]
    if (doc) { const d = store.getDoc(doc); return d && actor && access.docRole(actor, d) ? `文档 ${doc}《${d.title}》` : `文档 ${doc}` }
    const kb = /^\/api\/kb\/([^/]+)/.exec(path)?.[1]
    if (kb) { const f = store.getKbFile(kb); return f && f.owner === actor ? `资料 ${kb}《${f.name}》` : `资料 ${kb}` }
    const user = /^\/api\/admin\/users\/([^/]+)/.exec(path)?.[1]
    if (user) { const u = actor && accounts.isAdmin(actor) ? store.getUser(user) : undefined; return u ? `用户 ${u.username}` : `用户 ${user}` }
    const project = /^\/api\/projects\/([^/]+)/.exec(path)?.[1]
    if (project) { const p = store.getProject(project); return p && p.owner === actor ? `项目《${p.name}》` : `项目 ${project}` }
    const study = /^\/api\/studies\/([^/]+)/.exec(path)?.[1]
    if (study) { const st = store.getStudy(study); return st && actor && store.studyRole(st.id, actor) ? `研究《${st.title}》` : `研究 ${study}` }
    return null
  }
  const authFailure = (c: Context, err: unknown) => {
    if (err instanceof AuthError) return c.json({ error: err.message, code: err.code }, err.status)
    throw err
  }

  // —— 账户（不需要登录） ——
  app.get('/api/auth/config', c => c.json({ has_users: store.countUsers() > 0, dev_mode: deps.devMode }))
  // 防机器人：注册 / 登录前领一道工作量证明题（见 auth/bot-guard.ts）
  app.get('/api/auth/challenge', c => {
    c.header('Cache-Control', 'no-store')
    return c.json(accounts.bots.issue(clientIp(c)))
  })
  /** 邀请链接：注册页显示「加入 XX」。 */
  app.get('/api/invites/:code', c => {
    try { return c.json(tenants.checkInvite(c.req.param('code'))) } catch (err) { return tenantFailure(c, err) }
  })
  app.post('/api/auth/register', async c => {
    const body = await c.req.json().catch(() => ({})) as { username?: string }
    try {
      const r = accounts.register(body as never, clientIp(c))
      audit(c, 'auth.register', { actor: r.user.id, detail: `用户名 ${body.username ?? ''}`, status: 201 })
      return c.json(r, 201)
    } catch (err) {
      if (err instanceof AuthError) audit(c, 'auth.register_failed', { actor: null, detail: `用户名 ${String(body.username ?? '').slice(0, 64)}：${err.code}`, status: err.status })
      return authFailure(c, err)
    }
  })
  // 找回密码：发验证码（不暴露邮箱是否注册）→ 验证码 + 新密码
  app.post('/api/auth/password-code', async c => {
    try {
      return c.json(await accounts.sendResetCode(await c.req.json(), clientIp(c)))
    } catch (err) { return authFailure(c, err) }
  })
  app.post('/api/auth/reset-password', async c => {
    const body = await c.req.json().catch(() => ({})) as { email?: string }
    try {
      const r = accounts.resetPassword(body as never) as { user?: { id: string } }
      audit(c, 'auth.reset_password', { actor: r.user?.id ?? null, detail: `邮箱 ${String(body.email ?? '').slice(0, 120)}`, status: 200 })
      return c.json(r)
    } catch (err) {
      if (err instanceof AuthError) audit(c, 'auth.reset_password_failed', { actor: null, detail: `邮箱 ${String(body.email ?? '').slice(0, 120)}：${err.code}`, status: err.status })
      return authFailure(c, err)
    }
  })
  app.post('/api/auth/login', async c => {
    const body = await c.req.json().catch(() => ({})) as { username?: string }
    try {
      const r = accounts.login(body as never, clientIp(c))
      audit(c, 'auth.login', { actor: r.user.id, status: 200 })
      return c.json(r)
    } catch (err) {
      // 失败的登录记用户名（不记密码），便于发现撞库
      if (err instanceof AuthError) audit(c, 'auth.login_failed', { actor: null, detail: `用户名 ${String(body.username ?? '').slice(0, 64)}：${err.code}`, status: err.status })
      return authFailure(c, err)
    }
  })

  // —— 免登录临床科研公开小工具接口（无状态、限流） ——
  registerPublicToolsApi(app, { pubmed: deps.pubmed, crossref: deps.crossref, getClientIp: clientIp })

  // —— 官网匿名问卷（/survey）：免登录提交；IP 只用于内存里的限流，不写库 ——
  const surveyHits = new Map<string, number[]>()
  app.post(`/api/public/survey/${SURVEY_ID}`, async c => {
    const ip = clientIp(c)
    const now = Date.now()
    const recent = (surveyHits.get(ip) ?? []).filter(t => now - t < 3_600_000)
    if (recent.length >= 10) return c.json({ error: '提交太频繁，请稍后再试', code: 'rate_limited' }, 429)
    const text = await c.req.text()
    if (text.length > 64_000) return c.json({ error: '提交内容过大', code: 'too_large' }, 413)
    let body: unknown
    try { body = JSON.parse(text) } catch { return c.json({ error: '提交格式不对', code: 'bad_request' }, 400) }
    // 蜜罐字段：页面上对人隐藏，机器人会填
    if (body && typeof body === 'object' && (body as { website?: unknown }).website) return c.json({ ok: true })
    try {
      const sub = validateSubmission(body)
      recent.push(now)
      surveyHits.set(ip, recent)
      if (surveyHits.size > 5000) surveyHits.clear()
      const saved = store.addSurveyResponse(SURVEY_ID, SURVEY_VERSION, sub)
      return c.json({ ok: true, id: saved.id })
    } catch (err) {
      if (err instanceof SurveyError) return c.json({ error: err.message, code: err.code }, 400)
      throw err
    }
  })

  // —— 专家审阅页（/review/<token>，review/expert-review.ts）：凭私密链接免登录；读题、逐条存答案、下载测试稿 ——
  const reviewOf = (c: Context) => {
    const token = c.req.param('token') ?? ''
    const id = token.length >= 20 && token.length <= 64 ? store.expertReviewByToken(hashReviewToken(token)) : undefined
    return id ? store.getExpertReview(id) : undefined
  }
  const reviewWrites = new Map<string, number[]>()
  app.get('/api/public/expert-review/:token', c => {
    const r = reviewOf(c)
    if (!r) return c.json({ error: '链接无效或已失效', code: 'not_found' }, 404)
    const pkg = r.pkg as ReviewPackage
    const answers = Object.fromEntries(store.expertReviewAnswers(r.id).map(a => [a.key, a.value]))
    c.header('Cache-Control', 'no-store')
    return c.json({ package: pkg, answers, progress: reviewProgress(pkg, answers), updated_at: r.updated_at })
  })
  app.put('/api/public/expert-review/:token/answers', async c => {
    const r = reviewOf(c)
    if (!r) return c.json({ error: '链接无效或已失效', code: 'not_found' }, 404)
    const t = Date.now()
    const recent = (reviewWrites.get(r.id) ?? []).filter(x => t - x < 60_000)
    if (recent.length >= 300) return c.json({ error: '保存太频繁，请稍后再试', code: 'rate_limited' }, 429)
    recent.push(t)
    reviewWrites.set(r.id, recent)
    const text = await c.req.text()
    if (text.length > 200_000) return c.json({ error: '提交内容过大', code: 'too_large' }, 413)
    let body: { answers?: Array<{ key?: unknown; value?: unknown }> }
    try { body = JSON.parse(text) } catch { return c.json({ error: '提交格式不对', code: 'bad_request' }, 400) }
    const pkg = r.pkg as ReviewPackage
    try {
      const list = (Array.isArray(body.answers) ? body.answers : []).slice(0, 200).map(a => validateReviewAnswer(pkg, a?.key, a?.value))
      for (const a of list) store.setExpertReviewAnswer(r.id, a.key, a.value)
    } catch (err) {
      if (err instanceof ReviewError) return c.json({ error: err.message, code: err.code }, 400)
      throw err
    }
    const answers = Object.fromEntries(store.expertReviewAnswers(r.id).map(a => [a.key, a.value]))
    return c.json({ ok: true, progress: reviewProgress(pkg, answers) })
  })
  app.get('/api/public/expert-review/:token/files/:name', c => {
    const r = reviewOf(c)
    const f = r ? store.expertReviewFile(r.id, c.req.param('name')) : undefined
    if (!f) return c.json({ error: '没有这个文件', code: 'not_found' }, 404)
    return c.body(Buffer.from(f.bytes), 200, {
      'Content-Type': f.mime, 'Cache-Control': 'no-store',
      'Content-Disposition': `attachment; filename="${c.req.param('name').replace(/[^\w.-]/g, '_')}"`,
    })
  })

  // —— AAP-1.0 统一身份鉴权与 MCP 网关（支持 RFC 8628 设备码免密绑定、Session 令牌、账号密码兑换、或 aegis_at_heurion.* 令牌） ——
  // RFC 8628 / OAuth 客户端（如 aegis-os v0.9 的 `mcp login --device-code`）用表单提交，老客户端用 JSON：两种都收。
  // OAuth 的 scope（空格或逗号分隔，如 `writing:rw literature:r`）在没给 modules 时当作模块权限。
  const readAuthBody = async (c: Context): Promise<Record<string, unknown>> => {
    const AUTH_BODY_MAX = 16 * 1024
    const contentLen = Number(c.req.header('content-length') ?? 0)
    if (Number.isFinite(contentLen) && contentLen > AUTH_BODY_MAX) {
      throw new OAuthError('invalid_request', '请求体超过 16KB 上限', 413)
    }
    const rawBytes = new Uint8Array(await c.req.arrayBuffer())
    if (rawBytes.byteLength > AUTH_BODY_MAX) {
      throw new OAuthError('invalid_request', '请求体超过 16KB 上限', 413)
    }
    const rawText = new TextDecoder('utf-8').decode(rawBytes)
    let body: Record<string, unknown> = {}
    if ((c.req.header('content-type') ?? '').includes('application/x-www-form-urlencoded')) {
      body = Object.fromEntries(new URLSearchParams(rawText))
      for (const k of ['ttl_secs', 'ttl_days']) if (typeof body[k] === 'string' && body[k] !== '') body[k] = Number(body[k])
    } else if (rawText.trim()) {
      try {
        const parsed = JSON.parse(rawText)
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) body = parsed as Record<string, unknown>
      } catch { /* 保持空对象 */ }
    }
    if ((body.modules === undefined || body.modules === '') && typeof body.scope === 'string' && body.scope.trim()) {
      const hasValidModuleScope = body.scope.trim().split(/[\s,]+/).some(p => /^[a-z]+(:(r|rw))?$/.test(p) && (MODULE_IDS as readonly string[]).includes(p.split(':')[0]!))
      if (hasValidModuleScope) {
        const parsedScope = scopeToModules(body.scope)
        if (Object.keys(parsedScope).length > 0) body.modules = parsedScope
      }
    }
    return body
  }

  // 浏览器里的 MCP 客户端直连网关要跨域：只用 Bearer 令牌、不带 Cookie，开放 * 不放大权限
  const mcpCors = cors({ origin: '*', allowMethods: ['GET', 'POST', 'PUT', 'OPTIONS'], allowHeaders: ['Content-Type', 'Authorization', 'Accept', 'Mcp-Protocol-Version', 'Mcp-Session-Id', 'X-Agent-Id', 'X-Aegis-Agent-Id', 'X-Aegis-Org-Id', 'X-Aegis-Session-Id', 'X-Aegis-Turn-Id', 'X-Aegis-Lease-Token'], exposeHeaders: ['WWW-Authenticate', 'Mcp-Session-Id', 'X-Aegis-Turn-Id'], maxAge: 600 })

  // —— MCP 的 OAuth 2.1（aegis/oauth.ts；MCP_MODULES.md §0.4）——
  // 元数据、注册、令牌、撤销对浏览器里的 MCP 客户端（如 MCP Inspector）开放跨域：都用 Bearer，不涉及 Cookie
  const mcpAsCors = cors({ origin: '*', allowMethods: ['GET', 'POST', 'OPTIONS'], allowHeaders: ['Content-Type', 'Authorization', 'Mcp-Protocol-Version'], exposeHeaders: ['WWW-Authenticate'], maxAge: 600 })
  for (const p of ['/.well-known/oauth-authorization-server', '/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/*', '/oauth/register', '/oauth/token', '/oauth/revoke']) app.use(p, mcpAsCors)
  const mcpAsFail = (c: Context, err: unknown) => {
    if (err instanceof OAuthError) return c.json(err.body(), err.status as 400)
    throw err
  }
  app.get('/.well-known/oauth-authorization-server', c => {
    c.header('Vary', 'Host, X-Forwarded-Host, X-Forwarded-Proto')
    return c.json(authServerMetadata(requestOrigin(c)))
  })
  app.get('/.well-known/oauth-protected-resource', c => {
    c.header('Vary', 'Host, X-Forwarded-Host, X-Forwarded-Proto')
    return c.json(protectedResourceMetadata(requestOrigin(c), '/api/mcp'))
  })
  app.get('/.well-known/oauth-protected-resource/*', c => {
    c.header('Vary', 'Host, X-Forwarded-Host, X-Forwarded-Proto')
    return c.json(protectedResourceMetadata(requestOrigin(c), c.req.path.slice('/.well-known/oauth-protected-resource'.length)))
  })
  const mcpRegisterLimit = new RateLimiter(30, 60 * 60_000)
  const deviceIssueLimit = new RateLimiter(20, 15 * 60_000)
  const tokenIssueLimit = new RateLimiter(120, 5 * 60_000)
  app.post('/oauth/register', async c => {
    if (mcpRegisterLimit.hit(clientIp(c))) return c.json({ error: 'temporarily_unavailable', error_description: '注册太频繁，请稍后再试' }, 429)
    try { return c.json(mcpAs.register(await c.req.json().catch(() => ({})) as Record<string, unknown>), 201) } catch (err) { return mcpAsFail(c, err) }
  })
  app.get('/oauth/authorize', async c => {
    try {
      return c.redirect((await mcpAs.authorize(c.req.query(), requestOrigin(c))).redirect, 302)
    } catch (err) {
      // 客户端或回调地址不对：不能重定向回去（防开放重定向），直接显示错误
      if (err instanceof OAuthError) return c.text(`授权请求无效：${err.message}`, 400)
      throw err
    }
  })
  app.post('/oauth/token', async c => {
    c.header('Cache-Control', 'no-store')
    if (tokenIssueLimit.hit(clientIp(c))) return c.json({ error: 'slow_down', error_description: '请求过于频繁，请稍后再试' }, 429)
    try { return c.json(mcpAs.token(await readAuthBody(c), requestOrigin(c))) } catch (err) { return mcpAsFail(c, err) }
  })
  app.post('/oauth/revoke', async c => {
    try {
      const body = await readAuthBody(c)
      mcpAs.revoke(typeof body.token === 'string' ? body.token : undefined)
      return c.body(null, 200)
    } catch (err) { return mcpAsFail(c, err) }
  })

  app.post('/api/aegis/auth/device', async c => {
    if (viaByReq.get(c.req.raw)) {
      return c.json({ error: 'AI 不能自行发起设备授权码', code: 'human_only' }, 403)
    }
    if (deviceIssueLimit.hit(clientIp(c))) {
      return c.json({ error: 'slow_down', error_description: '请求过于频繁，请稍后再试', code: 'rate_limited' }, 429)
    }
    let body: {
      name?: string
      node_pubkey?: string
      tool_scope?: 'all' | 'canvas' | 'clinical' | 'research' | 'readonly'
      modules?: unknown
      write_mode?: 'direct' | 'tracked'
      ttl_secs?: number
    }
    try {
      body = await readAuthBody(c) as typeof body
    } catch (err) {
      if (err instanceof OAuthError) return c.json({ ...err.body(), code: err.error }, err.status as 413)
      throw err
    }
    const defaultModules = body.modules === undefined && body.tool_scope === undefined
      ? { writing: 'rw', literature: 'rw', knowledge: 'rw', memory: 'rw', admin: 'r' }
      : body.modules
    try {
      const created = aegisAuth.createDeviceCode({
        name: body.name,
        nodePubkey: body.node_pubkey ?? null,
        toolScope: body.tool_scope ?? 'all',
        modules: defaultModules,
        writeMode: body.write_mode ?? 'tracked',
        ttlSecs: body.ttl_secs,
      })
      // RFC 8628：verification_uri 给完整地址，另给 verification_uri_complete（带用户码，终端可直接打印成可点链接）
      const uri = `${requestOrigin(c)}${created.verification_uri}`
      return c.json({ ...created, verification_uri: uri, verification_uri_complete: uri }, 201)
    } catch (err) {
      return c.json({ error: (err as Error).message, code: 'bad_device_request' }, 400)
    }
  })

  app.post('/api/aegis/auth/token', async c => {
    c.header('Cache-Control', 'no-store')
    if (viaByReq.get(c.req.raw)) {
      return c.json({ error: 'AI 不能自行签发 Aegis 授权令牌', code: 'human_only' }, 403)
    }
    if (tokenIssueLimit.hit(clientIp(c))) {
      return c.json({ error: 'slow_down', error_description: '请求过于频繁，请稍后再试', code: 'rate_limited' }, 429)
    }
    let body: {
      grant_type?: string
      device_code?: string
      username?: string
      password?: string
      name?: string
      node_pubkey?: string
      tool_scope?: 'all' | 'canvas' | 'clinical' | 'research' | 'readonly'
      modules?: unknown
      permissions?: string[]
      doc_ids?: string[] | null
      write_mode?: 'direct' | 'tracked'
      ttl_days?: number | null
    }
    try {
      body = await readAuthBody(c) as typeof body
    } catch (err) {
      if (err instanceof OAuthError) return c.json({ ...err.body(), code: err.error }, err.status as 413)
      throw err
    }
    const expiresInSec = (expiresAt: string | null) => expiresAt
      ? Math.max(1, Math.floor((Date.parse(expiresAt) - Date.now()) / 1000))
      : undefined
    if (body.device_code) {
      const polled = aegisAuth.pollDeviceCode(body.device_code)
      // RFC 8628 §3.5：标准客户端读顶层 error 的英文错误码决定继续轮询还是放弃，中文说明放 error_description；code 保留给老客户端
      if (polled.status === 'pending') {
        return c.json({ error: 'authorization_pending', error_description: polled.error, code: 'authorization_pending' }, 428 as any)
      }
      if (polled.status === 'expired') {
        return c.json({ error: 'expired_token', error_description: polled.error, code: 'expired_token' }, 400)
      }
      if (polled.status !== 'approved') {
        return c.json({
          error: polled.status === 'consumed' ? 'access_denied' : 'invalid_grant',
          error_description: polled.error,
          code: polled.status === 'consumed' ? 'token_already_consumed' : 'invalid_device_code',
        }, 400)
      }
      const expIn = expiresInSec(polled.grant.expires_at)
      return c.json({
        access_token: polled.token,
        token_type: 'Bearer',
        app_id: 'heurion',
        grant_id: polled.grant.id,
        token_prefix: polled.grant.token_prefix,
        bound_user: {
          id: polled.user.id,
          username: polled.user.username,
          display_name: polled.user.display_name,
          role: polled.user.role,
          tenant_role: polled.user.tenant_role,
        },
        bound_org: polled.tenant
          ? { id: polled.tenant.id, name: polled.tenant.name, kind: polled.tenant.kind }
          : null,
        bound_node_pubkey: polled.grant.aegis_node_pubkey,
        tool_scope: polled.grant.tool_scope,
        modules: grantModules(polled.grant),
        write_mode: polled.grant.write_mode,
        expires_at: polled.grant.expires_at,
        ...(expIn !== undefined ? { expires_in: expIn } : {}),
      }, 201)
    }
    let userId = accounts.userFor(requestToken(c))
    if (!userId && body.username && body.password) {
      try {
        const loginRes = accounts.verifyCredentials({ username: body.username, password: body.password }, clientIp(c))
        userId = loginRes.user.id
      } catch (err) {
        return authFailure(c, err)
      }
    }
    if (!userId) {
      return c.json({ error: '请先登录或提供有效的医生/研究员账号凭证', code: 'unauthorized' }, 401)
    }
    try {
      const issued = aegisAuth.issueGrant({
        userId,
        name: body.name,
        nodePubkey: body.node_pubkey ?? null,
        toolScope: body.tool_scope ?? 'all',
        modules: body.modules,
        permissions: body.permissions ?? ['*'],
        docIds: body.doc_ids ?? null,
        writeMode: body.write_mode ?? 'tracked',
        ttlDays: body.ttl_days === undefined ? 90 : body.ttl_days,
      })
      audit(c, 'aegis.grant_issue', {
        actor: userId,
        target: issued.grant.id,
        detail: `Aegis Grant ${issued.grant.name} (modules=${formatModuleGrant(grantModules(issued.grant))})`,
        status: 201,
      })
      const expIn = expiresInSec(issued.grant.expires_at)
      return c.json({
        access_token: issued.token,
        token_type: 'Bearer',
        app_id: 'heurion',
        grant_id: issued.grant.id,
        token_prefix: issued.grant.token_prefix,
        bound_user: {
          id: issued.user.id,
          username: issued.user.username,
          display_name: issued.user.display_name,
          role: issued.user.role,
          tenant_role: issued.user.tenant_role,
        },
        bound_org: issued.tenant
          ? { id: issued.tenant.id, name: issued.tenant.name, kind: issued.tenant.kind }
          : null,
        bound_node_pubkey: issued.grant.aegis_node_pubkey,
        tool_scope: issued.grant.tool_scope,
        modules: grantModules(issued.grant),
        write_mode: issued.grant.write_mode,
        expires_at: issued.grant.expires_at,
        ...(expIn !== undefined ? { expires_in: expIn } : {}),
      }, 201)
    } catch (err) {
      return c.json({ error: (err as Error).message, code: 'bad_grant_request' }, 400)
    }
  })

  app.delete('/api/aegis/auth/token', async c => {
    const rawBearer = requestToken(c)?.trim() ?? ''
    if (/^(?:aegis_at_[a-z0-9_-]+|h1_agt|hr_pat|hr_oat)\./.test(rawBearer)) {
      const v = aegisAuth.verifyGrantToken(rawBearer)
      if (!v.ok) return c.json({ error: v.error, code: v.code }, 401)
      store.revokeAgentGrant(v.verified.grant.id, v.verified.user.id)
      audit(c, 'aegis.grant_revoke', { actor: v.verified.user.id, target: v.verified.grant.id, status: 200 })
      return c.json({ ok: true, revoked_grant_id: v.verified.grant.id })
    }
    const userId = accounts.userFor(rawBearer)
    if (!userId) return c.json({ error: '请先登录', code: 'unauthorized' }, 401)
    const body = await c.req.json().catch(() => ({})) as { grant_id?: string }
    const grantId = body.grant_id ?? c.req.query('grant_id')
    if (!grantId) return c.json({ error: '缺少 grant_id', code: 'missing_grant_id' }, 400)
    const ok = store.revokeAgentGrant(grantId, userId)
    if (!ok) return c.json({ error: '未找到该授权令牌或已吊销', code: 'not_found' }, 404)
    audit(c, 'aegis.grant_revoke', { actor: userId, target: grantId, status: 200 })
    return c.json({ ok: true, revoked_grant_id: grantId })
  })

  // —— 外部 MCP 接入（docs/design/MCP_MODULES.md）——
  // 通用地址 /api/mcp[/<模块>]：任何 MCP 客户端（Streamable HTTP）带个人访问令牌 hr_pat.* 即可接入；
  // /api/aegis/mcp[/<模块>] 是 AAP-1.0 的兼容地址（计划停用），两者是同一个处理函数。
  // 401 时按 MCP 鉴权规范带 WWW-Authenticate，指向受保护资源元数据（支持 OAuth 的客户端据此自动走授权）
  // scope：客户端按它申请权限（MCP 鉴权规范：优先于资源元数据的 scopes_supported）。整站地址默认申请默认开放模块的读写，
  // 按模块的地址只申请该模块；用户在确认页还能再改。模块没授权的 403 按 insufficient_scope 返回，客户端可据此追加授权。
  const withAuthChallenge = async (c: Context, res: Response) => {
    const meta = `resource_metadata="${requestOrigin(c)}/.well-known/oauth-protected-resource${c.req.path}"`
    const mod = c.req.param('module')
    const vertical: VerticalMcpId | null = c.req.path.endsWith('/writing-studio')
      ? 'writing-studio'
      : c.req.path.endsWith('/deep-review')
        ? 'deep-review'
        : null
    const scope = vertical
      ? VERTICAL_REQUIRED_SCOPE[vertical]
      : mod && (MODULE_IDS as readonly string[]).includes(mod)
        ? `${mod}:rw`
        : MODULES.filter(m => m.external === 'open').map(m => `${m.id}:rw`).join(' ')
    if (res.status === 401 && !res.headers.has('www-authenticate')) res.headers.set('WWW-Authenticate', `Bearer ${meta}, scope="${scope}"`)
    else if (res.status === 403 && (mod || vertical) && !res.headers.has('www-authenticate')) {
      const code = ((await res.clone().json().catch(() => ({}))) as { code?: string }).code
      if (code === 'module_not_granted') res.headers.set('WWW-Authenticate', `Bearer error="insufficient_scope", scope="${scope}", ${meta}`)
    }
    return res
  }
  // Phase 0：零鉴权无状态公共临床科研 MCP 服务（不受 HEURION_AEGIS 开关限制，服务 Official MCP Registry）
  app.use('/api/public/mcp', mcpCors)
  app.post('/api/public/mcp', async c => {
    return handlePublicMcpRequest({ pubmed: deps.pubmed, crossref: deps.crossref }, c.req.raw, clientIp(c))
  })
  app.get('/api/public/mcp', c => { c.header('Allow', 'POST'); return c.json({ error: 'Method Not Allowed', code: 'method_not_allowed' }, 405) })
  app.delete('/api/public/mcp', c => { c.header('Allow', 'POST'); return c.json({ error: 'Method Not Allowed', code: 'method_not_allowed' }, 405) })

  // 零鉴权 Deep Review 确定性 AST 审计试用入口（零服务端 LLM 消耗）
  app.use('/api/public/deep-review/mcp', mcpCors)
  app.post('/api/public/deep-review/mcp', async c => {
    return handlePublicDeepReviewMcpRequest({ pubmed: deps.pubmed, crossref: deps.crossref }, c.req.raw, clientIp(c))
  })
  app.get('/api/public/deep-review/mcp', c => { c.header('Allow', 'POST'); return c.json({ error: 'Method Not Allowed', code: 'method_not_allowed' }, 405) })
  app.delete('/api/public/deep-review/mcp', c => { c.header('Allow', 'POST'); return c.json({ error: 'Method Not Allowed', code: 'method_not_allowed' }, 405) })

  for (const base of ['/api/mcp', '/api/aegis/mcp']) {
    app.use(base, mcpCors)
    app.use(`${base}/*`, mcpCors)
  }
  // 模块目录（公开）：客户端据此挑选要接的模块（须注册在 /api/mcp/:module 通配之前）
  app.get('/api/mcp/modules', c => {
    c.header('Cache-Control', 'public, max-age=300')
    return c.json({
      mcp: '/api/mcp',
      hub: '/api/mcp/hub',
      public_mcp: '/api/public/mcp',
      verticals: {
        writing: '/api/mcp/writing-studio',
        deep_review: '/api/mcp/deep-review',
        deep_review_public: '/api/public/deep-review/mcp',
      },
      auth: { type: 'bearer', token_prefix: 'hr_pat.', issue: '登录 Heurion → 设置 → MCP 访问令牌' },
      optional_headers: { 'X-Agent-Id': '智能体标识（审计与撤销按它区分）', 'X-Aegis-Session-Id': '会话：同一会话读到的数字写进稿件时算有出处', 'X-Aegis-Turn-Id': '回合：同一回合的写入可整回合撤销（不带时闲置 10 分钟算新回合）' },
      modules: MODULES.map(m => ({
        id: m.id, title: m.title, summary: m.summary, external: m.external, mcp: `/api/mcp/${m.id}`,
        skill: `/.well-known/aegis-skills/heurion-${m.id}/SKILL.md`, read_only_tools: [...READ_ONLY_TOOLS].filter(t => moduleOf(t) === m.id), lease_gated: m.leaseGated,
      })),
    })
  })
  for (const base of ['/api/mcp', '/api/aegis/mcp']) {
    app.post(base, async c => withAuthChallenge(c, await handleAegisMcpRequest(aegisMcpDeps, c.req.raw, undefined, { publicOrigin: requestOrigin(c) })))
    app.get(base, c => { c.header('Allow', 'POST'); return c.json({ error: 'Method Not Allowed', code: 'method_not_allowed' }, 405) })
    app.delete(base, c => { c.header('Allow', 'POST'); return c.json({ error: 'Method Not Allowed', code: 'method_not_allowed' }, 405) })
    // 渐进式发现网关（须注册在 /:module 通配之前）
    app.post(`${base}/hub`, async c => withAuthChallenge(c, await handleHubMcpRequest(aegisMcpDeps, c.req.raw, { catalog: mcpToolCatalog, embedder: deps.embedder ?? null, publicOrigin: requestOrigin(c) })))
    app.get(`${base}/hub`, c => { c.header('Allow', 'POST'); return c.json({ error: 'Method Not Allowed', code: 'method_not_allowed' }, 405) })
    app.delete(`${base}/hub`, c => { c.header('Allow', 'POST'); return c.json({ error: 'Method Not Allowed', code: 'method_not_allowed' }, 405) })
    // 垂直场景 MCP：Writing Studio 与 Deep Review（须注册在 /:module 通配之前）
    for (const vertical of ['writing-studio', 'deep-review'] as const) {
      app.post(`${base}/${vertical}`, async c => withAuthChallenge(c, await handleVerticalMcpRequest(aegisMcpDeps, c.req.raw, vertical, { publicOrigin: requestOrigin(c) })))
      app.get(`${base}/${vertical}`, c => { c.header('Allow', 'POST'); return c.json({ error: 'Method Not Allowed', code: 'method_not_allowed' }, 405) })
      app.delete(`${base}/${vertical}`, c => { c.header('Allow', 'POST'); return c.json({ error: 'Method Not Allowed', code: 'method_not_allowed' }, 405) })
    }
    // 按模块的地址：只挂这一个模块的工具（还要在授权的模块权限里）
    app.post(`${base}/:module`, async c => withAuthChallenge(c, await handleAegisMcpRequest(aegisMcpDeps, c.req.raw, c.req.param('module'), { publicOrigin: requestOrigin(c) })))
    app.get(`${base}/:module`, c => { c.header('Allow', 'POST'); return c.json({ error: 'Method Not Allowed', code: 'method_not_allowed' }, 405) })
    app.delete(`${base}/:module`, c => { c.header('Allow', 'POST'); return c.json({ error: 'Method Not Allowed', code: 'method_not_allowed' }, 405) })
  }

  // 外部智能体的大文件直传 / 取回（aegis/files.ts）：同一令牌；写入要有读写模块，落在工作区 aegis-files/ 下
  const aegisFileAuth = (c: Context, write: boolean) => {
    const auth = c.req.header('authorization') ?? ''
    if (!auth.startsWith('Bearer ')) return { error: c.json({ error: '缺少 Authorization: Bearer <个人访问令牌 hr_pat.*>', code: 'missing_bearer_token' }, 401) }
    const v = aegisAuth.verifyGrantToken(auth.slice(7).trim(), c.req.header('x-aegis-agent-id') ?? c.req.header('x-agent-id') ?? null)
    if (!v.ok) return { error: c.json({ error: v.error, code: v.code }, 401) }
    const perms = Object.values(aegisEffectiveModules(store, v.verified.user, v.verified.grant).effective)
    if (!perms.length || (write && !perms.includes('rw'))) return { error: c.json({ error: '当前授权不能' + (write ? '写入' : '读取') + '工作区文件', code: 'forbidden' }, 403) }
    return { userId: v.verified.user.id }
  }
  const aegisFilePath = (c: Context, base: string) => {
    try { return decodeURIComponent(c.req.path.slice(`${base}/`.length)) }
    catch { throw new WorkspaceFileError('bad_path', '无效路径编码', 400) }
  }
  const streamPutBytes = async (req: Request, maxBytes: number): Promise<Uint8Array | null> => {
    if (!req.body) return new Uint8Array(0)
    const reader = req.body.getReader()
    const chunks: Uint8Array[] = []
    let total = 0
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => {})
        return null
      }
      chunks.push(value)
    }
    const out = new Uint8Array(total)
    let offset = 0
    for (const ch of chunks) { out.set(ch, offset); offset += ch.byteLength }
    return out
  }
  for (const base of ['/api/mcp/files', '/api/aegis/files']) {
    app.put(`${base}/:path{.+}`, async c => {
      const a = aegisFileAuth(c, true)
      if ('error' in a) return a.error as Response
      const len = Number(c.req.header('content-length') ?? 0)
      if (len > HTTP_PUT_MAX) return c.json({ error: `文件超过 ${HTTP_PUT_MAX / 1024 / 1024}MB`, code: 'too_large' }, 413)
      try {
        const bytes = await streamPutBytes(c.req.raw, HTTP_PUT_MAX)
        if (bytes === null) return c.json({ error: `文件超过 ${HTTP_PUT_MAX / 1024 / 1024}MB`, code: 'too_large' }, 413)
        const t = writeWorkspaceFile(aegisMcpDeps.workspaceDir(a.userId), aegisFilePath(c, base), bytes)
        return c.json({ path: t.rel, bytes: bytes.byteLength }, 201)
      } catch (err) {
        if (err instanceof WorkspaceFileError) return c.json({ error: err.message, code: err.code }, err.status as 400)
        throw err
      }
    })
    app.get(`${base}/:path{.+}`, (c): Response => {
      const a = aegisFileAuth(c, false)
      if ('error' in a) return a.error as Response
      try {
        const t = readTarget(aegisMcpDeps.workspaceDir(a.userId), aegisFilePath(c, base))
        if (t.dir) return c.json({ path: t.rel, entries: listDir(t.abs) })
        return c.body(new Uint8Array(readFileSync(t.abs)), 200, { 'content-type': 'application/octet-stream', 'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(t.rel.split('/').pop() ?? 'file')}` })
      } catch (err) {
        if (err instanceof WorkspaceFileError) return c.json({ error: err.message, code: err.code }, err.status as 400)
        throw err
      }
    })
  }

  // 鉴权：账户令牌（开发模式下也接受开发令牌，见 auth/accounts.ts）。EventSource / <img> 用 ?token=。
  app.use('/api/*', async (c, next) => {
    // 外部来信 Webhook 无需用户 Session；公开微型工具接口无需登录；Aegis 独立鉴权接口已在上方处理
    if (
      c.req.path === '/api/mail/inbound' ||
      c.req.path === '/api/imaging/pacs/webhook' ||
      c.req.path === '/api/public/mcp' ||
      c.req.path === '/api/public/deep-review/mcp' ||
      c.req.path.startsWith('/api/public/tools/') ||
      c.req.path.startsWith('/api/public/survey/') ||
      // 专家审阅页：凭私密链接里的 token 访问（库里只存哈希），见 review/expert-review.ts
      c.req.path.startsWith('/api/public/expert-review/') ||
      c.req.path === '/api/aegis/auth/device' ||
      c.req.path === '/api/aegis/auth/token' ||
      c.req.path === '/api/aegis/mcp' ||
      c.req.path.startsWith('/api/aegis/mcp/') ||
      c.req.path.startsWith('/api/aegis/files/') ||
      c.req.path === '/api/mcp' ||
      c.req.path.startsWith('/api/mcp/')
    ) {
      return next()
    }

    // AI 以用户身份的进程内调用（MCP 管理类工具、确认后执行的操作）：鉴权与权限判定和界面完全一致
    const internal = internalVia(n => c.req.header(n))
    if (internal === 'forged') return c.json({ error: '请先登录', code: 'unauthorized' }, 401)
    let user: string | null
    if (internal) {
      const as = c.req.header(H_AS) ?? ''
      // 开发模式：与 REST 的开发令牌一致，也认开发子用户（<开发用户>:<名字>，e2e 与实验脚本用）
      user = store.getUser(as) || (deps.devMode && (as === deps.devUser || as.startsWith(`${deps.devUser}:`))) ? as : null
      if (user) viaByReq.set(c.req.raw, internal)
    } else user = accounts.userFor(requestToken(c))
    if (!user) return c.json({ error: '请先登录', code: 'unauthorized' }, 401)
    c.set('user', user)
    // 第二道防线：标了「需用户确认」的接口，AI 只能经确认卡执行（via=ai-confirmed），直接调用一律拒绝
    if (internal?.via === 'ai' && CONFIRM_ROUTES.some(r => r.method === c.req.method && r.re.test(c.req.path))) {
      return c.json({ error: '这是高风险操作，需要用户在确认卡上确认后才能执行', code: 'confirmation_required' }, 403)
    }
    // 审计：按「方法 + 路径」记敏感操作（导出、删除、管理员操作……），目标的标题在操作前取（彻底删除后就查不到了）
    const rule = AUDITED.find(r => r.method === c.req.method && r.re.test(c.req.path))
    const target = rule ? auditTarget(c.req.path, c.get('user') ?? null) : null
    await next()
    if (rule) audit(c, rule.action, { target, status: c.res.status })
    // AI 做的每一次写操作都进审计（读操作按上面的规则记）
    else if (internal && c.req.method !== 'GET') audit(c, 'ai.call', { detail: `${c.req.method} ${c.req.path}`, target: auditTarget(c.req.path, user), status: c.res.status })
  })

  // 影像存储（Orthanc）：没配置时（如不存放 DICOM 原件的托管生产机）界面不显示影像检查与相关设置，接口返回 503
  const orthanc = deps.orthanc !== undefined ? deps.orthanc : orthancFromEnv()

  app.get('/api/me', c => {
    let tenant = null
    try { tenant = tenants.view(c.get('user')) } catch { /* 没有机构的账户（不应出现） */ }
    // features.dicom：本实例是否接了影像存储（DICOM 上传、阅片、审核定稿、随访、所见草稿的界面据此显示）
    return c.json({ ...accounts.me(c.get('user')), dev_mode: deps.devMode, aegis: Boolean(deps.aegisEnabled), tenant, features: { dicom: Boolean(orthanc) } })
  })

  // 用户的全部外部访问令牌（个人访问令牌 hr_pat 与 AAP 令牌），附模块目录：org_allowed = 所在机构允许外部智能体用的模块（§3.5）
  const tokenListing = (userId: string) => {
    const me = store.getUser(userId)
    const grants = store.listAgentGrants(userId).map(({ token_hash: _h, ...rest }) => {
      const eff = me ? aegisEffectiveModules(store, me, rest as AgentGrantRow) : { effective: {}, blocked: [] }
      return { ...rest, kind: rest.token_prefix.startsWith('hr_pat.') ? 'pat' as const : rest.token_prefix.startsWith('hr_oat.') ? 'oauth' as const : 'aap' as const, modules: grantModules(rest), blocked_by_org: eff.blocked }
    })
    const tenant = me ? store.getTenant(me.tenant_id ?? me.personal_tenant_id ?? '') : undefined
    const allowed = orgAllowedModules(tenant ? tenantSettings(tenant) : {})
    return { grants, modules: MODULES.map(m => ({ id: m.id, title: m.title, summary: m.summary, external: m.external, org_allowed: allowed.has(m.id) })) }
  }
  app.get('/api/aegis/auth/grants', c => c.json(tokenListing(c.get('user'))))

  // 个人访问令牌（通用 MCP，与 AAP 无关）：设置页签发、列出、吊销；只能由用户本人在界面上做
  app.get('/api/me/mcp-tokens', c => c.json(tokenListing(c.get('user'))))
  app.post('/api/me/mcp-tokens', async c => {
    if (viaByReq.get(c.req.raw)) return c.json({ error: 'AI 不能自行签发访问令牌', code: 'human_only' }, 403)
    const body = await c.req.json().catch(() => ({})) as { name?: string; modules?: unknown; write_mode?: 'direct' | 'tracked'; ttl_days?: number | null }
    try {
      const issued = aegisAuth.issueGrant({
        kind: 'pat', userId: c.get('user'), name: body.name?.trim() || 'MCP 客户端', modules: body.modules ?? 'writing:rw,literature:rw',
        writeMode: body.write_mode ?? 'tracked', ttlDays: body.ttl_days === undefined ? 90 : body.ttl_days,
      })
      audit(c, 'mcp.token_issue', { target: issued.grant.id, detail: `${issued.grant.name} (modules=${formatModuleGrant(grantModules(issued.grant))})`, status: 201 })
      return c.json({ token: issued.token, id: issued.grant.id, name: issued.grant.name, modules: grantModules(issued.grant), expires_at: issued.grant.expires_at, mcp: '/api/mcp' }, 201)
    } catch (err) {
      return c.json({ error: (err as Error).message, code: 'bad_token_request' }, 400)
    }
  })
  // OAuth 确认页（应用里 /app?mcp_authorize=<id>）：看请求、批准或拒绝；只能由用户本人在界面上做
  app.get('/api/oauth/requests/:oarid', c => {
    try { return c.json({ ...mcpAs.requestView(c.req.param('oarid')), modules: tokenListing(c.get('user')).modules }) } catch (err) { return mcpAsFail(c, err) }
  })
  app.post('/api/oauth/requests/:oarid/decision', async c => {
    if (viaByReq.get(c.req.raw)) return c.json({ error: 'AI 不能替用户批准授权', code: 'human_only' }, 403)
    const body = await c.req.json().catch(() => ({})) as { approve?: boolean; modules?: unknown }
    try {
      const r = mcpAs.decide(c.req.param('oarid'), c.get('user'), body.approve === true, body.modules, requestOrigin(c))
      audit(c, body.approve === true ? 'mcp.oauth_approve' : 'mcp.oauth_deny', { target: c.req.param('oarid'), status: 200 })
      return c.json(r)
    } catch (err) {
      if (err instanceof OAuthError) return c.json({ ...err.body(), error: err.message, code: err.error }, err.status as 400)
      return c.json({ error: (err as Error).message, code: 'bad_request' }, 400)
    }
  })
  app.delete('/api/me/mcp-tokens/:tkid', c => {
    if (viaByReq.get(c.req.raw)) return c.json({ error: 'AI 不能吊销访问令牌', code: 'human_only' }, 403)
    if (!store.revokeAgentGrant(c.req.param('tkid'), c.get('user'))) return c.json({ error: '没有这个令牌或已吊销', code: 'not_found' }, 404)
    audit(c, 'mcp.token_revoke', { target: c.req.param('tkid'), status: 200 })
    return c.json({ ok: true })
  })

  // 每个账号 15 分钟内最多试 10 次设备码，防止穷举把别人的终端绑进自己账号
  const deviceApproveLimit = new RateLimiter(10, 15 * 60_000)
  app.post('/api/aegis/auth/device/approve', async c => {
    if (viaByReq.get(c.req.raw)) {
      return c.json({ error: 'AI 不能自行确认设备绑定，只能由用户本人决定', code: 'human_only' }, 403)
    }
    if (deviceApproveLimit.hit(c.get('user'))) {
      return c.json({ error: '尝试次数过多，请 15 分钟后再试', code: 'rate_limited' }, 429)
    }
    const body = await c.req.json().catch(() => ({})) as {
      user_code?: string
      tool_scope?: 'all' | 'canvas' | 'clinical' | 'research' | 'readonly'
      modules?: unknown
      write_mode?: 'direct' | 'tracked'
      ttl_days?: number | null
    }
    if (!body.user_code?.trim()) {
      return c.json({ error: '请输入终端显示的设备授权码（如 HEUR-XXXX-XXXX）', code: 'missing_user_code' }, 400)
    }
    try {
      const approved = aegisAuth.approveDeviceCode({
        userCode: body.user_code,
        userId: c.get('user'),
        toolScope: body.tool_scope,
        modules: body.modules,
        writeMode: body.write_mode,
        ttlDays: body.ttl_days,
      })
      audit(c, 'aegis.device_approve', {
        actor: c.get('user'),
        target: approved.grant.id,
        detail: `Aegis Device Code ${approved.user_code} -> Grant ${approved.grant.name} (modules=${formatModuleGrant(grantModules(approved.grant))})`,
        status: 200,
      })
      return c.json({
        ok: true,
        user_code: approved.user_code,
        grant_id: approved.grant.id,
        grant: {
          id: approved.grant.id,
          name: approved.grant.name,
          token_prefix: approved.grant.token_prefix,
          tool_scope: approved.grant.tool_scope,
          modules: grantModules(approved.grant),
          write_mode: approved.grant.write_mode,
          aegis_node_pubkey: approved.grant.aegis_node_pubkey,
          expires_at: approved.grant.expires_at,
        },
      })
    } catch (err) {
      return c.json({ error: (err as Error).message, code: 'bad_device_approve' }, 400)
    }
  })

  app.get('/api/aegis/leases/escalations', c => {
    const statusParam = c.req.query('status')?.trim()
    const status = statusParam === 'pending' || statusParam === 'approved' || statusParam === 'rejected' || statusParam === 'expired'
      ? statusParam
      : undefined
    const escalations = store.listAgentEscalations(c.get('user'), status)
    const active_leases = store.listActiveUserAgentLeases(c.get('user'))
    return c.json({ escalations, active_leases })
  })

  app.post('/api/aegis/leases/approve', async c => {
    if (viaByReq.get(c.req.raw)) {
      return c.json({ error: 'AI 不能自行批准租约，只能由用户本人决定', code: 'human_only' }, 403)
    }
    const body = await c.req.json().catch(() => ({})) as { escalation_id?: string; ttl_secs?: number }
    if (!body.escalation_id) {
      return c.json({ error: '缺少 escalation_id', code: 'missing_escalation_id' }, 400)
    }
    const esc = store.getAgentEscalation(body.escalation_id)
    if (!esc || esc.user_id !== c.get('user')) {
      return c.json({ error: '未找到该提权申请', code: 'not_found' }, 404)
    }
    const approved = store.approveAgentEscalation(esc.id, c.get('user'), body.ttl_secs ?? 900)
    if (!approved) {
      return c.json({ error: '该提权申请已处理或已过期', code: 'already_decided' }, 409)
    }
    audit(c, 'aegis.lease_approve', {
      actor: c.get('user'),
      target: approved.lease.id,
      detail: `${esc.scope} (${esc.summary})`,
      status: 200,
    })
    return c.json({ ok: true, escalation: approved.escalation, lease: approved.lease })
  })

  app.post('/api/aegis/leases/reject', async c => {
    if (viaByReq.get(c.req.raw)) {
      return c.json({ error: 'AI 不能拒绝或决定自己的租约申请，只能由用户本人决定', code: 'human_only' }, 403)
    }
    const body = await c.req.json().catch(() => ({})) as { escalation_id?: string }
    if (!body.escalation_id) {
      return c.json({ error: '缺少 escalation_id', code: 'missing_escalation_id' }, 400)
    }
    const esc = store.getAgentEscalation(body.escalation_id)
    if (!esc || esc.user_id !== c.get('user')) {
      return c.json({ error: '未找到该提权申请', code: 'not_found' }, 404)
    }
    const rejected = store.rejectAgentEscalation(esc.id, c.get('user'))
    if (!rejected) {
      return c.json({ error: '该提权申请已处理或已过期', code: 'already_decided' }, 409)
    }
    audit(c, 'aegis.lease_reject', {
      actor: c.get('user'),
      target: rejected.id,
      detail: `${esc.scope} (${esc.summary})`,
      status: 200,
    })
    return c.json({ ok: true, escalation: rejected })
  })

  // —— 机构（租户）：机构管理员管成员、邀请、设置、本机构审计 ——
  app.get('/api/tenant', c => {
    try { return c.json(tenants.view(c.get('user'))) } catch (err) { return tenantFailure(c, err) }
  })
  app.patch('/api/tenant', async c => {
    try {
      const body = await c.req.json() as { settings?: Record<string, unknown> }
      if (
        viaByReq.get(c.req.raw) &&
        body?.settings &&
        typeof body.settings === 'object' &&
        (body.settings.aegis_modules !== undefined || body.settings.external_model_for_patients !== undefined)
      ) {
        return c.json({ error: '机构患者外发与外部智能体开关只能由管理员本人在界面修改', code: 'human_only' }, 403)
      }
      return c.json(tenants.update(c.get('user'), body))
    } catch (err) { return tenantFailure(c, err) }
  })
  app.get('/api/tenant/members', c => {
    try { return c.json(tenants.members(c.get('user'))) } catch (err) { return tenantFailure(c, err) }
  })
  app.patch('/api/tenant/members/:uid', async c => {
    try { return c.json(tenants.setMember(c.get('user'), c.req.param('uid'), await c.req.json())) } catch (err) { return tenantFailure(c, err) }
  })
  app.get('/api/tenant/invites', c => {
    try { return c.json(tenants.invites(c.get('user'))) } catch (err) { return tenantFailure(c, err) }
  })
  app.post('/api/tenant/invites', async c => {
    try {
      const body = await c.req.json<{ username?: unknown; role?: unknown; email?: unknown; days?: unknown }>()
      // 带 username = 按用户名邀请已有账户（对方登录后接受）；否则是邀请链接
      return c.json(body.username !== undefined ? tenants.inviteUser(c.get('user'), body) : tenants.invite(c.get('user'), body), 201)
    } catch (err) { return tenantFailure(c, err) }
  })
  app.delete('/api/tenant/members/:uid', c => {
    try { tenants.removeMember(c.get('user'), c.req.param('uid')); return c.json({ ok: true }) } catch (err) { return tenantFailure(c, err) }
  })
  /** 本人退出医院：工作空间回到个人空间（知家不受影响）。 */
  app.post('/api/tenant/leave', c => {
    try { return c.json(tenants.leave(c.get('user'))) } catch (err) { return tenantFailure(c, err) }
  })
  // —— 发给我的邀请（已有账户加入医院；本人接受 / 拒绝）——
  app.get('/api/me/invites', c => c.json(tenants.myInvites(c.get('user'))))
  app.get('/api/me/invites/:code', c => {
    try { return c.json(tenants.inviteFor(c.get('user'), c.req.param('code'))) } catch (err) { return tenantFailure(c, err) }
  })
  app.post('/api/me/invites/:code/accept', c => {
    try { return c.json(tenants.accept(c.get('user'), c.req.param('code'))) } catch (err) { return tenantFailure(c, err) }
  })
  app.post('/api/me/invites/:code/decline', c => {
    try { tenants.decline(c.get('user'), c.req.param('code')); return c.json({ ok: true }) } catch (err) { return tenantFailure(c, err) }
  })
  app.delete('/api/tenant/invites/:code', c => {
    try { tenants.revokeInvite(c.get('user'), c.req.param('code')); return c.json({ ok: true }) } catch (err) { return tenantFailure(c, err) }
  })
  // 科室（知家分享的落点；管理员增删改、分配成员，成员可看）
  app.get('/api/tenant/departments', c => {
    try { return c.json(tenants.departments(c.get('user'))) } catch (err) { return tenantFailure(c, err) }
  })
  app.post('/api/tenant/departments', async c => {
    try { return c.json(tenants.createDepartment(c.get('user'), (await c.req.json<{ name?: unknown }>()).name), 201) } catch (err) { return tenantFailure(c, err) }
  })
  app.patch('/api/tenant/departments/:dpid', async c => {
    try { return c.json(tenants.renameDepartment(c.get('user'), c.req.param('dpid'), (await c.req.json<{ name?: unknown }>()).name)) } catch (err) { return tenantFailure(c, err) }
  })
  app.delete('/api/tenant/departments/:dpid', c => {
    try { tenants.deleteDepartment(c.get('user'), c.req.param('dpid')); return c.json({ ok: true }) } catch (err) { return tenantFailure(c, err) }
  })
  app.put('/api/tenant/departments/:dpid/members', async c => {
    try { return c.json(tenants.setDepartmentMembers(c.get('user'), c.req.param('dpid'), (await c.req.json<{ user_ids?: unknown }>()).user_ids)) } catch (err) { return tenantFailure(c, err) }
  })
  // 机构幻灯片模板（管理员增删改、上传院徽；成员可看列表）
  app.get('/api/tenant/templates', c => {
    try { return c.json({ templates: orgTemplates.list(c.get('user')), bases: ORG_BASES.map(k => ({ key: k, label: DECK_THEMES[k]!.label })), presets: [PRESET_AHSLYY] }) } catch (err) { return tenantFailure(c, err) }
  })
  app.post('/api/tenant/templates', async c => {
    try { return c.json(orgTemplates.create(c.get('user'), await c.req.json()), 201) } catch (err) { return tenantFailure(c, err) }
  })
  app.patch('/api/tenant/templates/:otid', async c => {
    try { return c.json(orgTemplates.update(c.get('user'), c.req.param('otid'), await c.req.json())) } catch (err) { return tenantFailure(c, err) }
  })
  app.delete('/api/tenant/templates/:otid', c => {
    try { orgTemplates.remove(c.get('user'), c.req.param('otid')); return c.json({ ok: true }) } catch (err) { return tenantFailure(c, err) }
  })
  app.put('/api/tenant/templates/:otid/logo', async c => {
    try {
      const bytes = new Uint8Array(await c.req.arrayBuffer())
      return c.json(orgTemplates.setLogo(c.get('user'), c.req.param('otid'), bytes, c.req.header('content-type') ?? ''))
    } catch (err) { return tenantFailure(c, err) }
  })
  app.delete('/api/tenant/templates/:otid/logo', c => {
    try { return c.json(orgTemplates.clearLogo(c.get('user'), c.req.param('otid'))) } catch (err) { return tenantFailure(c, err) }
  })
  app.get('/api/tenant/audit', c => {
    try {
      const t = tenants.of(c.get('user'))
      if (tenants.roleOf(c.get('user')) !== 'admin') return c.json({ error: '只有机构管理员能看审计' }, 403)
      const actorName = c.req.query('actor')?.trim()
      const actor = actorName ? store.getUserByName(actorName)?.id ?? actorName : undefined
      const rows = store.listAudit({ tenant: t.id, actor, action: c.req.query('action') || undefined, before: Number(c.req.query('before')) || undefined, limit: Number(c.req.query('limit')) || 100 })
      return c.json(rows.map(r => ({ ...r, actor_name: r.actor ? store.getUser(r.actor)?.username ?? r.actor : null })))
    } catch (err) { return tenantFailure(c, err) }
  })

  /** 同机构的同事（诊疗组选人用；只给名字）。 */
  app.get('/api/tenant/colleagues', c => {
    try {
      const t = tenants.of(c.get('user'))
      return c.json(store.tenantMembers(t.id).filter(u => u.status === 'active').map(u => ({ id: u.id, display_name: u.display_name, username: u.username })))
    } catch (err) { return tenantFailure(c, err) }
  })

  // —— 患者（第二期）：机构分库、诊疗组、紧急访问；AI 只能提议 ——
  const patientFailure = (c: Context, err: unknown) => {
    if (err instanceof PatientError) return c.json({ error: err.message, code: err.code }, err.status)
    if (err instanceof TenantError) return c.json({ error: err.message, code: err.code }, err.status)
    throw err
  }
  // 患者操作的来源：AI 直接调用按 AI 算（受「AI 写入需确认」等规则约束）；AI 发起、用户确认后执行的按用户本人算
  // 空间：/api/phr/* 一律是知家（个人空间）；知家调用通用患者接口时带 X-Heurion-Space: personal；其余是工作台（工作空间）
  const me = (c: Context<{ Variables: { user: string } }>) => ({
    userId: c.get('user'), via: viaByReq.get(c.req.raw)?.via === 'ai' ? 'ai' as const : 'user' as const,
    space: c.req.path.startsWith('/api/phr/') || c.req.header('x-heurion-space') === 'personal' ? 'personal' as const : 'work' as const,
  })
  const pt = (c: Context<{ Variables: { user: string } }>) => {
    if (!deps.patients) throw new PatientError('patient_module_off', '患者模块未启用', 403)
    return deps.patients
  }
  app.get('/api/patients', c => { try { return c.json(pt(c).list(me(c))) } catch (err) { return patientFailure(c, err) } })
  app.post('/api/patients', async c => { try { return c.json(pt(c).create(me(c), await c.req.json()), 201) } catch (err) { return patientFailure(c, err) } })
  app.get('/api/patients-directory', c => { try { return c.json(pt(c).directory(me(c))) } catch (err) { return patientFailure(c, err) } })
  app.get('/api/patients/:ptid', c => { try { return c.json(pt(c).read(me(c), c.req.param('ptid'))) } catch (err) { return patientFailure(c, err) } })
  app.patch('/api/patients/:ptid', async c => { try { return c.json(pt(c).update(me(c), c.req.param('ptid'), await c.req.json())) } catch (err) { return patientFailure(c, err) } })
  app.delete('/api/patients/:ptid', c => { try { pt(c).remove(me(c), c.req.param('ptid')); return c.json({ ok: true }) } catch (err) { return patientFailure(c, err) } })
  app.post('/api/patients/:ptid/team', async c => {
    try { pt(c).addMember(me(c), c.req.param('ptid'), String((await c.req.json<{ user_id?: string }>()).user_id ?? '')); return c.json({ ok: true }) } catch (err) { return patientFailure(c, err) }
  })
  app.delete('/api/patients/:ptid/team/:uid', c => { try { pt(c).removeMember(me(c), c.req.param('ptid'), c.req.param('uid')); return c.json({ ok: true }) } catch (err) { return patientFailure(c, err) } })
  app.post('/api/patients/:ptid/break-glass', async c => {
    try { return c.json(pt(c).breakGlass(me(c), c.req.param('ptid'), (await c.req.json<{ reason?: string }>()).reason)) } catch (err) { return patientFailure(c, err) }
  })
  app.get('/api/patients/:ptid/access-log', c => { try { return c.json(pt(c).accessLog(me(c), c.req.param('ptid'))) } catch (err) { return patientFailure(c, err) } })
  app.get('/api/patients/:ptid/labs', c => {
    try {
      const tests = c.req.query('tests')?.split(',').map(x => x.trim()).filter(Boolean)
      return c.json(pt(c).labs(me(c), c.req.param('ptid'), { tests, from: c.req.query('from'), to: c.req.query('to'), includePending: c.req.query('pending') === '1' }))
    } catch (err) { return patientFailure(c, err) }
  })
  /** 手动录入一项化验（知家：家人自己填的数值直接为已确认；只对个人空间开放，医院端一律来自上传报告；AI 不能用）。 */
  app.post('/api/patients/:ptid/labs', async c => {
    try {
      pt(c).requirePersonal(me(c))
      return c.json(pt(c).addLab(me(c), c.req.param('ptid'), await c.req.json()), 201)
    } catch (err) { return patientFailure(c, err) }
  })
  app.post('/api/patients/:ptid/labs/:lid/:action{confirm|reject}', c => {
    try { pt(c).setLabStatus(me(c), c.req.param('ptid'), c.req.param('lid'), c.req.param('action') === 'confirm' ? 'confirmed' : 'rejected'); return c.json({ ok: true }) } catch (err) { return patientFailure(c, err) }
  })
  app.post('/api/patients/:ptid/files', async c => {
    try {
      const form = await c.req.parseBody()
      const file = form.file instanceof File ? form.file : null
      if (!file) return c.json({ error: '请选择文件' }, 400)
      return c.json(pt(c).addFile(me(c), c.req.param('ptid'), {
        name: file.name, mime: file.type || 'application/octet-stream', bytes: new Uint8Array(await file.arrayBuffer()),
        kind: typeof form.kind === 'string' ? form.kind as never : undefined, report_date: typeof form.report_date === 'string' ? form.report_date : null, title: typeof form.title === 'string' ? form.title : undefined,
      }), 201)
    } catch (err) { return patientFailure(c, err) }
  })
  app.get('/api/patients/:ptid/files/:pfid', c => {
    try {
      const f = pt(c).file(me(c), c.req.param('ptid'), c.req.param('pfid'))
      return c.body(new Uint8Array(f.bytes), 200, userFileHeaders(f.name, f.bytes))
    } catch (err) { return patientFailure(c, err) }
  })
  /** 关联文档（「写病例报告」新建的文档关联到患者，患者页列出历次报告）。 */
  app.post('/api/patients/:ptid/docs', async c => {
    try {
      const body = await c.req.json<{ doc_id?: string; kind?: string }>()
      pt(c).linkDoc(me(c), c.req.param('ptid'), String(body.doc_id ?? ''), body.kind)
      return c.json({ ok: true }, 201)
    } catch (err) { return patientFailure(c, err) }
  })
  app.delete('/api/patients/:ptid/docs/:id', c => { try { pt(c).unlinkDoc(me(c), c.req.param('ptid'), c.req.param('id')); return c.json({ ok: true }) } catch (err) { return patientFailure(c, err) } })

  // —— MONAI 医学影像微服务与患者影像量化分析 ——
  registerImagingRoutes(app, { store, docs, access, audit, me, pt, patientFailure, acceptIdentified: Boolean(deps.imagingAcceptIdentified) })
  // —— 影像效率埋点与统计（T2.10）：埋点只写本机构患者库，不外发 ——
  const imagingMetrics = (c: Context<{ Variables: { user: string } }>) => new ImagingMetricsService(pt(c), store, docs)
  registerImagingMetricsRoutes(app, { audit, me, metrics: imagingMetrics, patientFailure })
  // —— 影像检查：手工上传 DICOM、检查列表、DICOMweb 鉴权代理（docs/design/IMAGING_STUDIES.md）——
  viewerSurface = registerDicomRoutes(app, {
    audit, me, pt, patientFailure, orthanc, metrics: imagingMetrics, acceptIdentified: Boolean(deps.imagingAcceptIdentified),
    viewerTokens: { issue: (u, aud, ttl, docs) => accounts.viewerToken(u, aud, ttl, docs), verify: (t, aud) => accounts.verifyViewerToken(t, aud) },
    pipeline: deps.imagingPipeline !== undefined ? deps.imagingPipeline : deps.patients && orthanc ? sharedPipeline(deps.patients, orthanc) : null,
    interactive: deps.imagingInteractive !== undefined ? deps.imagingInteractive : deps.patients && orthanc ? sharedInteractive(deps.patients, orthanc) : null,
    followup: deps.imagingFollowup !== undefined ? deps.imagingFollowup : deps.patients ? sharedFollowup(deps.patients, orthanc) : null,
  })
  // —— 影像审核视图与定稿（T2.7）——
  registerImagingReviewRoutes(app, {
    audit, me, pt, patientFailure, store, metrics: imagingMetrics,
    isRunActive: id => (deps.imagingPipeline !== undefined ? deps.imagingPipeline : deps.patients && orthanc ? sharedPipeline(deps.patients, orthanc) : null)?.isActive(id) ?? false,
  })

  // —— 所见草稿与科室所见模板（T2.6）——
  let draftService: FindingsDraftService | null = null
  const drafts = (c: Context<{ Variables: { user: string } }>) => {
    draftService ??= new FindingsDraftService(store, docs, ops, pt(c), { followup: deps.imagingFollowup || null })
    return draftService
  }
  registerImagingDraftRoutes(app, { audit, me, drafts, patientFailure })
  // —— 阶段 3 扩展：标注库与模型发布门控（T3.6）、MRMC 读片研究（T3.7）、CT 多病种扩展（T3.2–T3.4）、PACS 自动转发（T3.8）——
  registerImagingStage3Routes(app, { store, audit, me, pt, patientFailure, pacsConfig: deps.pacsConfig })

  // —— 知家分享给医生（docs/design/SHARING.md）——
  const shares = deps.shares ?? (deps.patients ? new ShareService(store, tenants, deps.patients, docs) : null)
  const sh = () => {
    if (!shares) throw new PatientError('patient_module_off', '患者模块未启用', 403)
    return shares
  }
  const claims = deps.claims_patient ?? (deps.patients ? new PatientClaimService(store, tenants, deps.patients) : null)
  const clm = () => {
    if (!claims) throw new PatientError('patient_module_off', '患者模块未启用', 403)
    return claims
  }
  /** 家人一侧：可分享的医院 → 科室 → 医生；某成员的分享（有效 / 撤销 / 过期 / 纳入）；新建；撤销。 */
  app.get('/api/phr/directory', c => { try { return c.json(sh().directory()) } catch (err) { return patientFailure(c, err) } })
  app.get('/api/phr/:ptid/shares', c => { try { return c.json(sh().listForPatient(me(c), c.req.param('ptid'))) } catch (err) { return patientFailure(c, err) } })
  app.post('/api/phr/:ptid/shares', async c => { try { return c.json(sh().create(me(c), c.req.param('ptid'), await c.req.json()), 201) } catch (err) { return patientFailure(c, err) } })
  app.delete('/api/phr/shares/:shid', c => { try { sh().revoke(me(c), c.req.param('shid')); return c.json({ ok: true }) } catch (err) { return patientFailure(c, err) } })
  /** 医生一侧：收到的分享（只读实时视图）、化验、报告原件、简报 / 健康档案、原件图片、纳入本院。 */
  app.get('/api/shares', c => { try { return c.json(sh().inbox(me(c))) } catch (err) { return patientFailure(c, err) } })
  app.get('/api/shares/:shid', c => { try { return c.json(sh().read(me(c), c.req.param('shid'))) } catch (err) { return patientFailure(c, err) } })
  app.get('/api/shares/:shid/labs', c => {
    try { return c.json(sh().labs(me(c), c.req.param('shid'), c.req.query('tests')?.split(',').filter(Boolean))) } catch (err) { return patientFailure(c, err) }
  })
  app.get('/api/shares/:shid/files/:pfid', c => {
    try {
      const f = sh().file(me(c), c.req.param('shid'), c.req.param('pfid'))
      return c.body(new Uint8Array(f.bytes), 200, userFileHeaders(f.name, f.bytes))
    } catch (err) { return patientFailure(c, err) }
  })
  app.get('/api/shares/:shid/assets/:aid', c => {
    try {
      const { asset, bytes } = sh().asset(me(c), c.req.param('shid'), c.req.param('aid'))
      return c.body(Buffer.from(bytes), 200, { 'Content-Type': asset.mime, 'Cache-Control': 'private, no-cache' })
    } catch (err) { return patientFailure(c, err) }
  })
  app.get('/api/shares/:shid/docs/:id', c => {
    try {
      const shid = c.req.param('shid')
      const d = sh().doc(me(c), shid, c.req.param('id'))
      const token = requestToken(c) ?? ''
      const shareAssetUrl = (aid: string) => `/api/shares/${encodeURIComponent(shid)}/assets/${encodeURIComponent(aid)}?token=${encodeURIComponent(token)}`
      // 家人分享的文档：测量原子只显示绑定时的快照（医生不一定能看这位患者的影像）
      const drow = store.getDoc(d.doc_id)
      return c.json({ doc_id: d.doc_id, kind: d.kind, title: d.title, updated_at: d.updated_at, html: renderHtml(d.node, store.listCitations(d.doc_id), shareAssetUrl, drow ? new MeasurementService(store, null).views(drow, null) : undefined) })
    } catch (err) { return patientFailure(c, err) }
  })
  app.post('/api/shares/:shid/import', c => { try { return c.json(sh().import(me(c), c.req.param('shid')), 201) } catch (err) { return patientFailure(c, err) } })

  // —— 机构患者认领码与家庭成员绑定 (PATIENT.md §4, §8) ——
  /** 医生在机构患者页生成一次性认领码（24h 有效）。 */
  app.post('/api/patients/:ptid/claim_code', c => {
    try { return c.json(clm().createClaimCode(me(c), c.req.param('ptid')), 201) } catch (err) { return patientFailure(c, err) }
  })
  /** 医生查看患者的认领历史和绑定关系。 */
  app.get('/api/patients/:ptid/claims', c => {
    try { return c.json(clm().listPatientClaims(me(c), c.req.param('ptid'))) } catch (err) { return patientFailure(c, err) }
  })
  /** 医生确认认领绑定（防错绑，AI 不能代为确认）。 */
  app.post('/api/claims/:cid/confirm', async c => {
    try {
      const body = await c.req.json<{ birth_year?: number }>().catch(() => ({}))
      return c.json(clm().confirmClaim(me(c), c.req.param('cid'), body))
    } catch (err) { return patientFailure(c, err) }
  })
  /** 撤销认领码或解除绑定。 */
  app.delete('/api/claims/:cid', c => {
    try { return c.json(clm().revokeClaim(me(c), c.req.param('cid'))) } catch (err) { return patientFailure(c, err) }
  })
  /** 家人/患者在知家端输入认领码绑定家庭成员档案。 */
  app.post('/api/phr/:ptid/claim', async c => {
    try {
      const body = await c.req.json<{ code?: string }>()
      if (!body.code) throw new PatientError('missing_code', '请输入认领码', 400)
      return c.json(clm().requestClaim(me(c), body.code, c.req.param('ptid')))
    } catch (err) { return patientFailure(c, err) }
  })
  /** 家人查看家庭成员绑定的机构记录。 */
  app.get('/api/phr/:ptid/links', c => {
    try { return c.json(clm().listMemberLinks(me(c), c.req.param('ptid'))) } catch (err) { return patientFailure(c, err) }
  })

  // —— 生产合规：PHI 敏感数据扫描与脱敏 ——
  app.post('/api/ops/phi-scan', async c => {
    const body = await c.req.json<{ text?: string }>()
    const text = body.text ?? ''
    const findings = scanPhi(text)
    return c.json({ findings, clean: findings.length === 0, redacted: redactPhi(text) })
  })

  // —— 知家（docs/design/PATIENT.md）：成员的健康档案与就诊简报 ——

  /** 成员的健康档案 doc（没有就补建；知家对话与就诊简报的落点）。 */
  app.post('/api/phr/:ptid/archive', async c => {
    try {
      const user = c.get('user')
      const svc = pt(c)
      svc.assertEditable(me(c), c.req.param('ptid'))
      const detail = svc.read(me(c), c.req.param('ptid'))
      const found = detail.documents.find(d => d.kind === 'archive')
      if (found) return c.json({ doc_id: found.doc_id, existed: true })
      // 标题只用代号（AI 会读到文档标题；称呼不发给外部模型），知家界面按成员称呼显示
      const row = docs.create({ owner: user, title: `${detail.code} 健康档案` })
      try { svc.linkDoc(me(c), c.req.param('ptid'), row.id, 'archive') } catch (err) { store.trashDoc(row.id, true); throw err }
      return c.json({ doc_id: row.id, existed: false }, 201)
    } catch (err) { return patientFailure(c, err) }
  })

  /** 就诊简报：建简报文档 + 起一个 AI 回合填写（指令由服务端组装；红线守卫在操作层强制）。30 分钟内同一成员只生成一份。 */
  app.post('/api/phr/:ptid/brief', async c => {
    try {
      const user = c.get('user')
      const svc = pt(c)
      svc.assertEditable(me(c), c.req.param('ptid'))
      const detail = svc.read(me(c), c.req.param('ptid'))
      if (detail.documents.some(d => d.kind === 'brief' && Date.now() - Date.parse(d.linked_at) < 30 * 60_000)) {
        throw new PatientError('brief_recent', '这个成员刚生成过简报（30 分钟内）；先打开那份看看，需要更新再重新生成', 409)
      }
      const archive = detail.documents.find(d => d.kind === 'archive')
      const row = docs.create({ owner: user, title: `${detail.code} 就诊简报 · ${new Date().toISOString().slice(0, 10)}` })
      try { svc.linkDoc(me(c), c.req.param('ptid'), row.id, 'brief') } catch (err) { store.trashDoc(row.id, true); throw err }
      void turns.submit(user, row.id, phrBriefPrompt({
        patientId: detail.id, code: detail.code, sex: detail.sex, birth_year: detail.birth_year, tags: detail.tags,
        archiveDocId: archive?.doc_id ?? null,
      }))
      return c.json({ doc_id: row.id }, 202)
    } catch (err) { return patientFailure(c, err) }
  })
  app.patch('/api/patients/:ptid/labs/:lid', async c => {
    try { return c.json(pt(c).editLab(me(c), c.req.param('ptid'), c.req.param('lid'), await c.req.json())) } catch (err) { return patientFailure(c, err) }
  })
  /** 报告文字（审核前预览，如 AI 生成的报告草稿全文；与 AI 的 report_read 相同，敏感信息已打码）。 */
  app.get('/api/patients/:ptid/records/:rcid/text', c => {
    try { return c.json(pt(c).recordText(me(c), c.req.param('ptid'), c.req.param('rcid'))) } catch (err) { return patientFailure(c, err) }
  })
  /** 审核时对照原件补一项化验（挂在这份报告上）。 */
  app.post('/api/patients/:ptid/records/:rcid/labs', async c => {
    try { return c.json(pt(c).addRecordLab(me(c), c.req.param('ptid'), c.req.param('rcid'), await c.req.json()), 201) } catch (err) { return patientFailure(c, err) }
  })
  /** 确认 / 驳回一份报告（确认时一并确认它的待确认化验；报告没有日期时要带 report_date）。 */
  app.post('/api/patients/:ptid/records/:rcid/:action{confirm|reject}', async c => {
    try {
      const body = await c.req.json<{ report_date?: string }>().catch(() => ({} as { report_date?: string }))
      pt(c).resolveRecord(me(c), c.req.param('ptid'), c.req.param('rcid'), { accept: c.req.param('action') === 'confirm', report_date: body.report_date })
      return c.json({ ok: true })
    } catch (err) { return patientFailure(c, err) }
  })
  app.post('/api/patients/:ptid/proposals/:prid/:action{accept|reject}', c => {
    try { pt(c).resolveProposal(me(c), c.req.param('ptid'), c.req.param('prid'), c.req.param('action') === 'accept'); return c.json({ ok: true }) } catch (err) { return patientFailure(c, err) }
  })

  // —— 平台运营：机构列表、新建机构（邀请首位管理员）、停用 / 恢复 ——
  app.get('/api/platform/tenants', c => {
    try { return c.json(tenants.listAll(c.get('user'))) } catch (err) { return tenantFailure(c, err) }
  })
  app.post('/api/platform/tenants', async c => {
    try { return c.json(tenants.createOrg(c.get('user'), await c.req.json()), 201) } catch (err) { return tenantFailure(c, err) }
  })
  app.patch('/api/platform/tenants/:tid', async c => {
    try { tenants.setStatus(c.get('user'), c.req.param('tid'), (await c.req.json<{ status?: string }>()).status); return c.json({ ok: true }) } catch (err) { return tenantFailure(c, err) }
  })
  /**
   * AI 写作保护的个人偏好（docs/design/PROVENANCE.md）：safe_edits = AI 能否直接对你写的文字做安全小改
   * （关掉则一律转为待采纳修订）；shade = 编辑器里给 AI 未确认的文字加底纹。都默认开。
   * 只能由用户本人改：AI 不能放宽约束自己的规则。
   */
  app.get('/api/me/provenance', c => {
    const u = c.get('user')
    return c.json({ safe_edits: store.getUserSetting(u, 'provenance.safe_edits') !== 'off', shade: store.getUserSetting(u, 'provenance.shade') !== 'off' })
  })
  app.put('/api/me/provenance', async c => {
    const u = c.get('user')
    const body = await c.req.json<{ safe_edits?: unknown; shade?: unknown }>().catch(() => ({} as { safe_edits?: unknown; shade?: unknown }))
    if (typeof body.safe_edits === 'boolean') store.setUserSetting(u, 'provenance.safe_edits', body.safe_edits ? null : 'off')
    if (typeof body.shade === 'boolean') store.setUserSetting(u, 'provenance.shade', body.shade ? null : 'off')
    return c.json({ safe_edits: store.getUserSetting(u, 'provenance.safe_edits') !== 'off', shade: store.getUserSetting(u, 'provenance.shade') !== 'off' })
  })

  app.patch('/api/me', async c => {
    try {
      return c.json(accounts.updateProfile(c.get('user'), await c.req.json()))
    } catch (err) { return authFailure(c, err) }
  })
  // 绑定邮箱（找回密码用）：发码 → 核对
  app.post('/api/me/email-code', async c => {
    try {
      return c.json(await accounts.sendBindCode(c.get('user'), (await c.req.json<{ email?: string }>()).email, clientIp(c)))
    } catch (err) { return authFailure(c, err) }
  })
  app.post('/api/me/email', async c => {
    try {
      return c.json(accounts.bindEmail(c.get('user'), await c.req.json()))
    } catch (err) { return authFailure(c, err) }
  })
  app.post('/api/auth/logout-everywhere', c => {
    accounts.logoutEverywhere(c.get('user'))
    return c.json({ ok: true })
  })
  // 开发模式：管理员把开发期（开发令牌）的文档与资产转到自己的账户
  app.post('/api/me/claim-dev-data', c => {
    if (!deps.devMode || !accounts.isAdmin(c.get('user'))) return c.json({ error: '只有开发模式下的管理员可以认领' }, 403)
    return c.json(store.transferOwnership(deps.devUser, c.get('user')))
  })

  // —— 管理员 ——
  app.use('/api/admin/*', async (c, next) => {
    if (!accounts.isAdmin(c.get('user'))) return c.json({ error: '需要管理员权限' }, 403)
    await next()
  })
  app.get('/api/admin/users', c => {
    const names = new Map(store.listTenants().map(t => [t.id, t.kind === 'org' ? t.name : '个人']))
    return c.json(accounts.listUsers().map(u => ({ ...u, tenant: names.get(store.getUser(u.id)?.tenant_id ?? '') ?? '—' })))
  })
  app.patch('/api/admin/users/:uid', async c => {
    try {
      return c.json(accounts.adminUpdate(c.get('user'), c.req.param('uid'), await c.req.json()))
    } catch (err) { return authFailure(c, err) }
  })
  app.post('/api/admin/users/:uid/reset-password', async c => {
    try {
      accounts.adminResetPassword(c.req.param('uid'), (await c.req.json<{ password?: string }>()).password ?? '')
      return c.json({ ok: true })
    } catch (err) { return authFailure(c, err) }
  })
  app.post('/api/admin/users/:uid/logout', c => {
    try {
      accounts.adminLogout(c.req.param('uid'))
      return c.json({ ok: true })
    } catch (err) { return authFailure(c, err) }
  })

  // 管理员：审计日志（最新在前，可按操作者 / 操作类型筛选，按 before 翻页）
  app.get('/api/admin/audit', c => {
    const actorName = c.req.query('actor')?.trim()
    const actor = actorName ? store.getUserByName(actorName)?.id ?? actorName : undefined
    const rows = store.listAudit({ actor, action: c.req.query('action') || undefined, before: Number(c.req.query('before')) || undefined, limit: Number(c.req.query('limit')) || 100 })
    const names = new Map<string, string>()
    const nameOf = (id: string | null) => { if (!id) return null; if (!names.has(id)) names.set(id, store.getUser(id)?.username ?? id); return names.get(id)! }
    return c.json(rows.map(r => ({ ...r, actor_name: nameOf(r.actor) })))
  })

  // 管理员：深度审稿质量（docs/design/REVIEW_QUALITY.md）——耗时、用量、覆盖范围、意见结局与退化告警
  app.get('/api/admin/review-quality', c => c.json(reviewQualityReport(store, Math.min(180, Math.max(1, Number(c.req.query('days')) || 30)))))

  // 管理员：官网问卷的答卷统计与导出（JSON / CSV，以 JSON 包一层返回，前端存成文件）
  app.get(`/api/admin/surveys/${SURVEY_ID}`, c => c.json({ id: SURVEY_ID, version: SURVEY_VERSION, ...store.surveyStats(SURVEY_ID) }))
  app.get(`/api/admin/surveys/${SURVEY_ID}/export`, c => {
    const format = c.req.query('format') === 'csv' ? 'csv' : 'json'
    const rows = store.listSurveyResponses(SURVEY_ID) as SurveyResponseRow[]
    const date = new Date().toISOString().slice(0, 10)
    audit(c, 'survey.export', { target: SURVEY_ID, detail: `${format}，${rows.length} 份` })
    return format === 'csv'
      ? c.json({ filename: `${SURVEY_ID}-${date}.csv`, mime: 'text/csv;charset=utf-8', count: rows.length, content: exportCsv(rows) })
      : c.json({ filename: `${SURVEY_ID}-${date}.json`, mime: 'application/json', count: rows.length, content: JSON.stringify(exportJson(rows), null, 2) })
  })

  // 管理员：专家审阅页——上传题目包（新建时返回只显示一次的私密链接；带 id 则替换题目，链接与答案不变；可随包或单独存入参考对照表）、列表、汇总导出、查看答案。
  // 只能由管理员本人操作：AI 的进程内调用一律拒绝（题目包含未公开的测试稿与参考对照表，链接等同于访问凭据）
  app.post('/api/admin/expert-reviews', async c => {
    if (viaByReq.get(c.req.raw)) return c.json({ error: '只能由管理员本人上传', code: 'human_only' }, 403)
    const text = await c.req.text()
    if (text.length > 30_000_000) return c.json({ error: '题目包过大（上限约 20 MB）', code: 'too_large' }, 413)
    let body: { id?: unknown }
    try { body = JSON.parse(text) } catch { return c.json({ error: '提交格式不对', code: 'bad_request' }, 400) }
    try {
      const { pkg, files, referenceKey } = parseReviewUpload(body)
      if (typeof body.id === 'string') {
        if (!store.getExpertReview(body.id)) return c.json({ error: '没有这份审阅', code: 'not_found' }, 404)
        store.putExpertReview({ id: body.id, title: pkg.title, pkg, files, ...(referenceKey !== undefined ? { referenceKey } : {}), by: c.get('user') })
        const updated = store.getExpertReview(body.id)
        audit(c, 'expert_review.update', { target: body.id, detail: `${pkg.title}，${files.length} 个附件${referenceKey !== undefined ? '（含参考对照表）' : ''}` })
        return c.json({ id: body.id, replaced: true, has_reference_key: updated?.reference_key !== null })
      }
      const token = newReviewToken()
      const id = store.putExpertReview({ tokenHash: hashReviewToken(token), title: pkg.title, pkg, files, ...(referenceKey !== undefined ? { referenceKey } : {}), by: c.get('user') })
      audit(c, 'expert_review.create', { target: id, detail: `${pkg.title}，${files.length} 个附件${referenceKey !== undefined ? '（含参考对照表）' : ''}` })
      return c.json({ id, token, path: `/review/${token}`, has_reference_key: referenceKey !== undefined })
    } catch (err) {
      if (err instanceof ReviewError) return c.json({ error: err.message, code: err.code }, 400)
      throw err
    }
  })
  app.put('/api/admin/expert-reviews/:id/reference-key', async c => {
    if (viaByReq.get(c.req.raw)) return c.json({ error: '只能由管理员本人设置参考对照表', code: 'human_only' }, 403)
    const id = c.req.param('id')
    if (!store.getExpertReview(id)) return c.json({ error: '没有这份审阅', code: 'not_found' }, 404)
    const text = await c.req.text()
    if (text.length > 15_000_000) return c.json({ error: '参考对照表过大', code: 'too_large' }, 413)
    let body: unknown
    try { body = JSON.parse(text) } catch { return c.json({ error: '提交格式不对', code: 'bad_request' }, 400) }
    const rawKey = body && typeof body === 'object' && !Array.isArray(body) && 'reference_key' in body
      ? (body as { reference_key: unknown }).reference_key
      : body
    try {
      const validated = rawKey === null ? null : validateReferenceKey(rawKey)
      store.setExpertReviewReferenceKey(id, validated)
      audit(c, 'expert_review.set_reference_key', { target: id, detail: validated ? `${Object.keys(validated).length} 条对照键` : '已清空' })
      return c.json({ id, has_reference_key: validated !== null, keys: validated ? Object.keys(validated).length : 0 })
    } catch (err) {
      if (err instanceof ReviewError) return c.json({ error: err.message, code: err.code }, 400)
      throw err
    }
  })
  app.get('/api/admin/expert-reviews', c => {
    const list = store.listExpertReviews().map(item => {
      const full = store.getExpertReview(item.id)
      const answers = full ? Object.fromEntries(store.expertReviewAnswers(item.id).map(a => [a.key, a.value])) : {}
      const prog = full ? reviewProgress(full.pkg as ReviewPackage, answers) : { answered: 0, total: 0, bySection: {} }
      return { ...item, progress: prog }
    })
    return c.json(list)
  })
  app.get('/api/admin/expert-reviews/export', c => {
    const format = c.req.query('format') === 'csv' ? 'csv' : 'json'
    const id = c.req.query('id')?.trim() || undefined
    const includeKey = c.req.query('include_key') !== '0'
    const ids = id ? [id] : store.listExpertReviews().map(r => r.id)
    const entries: ExpertReviewExportEntry[] = []
    for (const rid of ids) {
      const r = store.getExpertReview(rid)
      if (!r) return c.json({ error: '没有这份审阅', code: 'not_found' }, 404)
      entries.push({
        id: r.id,
        title: r.title,
        created_at: r.created_at,
        updated_at: r.updated_at,
        pkg: r.pkg as ReviewPackage,
        answers: store.expertReviewAnswers(r.id),
        reference_key: r.reference_key as ReferenceKey | null,
      })
    }
    const totalAnswers = entries.reduce((sum, e) => sum + e.answers.length, 0)
    const date = new Date().toISOString().slice(0, 10)
    const tag = id ? id.slice(0, 8) : 'all'
    audit(c, 'expert_review.export', { target: id ?? 'all', detail: `${format}，${entries.length} 份，${totalAnswers} 条答案` })
    return format === 'csv'
      ? c.json({ filename: `expert-review-${tag}-${date}.csv`, mime: 'text/csv;charset=utf-8', reviews_count: entries.length, count: totalAnswers, content: exportReviewsCsv(entries, includeKey) })
      : c.json({ filename: `expert-review-${tag}-${date}.json`, mime: 'application/json', reviews_count: entries.length, count: totalAnswers, content: JSON.stringify(exportReviewsJson(entries, includeKey), null, 2) })
  })
  app.get('/api/admin/expert-reviews/:id/answers', c => {
    const r = store.getExpertReview(c.req.param('id'))
    if (!r) return c.json({ error: '没有这份审阅', code: 'not_found' }, 404)
    const rows = store.expertReviewAnswers(r.id)
    audit(c, 'expert_review.export', { target: r.id, detail: `${rows.length} 条答案` })
    const answers = Object.fromEntries(rows.map(a => [a.key, a.value]))
    return c.json({
      id: r.id,
      title: r.title,
      updated_at: r.updated_at,
      progress: reviewProgress(r.pkg as ReviewPackage, answers),
      has_reference_key: r.reference_key !== null,
      reference_key: r.reference_key,
      answers: rows,
    })
  })

  // 管理员：本实例停用记忆（同时删除所有用户的记忆）
  app.get('/api/admin/settings', c => c.json({ memory_enabled: deps.memory?.instanceEnabled() ?? false }))
  app.put('/api/admin/settings', async c => {
    const body = await c.req.json<{ memory_enabled?: boolean }>()
    let deleted = 0
    if (deps.memory && typeof body.memory_enabled === 'boolean') deleted = deps.memory.setInstanceEnabled(body.memory_enabled)
    return c.json({ memory_enabled: deps.memory?.instanceEnabled() ?? false, deleted })
  })

  // —— 记忆（R3） ——
  const memoryFailure = (c: Context, err: unknown) => {
    if (err instanceof MemoryError) return c.json({ error: err.message, code: err.code }, err.code === 'not_found' ? 404 : 400)
    throw err
  }
  app.get('/api/memory', c => {
    const m = deps.memory
    const user = c.get('user')
    const procedural_rules = store
      .listHarnessRules(user, ['active', 'pending'])
      .filter(r => r.owner !== 'system' || r.status === 'active')
      .map(r => ({
        ...r,
        versions: store.listHarnessRuleVersions(r.id),
      }))
    if (!m) return c.json({ enabled: false, instance: false, paused: false, items: [], procedural_rules })
    const items = store.listMemories(user, ['proposed', 'active']).map(x => ({ ...x, source_doc_title: x.source_doc_id ? store.getDoc(x.source_doc_id)?.title ?? null : null }))
    const changes = (deps.evolution?.pending(user) ?? []).map(ch => ({ ...ch, targets: ch.target_ids.map(id => store.getMemory(id)).filter(Boolean).map(t => ({ id: t!.id, kind: t!.kind, content: t!.content })) }))
    return c.json({ enabled: m.active(user), instance: m.instanceEnabled(), paused: m.paused(user), items, changes, procedural_rules, review: { available: deps.evolution?.available() ?? false, last: store.getUserSetting(user, 'memory_review_at') } })
  })
  app.delete('/api/memory/rules/:rid', c => {
    return store.deleteHarnessRule(c.get('user'), c.req.param('rid'))
      ? c.json({ ok: true })
      : c.json({ error: '规则不存在或属于系统内置基线策略' }, 404)
  })
  app.post('/api/memory/rules/:rid/rollback', async c => {
    const rule = store.getHarnessRule(c.req.param('rid'))
    if (!rule || rule.owner !== c.get('user') || rule.owner === 'system') {
      return c.json({ error: '规则不存在或属于系统内置基线策略' }, 404)
    }
    const body = await c.req.json<{ version_id?: string }>().catch(() => ({} as { version_id?: string }))
    const versions = store.listHarnessRuleVersions(rule.id)
    if (versions.length === 0) {
      return c.json({ error: '该规则暂无历史版本可回退' }, 404)
    }
    const target = body.version_id ? versions.find(v => v.id === body.version_id) : versions[0]
    if (!target) {
      return c.json({ error: '目标历史版本不存在' }, 404)
    }
    store.updateHarnessRule(rule.id, {
      trigger_pattern: target.trigger_pattern,
      rule: target.rule,
      status: 'active',
    })
    return c.json({
      ok: true,
      rule: {
        ...store.getHarnessRule(rule.id),
        versions: store.listHarnessRuleVersions(rule.id),
      },
    })
  })
  app.put('/api/memory/settings', async c => {
    if (!deps.memory) return c.json({ error: '记忆未启用' }, 503)
    const { paused } = await c.req.json<{ paused?: boolean }>()
    if (typeof paused === 'boolean') deps.memory.setPaused(c.get('user'), paused)
    return c.json({ paused: deps.memory.paused(c.get('user')) })
  })
  app.post('/api/memory', async c => {
    if (!deps.memory) return c.json({ error: '记忆未启用' }, 503)
    const body = await c.req.json<{ content?: string; kind?: string; scope?: 'global' | 'project'; project_id?: string | null }>()
    try {
      const r = await deps.memory.propose(c.get('user'), { content: body.content ?? '', kind: (body.kind ?? 'preference') as never, scope: 'global' }, { source: 'manual', actor: 'user' })
      // 手动添加的项目记忆：直接指定项目
      if (body.scope === 'project' && body.project_id) await deps.memory.edit(c.get('user'), r.memory.id, { scope: 'project', project_id: projectOf(c, body.project_id) || null })
      return c.json({ ...r, memory: store.getMemory(r.memory.id) }, 201)
    } catch (err) { return memoryFailure(c, err) }
  })
  app.patch('/api/memory/:mid', async c => {
    if (!deps.memory) return c.json({ error: '记忆未启用' }, 503)
    try {
      const body = await c.req.json<Parameters<MemoryService['edit']>[2]>()
      if (body.project_id && projectOf(c, body.project_id) === false) return c.json({ error: '项目不存在' }, 404)
      return c.json(await deps.memory.edit(c.get('user'), c.req.param('mid'), body))
    } catch (err) { return memoryFailure(c, err) }
  })
  app.delete('/api/memory/:mid', c => {
    if (!deps.memory) return c.json({ error: '记忆未启用' }, 503)
    return deps.memory.remove(c.get('user'), c.req.param('mid')) ? c.json({ ok: true }) : c.json({ error: 'not found' }, 404)
  })
  app.get('/api/memory/:mid/events', c => {
    const m = store.getMemory(c.req.param('mid'))
    if (!m || m.owner !== c.get('user')) return c.json({ error: 'not found' }, 404)
    return c.json(store.memoryEvents(m.id))
  })
  // 记忆演进：整理（与 MCP memory_review 同一个方法），采纳 / 忽略整理建议（只能由用户做）
  app.post('/api/memory/review', async c => {
    if (!deps.evolution) return c.json({ error: '记忆整理不可用' }, 503)
    try {
      const r = await deps.evolution.review(c.get('user'))
      return c.json({ proposed: r.proposed.length, changes: r.changes.length, signals: r.signals, messages: r.messages })
    } catch (err) { return memoryFailure(c, err) }
  })
  // 跨领域范例退化-重构自监督技能训练（Track A: Corruption-and-Reconstruction Loop）
  app.post('/api/memory/skill-train', async c => {
    if (!deps.memory) return c.json({ error: '记忆未启用' }, 503)
    const trainer = deps.skillTrainer ?? new SkillTrainingService(store, deps.memory, docs)
    const body = await c.req.json<{ doc_id?: string; exemplar_text?: string | string[]; domain?: SkillDomain; max_segments?: number }>()
    try {
      const user = c.get('user')
      if (body.doc_id) {
        const row = store.getDoc(body.doc_id)
        if (!row || row.deleted_at || !access.docRole(user, row)) return c.json({ error: '文档不存在或无权限', code: 'not_found' }, 404)
        const r = await trainer.trainFromDoc(user, { docId: body.doc_id, domain: body.domain, maxSegments: body.max_segments })
        return c.json(r)
      }
      if (body.exemplar_text) {
        const r = await trainer.trainFromExemplar(user, { exemplarText: body.exemplar_text, domain: body.domain, maxSegments: body.max_segments })
        return c.json(r)
      }
      return c.json({ error: '请提供 doc_id 或 exemplar_text', code: 'invalid_input' }, 400)
    } catch (err) { return memoryFailure(c, err) }
  })
  app.post('/api/memory/changes/:cid/:action{apply|dismiss}', async c => {
    if (!deps.evolution) return c.json({ error: '记忆整理不可用' }, 503)
    try {
      if (c.req.param('action') === 'apply') return c.json(await deps.evolution.apply(c.get('user'), c.req.param('cid')))
      deps.evolution.dismiss(c.get('user'), c.req.param('cid'))
      return c.json({ ok: true })
    } catch (err) { return memoryFailure(c, err) }
  })
  /** 清空自己的全部记忆（不可恢复）。 */
  app.delete('/api/memory', c => c.json({ deleted: store.clearMemories(c.get('user')) }))
  app.get('/api/memory-export', c => {
    if (!deps.memory) return c.json([])
    return new Response(JSON.stringify({ format: 'heurion-memory', version: 1, exported_at: new Date().toISOString(), items: deps.memory.exportAll(c.get('user')) }, null, 2), {
      headers: { 'Content-Type': 'application/json; charset=utf-8', 'Content-Disposition': 'attachment; filename="heurion-memory.json"' },
    })
  })
  app.post('/api/memory-import', async c => {
    if (!deps.memory) return c.json({ error: '记忆未启用' }, 503)
    const body = await c.req.json<{ items?: unknown[] } | unknown[]>()
    const items = (Array.isArray(body) ? body : body.items ?? []) as Array<{ content?: unknown; kind?: unknown }>
    try {
      return c.json(await deps.memory.importItems(c.get('user'), items))
    } catch (err) { return memoryFailure(c, err) }
  })

  // 测量原子的取值：按请求者本人（AI 经接口调用时按 AI）对来源的权限；空间取文档归属的空间
  const measurementSvc = () => new MeasurementService(store, deps.patients)
  const measureActor = (c: Context<{ Variables: { user: string } }>, row: DocRow) => ({
    userId: c.get('user'), via: viaByReq.get(c.req.raw)?.via === 'ai' ? 'ai' as const : 'user' as const, space: measureSpace(row),
  })
  const measureViews = (c: Context<{ Variables: { user: string } }>, row: DocRow) => measurementSvc().views(row, measureActor(c, row))

  /** 我能读的、不在回收站里的文档（自己的，或我参与的研究里的；回收站里的只能主人恢复或彻底删除）。写权限由下面的中间件按路由把关。 */
  const owned = (c: Context<{ Variables: { user: string } }>) => {
    const row = store.getDoc(c.req.param('id')!)
    return row && !row.deleted_at && access.docRole(c.get('user'), row) ? row : null
  }
  /**
   * 文档路由的访问级别（研究共享文档：只读成员能看、评论、导出、和 AI 对话（AI 同样只读），不能改）。
   * GET 与下列 POST 只要读权限；其余写操作要「可编辑」；删除另由 canDelete 判断。不是成员的一律当不存在（路由里 owned 返回 null → 404）。
   */
  const READ_POSTS = [/^\/ris-copied$/, /^\/comments$/, /^\/comments\/[^/]+\/replies$/, /^\/comments\/[^/]+\/(resolve|reopen|exempt-claim)$/, /^\/chat$/, /^\/duplicate$/]
  const docLevel = (method: string, rest: string): Level => method === 'GET' || (method === 'POST' && READ_POSTS.some(r => r.test(rest))) ? 'read' : 'write'
  for (const path of ['/api/docs/:id', '/api/docs/:id/*']) {
    app.use(path, async (c, next) => {
      const row = store.getDoc(c.req.param('id') ?? '')
      if (!row || row.deleted_at) return next()
      const role = access.docRole(c.get('user'), row)
      const rest = new URL(c.req.url).pathname.replace(/^\/api\/docs\/[^/]+/, '')
      if (role && !allows(role, docLevel(c.req.method, rest))) return c.json({ error: '你在这个研究里是只读成员，不能修改', code: 'forbidden' }, 403)
      return next()
    })
  }
  const ownedInTrash = (c: Context<{ Variables: { user: string } }>) => {
    const row = store.getDoc(c.req.param('id')!)
    return row && row.owner === c.get('user') && row.deleted_at ? row : null
  }
  /** 请求里的项目 id 必须是自己的项目（null / 空为未分组）。 */
  const projectOf = (c: Context<{ Variables: { user: string } }>, id: unknown): string | null | false => {
    if (id === null || id === undefined || id === '') return null
    const p = store.getProject(String(id))
    return p && p.owner === c.get('user') ? p.id : false
  }
  const assetUrl = (token: string) => (id: string) => `/api/assets/${id}?token=${encodeURIComponent(token)}`

  app.get('/api/docs', c => c.json(store.listDocs(c.get('user'))))

  app.post('/api/docs', async c => {
    const user = c.get('user')
    if (c.req.header('content-type')?.includes('application/json')) {
      const body = await c.req.json<{ title?: string; markdown?: string; kind?: string; project_id?: string | null; template?: string }>()
      const title = body.title?.trim() || '未命名'
      const project = projectOf(c, body.project_id)
      if (project === false) return c.json({ error: '项目不存在' }, 404)
      const place = (row: { id: string }) => { if (project) store.setDocProject(row.id, project); return store.getDoc(row.id)! }
      if (body.kind === 'deck') {
        const template = body.template && DECK_THEMES[body.template] && themeAllowed(body.template, user) ? body.template : DEFAULT_THEME
        const pkg = pptxTemplate(template)
        const row = docs.create({ owner: user, title, kind: 'deck', content: newTemplateDeck(title, template) })
        store.putPackage(row.id, 'pptx', pkg)
        return c.json(place(row), 201)
      }
      const content = body.markdown?.trim() ? schema.node('doc', null, parseBlocks(body.markdown)) : undefined
      return c.json(place(docs.create({ owner: user, title, content })), 201)
    }
    const form = await c.req.parseBody()
    const project = projectOf(c, typeof form.project_id === 'string' ? form.project_id : null)
    if (project === false) return c.json({ error: '项目不存在' }, 404)
    const place = (row: { id: string }) => { if (project) store.setDocProject(row.id, project); return store.getDoc(row.id)! }
    const file = form.file instanceof File ? form.file : null
    if (file && /\.pptx$/i.test(file.name)) {
      try {
        const bytes = new Uint8Array(await file.arrayBuffer())
        const imported = importPptx(bytes)
        const ids = new Map(imported.assets.map(a => [a.key, store.putAsset({ owner: user, mime: a.mime, name: a.name, bytes: a.bytes }).id]))
        const row = docs.create({ owner: user, title: file.name.replace(/\.pptx$/i, ''), kind: 'deck', content: bindDeckAssets(imported.doc, ids), source: 'import' })
        store.putNodeSrc(row.id, imported.src)
        store.putPackage(row.id, 'pptx', bytes)
        return c.json({ ...place(row), warnings: imported.warnings }, 201)
      } catch (err) {
        if (err instanceof PptxImportError) return c.json({ error: err.message }, 400)
        throw err
      }
    }
    if (file && /\.pdf$/i.test(file.name)) {
      try {
        const bytes = new Uint8Array(await file.arrayBuffer())
        const imported = await importPdf(bytes, file.name, { ocr: deps.pdfOcr, docParser: deps.docParser })
        // 解析服务已配置却退回了 poppler（未就绪 / 出错）：告警给管理员
        if (imported.engine === 'poppler' && deps.docParser && imported.fallbackReason) deps.alerts?.docParserFallback(imported.fallbackReason)
        const ids = new Map(imported.assets.map(a => [a.key, store.putAsset({ owner: user, mime: a.mime, name: a.name, bytes: a.bytes }).id]))
        const baseTitle = file.name.replace(/\.pdf$/i, '').trim()
        const isGenericName = /^(未命名|文档|document|untitled|draft|\d+|[a-f0-9-]{12,}|s\d{5}-\d{3}-\d{5}-[a-z0-9]|pmc\d+|nihms\d+|arxiv[\d.-]+)$/i.test(baseTitle)
        const docTitle = (isGenericName && imported.title && imported.title.length >= 4) ? imported.title : (baseTitle || '未命名文档')

        if (deps.kb && c.req.query('upload_kb') === '1') void deps.kb.upload(user, { name: file.name, bytes, project_id: project }).catch(() => {})
        if (imported.kind === 'deck') {
          const boundDoc = bindDeckAssets(imported.doc, ids)
          const row = docs.create({ owner: user, title: docTitle, kind: 'deck', content: boundDoc, source: 'import' })
          store.putPackage(row.id, 'pptx', pptxTemplate(DEFAULT_THEME))
          const warnings = [...imported.warnings]
          if (imported.title && isGenericName) warnings.unshift(`已自动识别演示文稿标题：《${docTitle}》`)
          if (imported.doi) warnings.push(`检测到 DOI: ${imported.doi}`)
          if (imported.pmid) warnings.push(`检测到 PMID: ${imported.pmid}`)
          return c.json({ ...place(row), warnings, importEngine: imported.engine, ...(imported.fallbackReason ? { importFallbackReason: imported.fallbackReason } : {}) }, 201)
        }
        const boundDoc = bindAssets(imported.doc, ids)
        const row = docs.create({ owner: user, title: docTitle, content: boundDoc, source: 'import' })
        store.putPackage(row.id, 'pdf', bytes, imported.engine)
        if (imported.sourceMap) store.putSourceMap(row.id, imported.sourceMap)
        const warnings = [...imported.warnings]
        if (imported.title && isGenericName) warnings.unshift(`已自动识别论文标题：《${docTitle}》`)
        if (imported.doi) warnings.push(`检测到 DOI: ${imported.doi}`)
        if (imported.pmid) warnings.push(`检测到 PMID: ${imported.pmid}`)
        return c.json({ ...place(row), warnings, importEngine: imported.engine, ...(imported.fallbackReason ? { importFallbackReason: imported.fallbackReason } : {}) }, 201)
      } catch (err) {
        if (err instanceof PdfImportError) return c.json({ error: err.message }, 400)
        throw err
      }
    }
    if (!file || !/\.docx$/i.test(file.name)) return c.json({ error: '只支持上传 .docx / .pptx / .pdf' }, 400)
    try {
      const imported = importDocx(new Uint8Array(await file.arrayBuffer()))
      const ids = new Map(imported.assets.map(a => [a.key, store.putAsset({ owner: user, mime: a.mime, name: a.name, bytes: a.bytes }).id]))
      // Word 批注在建文档之前换成平台线程 id：导入版本（未改动判断的基准）里就是最终的锚点
      const bound = bindComments(bindAssets(imported.doc, ids), imported.comments, newCommentId)
      const row = docs.create({ owner: user, title: file.name.replace(/\.docx$/i, ''), content: bound.doc, source: 'import' })
      store.putNodeSrc(row.id, imported.src)
      store.putPackage(row.id, 'docx', new Uint8Array(await file.arrayBuffer()))
      for (const t of bound.threads) {
        store.addComment({ id: t.id, doc_id: row.id, node_id: t.node_id, snippet: t.snippet, source_ref: `word:${t.word_id}:${t.replies.length}` })
        store.addReply(t.id, 'user', t.text, null, t.author)
        for (const r of t.replies) store.addReply(t.id, 'user', r.text, null, r.author)
        if (t.done) store.setCommentStatus(row.id, t.id, 'resolved', 'user')
      }
      return c.json({ ...row, warnings: imported.warnings }, 201)
    } catch (err) {
      if (err instanceof DocxImportError) return c.json({ error: err.message }, 400)
      throw err
    }
  })

  app.get('/api/docs/:id', c => {
    const row = owned(c)
    if (!row) return c.json({ error: 'not found' }, 404)
    const user = c.get('user')
    const doc = docs.get(row.id)
    const citationRows = store.listCitations(row.id)
    const refPlan = referencePlan(doc, citationRows)
    const marks = threadMarks(doc)
    const messages = store.listMessages(row.id)
    return c.json({
      ...row,
      rev: docs.rev(row.id),
      busy: turns.isBusy(user, row.id),
      active_turn: turns.activeTurn?.(user, row.id) ?? null,
      versions: store.listVersions(row.id),
      messages,
      failed_turns: store.failedTurns(row.id),
      suggestions: pendingGroups(doc),
      claim_checks: store.listClaimChecks(row.id),
      // 原版视图：导入的 PDF 还在就能看原版；有映射才能对齐评论、在原版上建评论
      original: (() => { const imp = store.getImportInfo(row.id); return imp?.kind === 'pdf' ? { pdf: true, mapped: store.hasSourceMap(row.id), engine: imp.import_engine } : null })(),
      // 研究共享：我的角色、协作者（顶栏显示）
      my_role: access.docRole(user, row),
      collaborators: (() => { const st = access.studyOfDoc(row); return st ? store.studyMembers(st).map(m => ({ user_id: m.user_id, name: store.getUser(m.user_id)?.display_name ?? m.user_id, role: m.role })) : [] })(),
      revertable: [...new Set(messages.map(m => m.turn_id).filter((t): t is string => !!t))].filter(t => docs.canRevertTurn(row.id, t)),
      citations: citationRows.map(x => ({ ...x, number: refPlan.numbers.get(x.id) ?? null })),
      // 编辑器按同一规则实时编号（model/references.ts numberCitations）；user_refs > 0 表示平台引用合并进了正文末尾用户自己的文献表
      citation_numbering: {
        offset: refPlan.userCount,
        fixed: Object.fromEntries(refPlan.fixed),
        user_refs: refPlan.userCount,
        duplicates: refPlan.duplicates,
      },
      // 有原版映射的 PDF 稿：评论带原版页码（§5.4）；锚定的段落在转换稿里改过时标 edited（原版上的位置可能不准，§5.3）
      comments: (() => {
        const src = sourceIndex(row.id, store.getSourceMapGz(row.id))
        const byId = src ? indexById(doc) : null
        return store.listComments(row.id).map(x => {
          const anchor = locate(doc, x, marks)
          const page = src?.page([...(anchor.node_ids ?? []), x.node_id]) ?? null
          const nodeId = anchor.node_ids?.length === 1 ? anchor.node_ids[0]! : x.node_id
          const was = src?.importText(nodeId)
          const now = byId?.get(nodeId)?.node.textContent
          const edited = was !== undefined && now !== undefined && was !== now
          return { ...x, anchor, ...(page != null ? { page } : {}), ...(edited ? { edited: true } : {}) }
        })
      })(),
      // 测量原子：按当前用户对来源的权限取值（编辑器显示数值、悬停显示来源与状态）
      measurements: [...measureViews(c, row).values()],
      measurement_strict: measurementSvc().strict(row.id),
    })
  })

  app.patch('/api/docs/:id', async c => {
    const row = owned(c)
    if (!row) return c.json({ error: 'not found' }, 404)
    const body = await c.req.json<{ title?: string; project_id?: string | null }>()
    if (body.title?.trim()) { store.renameDoc(row.id, body.title.trim()); deps.search?.reindex(row.id) }
    if ('project_id' in body) {
      // 项目是个人的文件夹：只有主人、且文档不在研究里时能移动
      if (row.owner !== c.get('user') || access.studyOfDoc(row)) return c.json({ error: '研究里的文档不能放进个人项目' }, 409)
      const project = projectOf(c, body.project_id)
      if (project === false) return c.json({ error: '项目不存在' }, 404)
      store.setDocProject(row.id, project)
    }
    return c.json(store.getDoc(row.id))
  })

  // —— 文档仓库（R2）：项目、搜索、回收站、复制 ——
  app.get('/api/projects', c => c.json(store.listProjects(c.get('user'))))
  app.post('/api/projects', async c => {
    const name = (await c.req.json<{ name?: string }>()).name?.trim().slice(0, 60)
    if (!name) return c.json({ error: '项目名不能为空' }, 400)
    return c.json(store.createProject(c.get('user'), name), 201)
  })
  app.patch('/api/projects/:pid', async c => {
    const p = store.getProject(c.req.param('pid'))
    if (!p || p.owner !== c.get('user')) return c.json({ error: 'not found' }, 404)
    const name = (await c.req.json<{ name?: string }>()).name?.trim().slice(0, 60)
    if (!name) return c.json({ error: '项目名不能为空' }, 400)
    store.renameProject(p.id, name)
    return c.json(store.getProject(p.id))
  })
  app.delete('/api/projects/:pid', c => {
    const p = store.getProject(c.req.param('pid'))
    if (!p || p.owner !== c.get('user')) return c.json({ error: 'not found' }, 404)
    store.deleteProject(p.id) // 文档回到未分组，不删除
    return c.json({ ok: true })
  })
  // —— 参考资料库（R2b） ——
  const ownedFile = (c: Context<{ Variables: { user: string } }>) => {
    const f = store.getKbFile(c.req.param('fid')!)
    return f && f.owner === c.get('user') ? f : null
  }
  app.get('/api/kb', c => {
    const project = c.req.query('project')
    return c.json(store.listKbFiles(c.get('user'), project === undefined ? undefined : project || null))
  })
  app.post('/api/kb', async c => {
    if (!deps.kb) return c.json({ error: '资料库未启用' }, 503)
    const form = await c.req.parseBody({ all: true })
    const files = ([] as unknown[]).concat(form.file ?? []).filter((f): f is File => f instanceof File)
    if (files.length === 0) return c.json({ error: '请选择文件' }, 400)
    const project = projectOf(c, form.project_id)
    if (project === false) return c.json({ error: '项目不存在' }, 404)
    const out: unknown[] = []
    for (const f of files) {
      try {
        const r = await deps.kb.upload(c.get('user'), { name: f.name, bytes: new Uint8Array(await f.arrayBuffer()), project_id: project })
        out.push({ ...r.file, duplicate: r.duplicate })
      } catch (err) {
        if (err instanceof ExtractError) out.push({ name: f.name, error: err.message })
        else throw err
      }
    }
    return c.json(out, 201)
  })
  app.patch('/api/kb/:fid', async c => {
    const f = ownedFile(c)
    if (!f) return c.json({ error: 'not found' }, 404)
    const body = await c.req.json<{ project_id?: string | null; name?: string }>()
    if ('project_id' in body) {
      const project = projectOf(c, body.project_id)
      if (project === false) return c.json({ error: '项目不存在' }, 404)
      store.updateKbFile(f.id, { project_id: project })
    }
    if (body.name?.trim()) store.updateKbFile(f.id, { name: body.name.trim().slice(0, 200) })
    return c.json(store.getKbFile(f.id))
  })
  app.delete('/api/kb/:fid', c => {
    const f = ownedFile(c)
    if (!f) return c.json({ error: 'not found' }, 404)
    store.deleteKbFile(f.id)
    return c.json({ ok: true })
  })
  app.get('/api/kb/:fid/text', c => {
    const f = ownedFile(c)
    if (!f) return c.json({ error: 'not found' }, 404)
    return c.json({ file: f, pages: store.kbText(f.id, Number(c.req.query('from') ?? 1), Number(c.req.query('to') ?? Number.MAX_SAFE_INTEGER)) })
  })
  app.get('/api/kb/:fid/file', c => {
    const f = ownedFile(c)
    if (!f) return c.json({ error: 'not found' }, 404)
    return new Response(Buffer.from(store.getKbBytes(f.id) ?? new Uint8Array()), { headers: { 'Content-Type': f.mime, 'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(f.name)}` } })
  })
  app.get('/api/kb-status', async c => c.json(deps.kb ? await deps.kb.status() : { enabled: false, vector: false }))
  app.get('/api/kb-search', async c => {
    if (!deps.kb) return c.json([])
    const files = c.req.query('files')?.split(',').filter(Boolean)
    return c.json(await deps.kb.search(c.get('user'), c.req.query('q') ?? '', { limit: 10, fileIds: files }))
  })

  app.get('/api/search', c => c.json(store.searchDocs(c.get('user'), c.req.query('q') ?? '', 30)))
  app.get('/api/trash', c => c.json(store.listTrash(c.get('user'))))
  app.post('/api/docs/:id/restore', c => {
    const row = ownedInTrash(c)
    if (!row) return c.json({ error: 'not found' }, 404)
    store.trashDoc(row.id, false)
    return c.json(store.getDoc(row.id))
  })
  app.delete('/api/docs/:id/purge', c => {
    const row = ownedInTrash(c)
    if (!row) return c.json({ error: '只能彻底删除回收站里的文档' }, 404)
    docs.unload(row.id)
    store.deleteDoc(row.id)
    store.unindexDoc(row.id)
    return c.json({ ok: true })
  })
  app.post('/api/docs/:id/duplicate', c => {
    const row = owned(c)
    if (!row) return c.json({ error: 'not found' }, 404)
    const copy = duplicateDoc(docs, row, c.get('user'))
    deps.search?.reindex(copy.id)
    return c.json(copy, 201)
  })

  // 删除 = 移进回收站（30 天后自动彻底删除；可恢复）
  app.delete('/api/docs/:id', c => {
    const row = owned(c)
    if (!row) return c.json({ error: 'not found' }, 404)
    if (!access.canDelete(c.get('user'), row, access.docRole(c.get('user'), row))) return c.json({ error: '只有创建者或研究负责人能删除这份文档', code: 'forbidden' }, 403)
    store.trashDoc(row.id, true)
    return c.json({ ok: true, trashed: true })
  })

  app.get('/api/docs/:id/html', c => {
    const row = owned(c)
    if (!row) return c.json({ error: 'not found' }, 404)
    const seq = c.req.query('version')
    const doc = seq ? docs.versionDoc(row.id, Number(seq)) : docs.get(row.id)
    if (!doc) return c.json({ error: 'version not found' }, 404)
    return c.json({ rev: docs.rev(row.id), html: renderHtml(doc, store.listCitations(row.id), assetUrl(requestToken(c) ?? ''), measureViews(c, row)) })
  })

  /** 读视图（与 MCP doc_read 相同），便于调试模型看到的内容。 */
  app.get('/api/docs/:id/read', c => {
    const row = owned(c)
    if (!row) return c.json({ error: 'not found' }, 404)
    docs.flush(row.id)
    if (row.kind === 'deck') return c.text(deckRead(docs.get(row.id), docs.rev(row.id), 0, 8, measureViews(c, row)))
    // 与 MCP doc_read 一致：长文档分页，?cursor=<顶层块下标> 读下一页
    const cursor = Number(c.req.query('cursor'))
    try {
      return c.text(read({ doc: docs.get(row.id), docId: row.id, rev: docs.rev(row.id), comments: store.listComments(row.id, 'open'), measurements: measureViews(c, row), ...(Number.isInteger(cursor) && cursor > 0 ? { cursor } : {}) }))
    } catch (err) {
      if (err instanceof ReadError) return c.json({ error: err.message }, 400)
      throw err
    }
  })

  app.get('/api/docs/:id/export.md', c => {
    const row = owned(c)
    if (!row) return c.json({ error: 'not found' }, 404)
    docs.flush(row.id)
    return c.body(exportMarkdown(withoutPending(docs.get(row.id)), store.listCitations(row.id), measureViews(c, row)), 200, {
      'Content-Type': 'text/markdown; charset=utf-8',
      'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(row.title)}.md`,
    })
  })

  app.get('/api/docs/:id/export.docx', c => {
    const row = owned(c)
    if (!row) return c.json({ error: 'not found' }, 404)
    // clean=1：干净稿（AI 未确认的文字按普通文字导出）；默认写成 AI 名下的修订
    const clean = c.req.query('clean') === '1'
    const result = docxFor(docs, row.id, measureViews(c, row), { clean })
    return c.body(Buffer.from(withFonts(result.bytes, exportFontsParam(c.req.query('fonts')))), 200, {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(clean ? `${row.title}（干净稿）` : row.title)}.docx`,
      ...(result.warnings.length > 0 ? { 'X-Heurion-Warnings': encodeURIComponent(result.warnings.join('；')) } : {}),
    })
  })

  app.get('/api/docs/:id/export.pptx', c => {
    const row = owned(c)
    if (!row || row.kind !== 'deck') return c.json({ error: 'not found' }, 404)
    const result = pptxFor(docs, row.id, measureViews(c, row))
    return c.body(Buffer.from(withFonts(result.bytes, exportFontsParam(c.req.query('fonts')))), 200, {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(row.title)}.pptx`,
    })
  })

  /** deck 模型（页面渲染用）：幻灯片、形状、页面尺寸。 */
  app.get('/api/docs/:id/deck', async c => {
    const row = owned(c)
    if (!row || row.kind !== 'deck') return c.json({ error: 'not found' }, 404)
    const info = ops.deckContextInfo(row.id)
    // ph_styles：各版式占位符继承的文字样式（画布显示导入的占位符用）
    const ph_styles = Object.fromEntries(info.layouts.map(l => [l.part, l.placeholders.map(p => ({ type: p.type, idx: p.idx, style: p.style ?? {} }))]))
    const render_info = await deps.renderer.diagnose()
    const doc = docs.get(row.id)
    return c.json({ rev: docs.rev(row.id), size: info.size, layouts: info.layouts.map(l => l.name), ph_styles, doc: doc.toJSON(), visuals: info.platform ? null : deckVisuals(row.id, doc), measurements: [...measureViews(c, row).values()], comments: store.listComments(row.id).map(x => ({ id: x.id, status: x.status })), render_info })
  })

  /**
   * 导入 pptx 的显示层（convert/pptx-visuals.ts）：版式背景与装饰、主题色、组合展开。只给画布近似预览用。
   * 原始包导入后不变，解析结果按文档缓存；组合等形状按原文逐个解析（原文按形状 id 存，不随移动改变）。
   */
  const visualsCache = new Map<string, PptxVisuals | null>()
  /** 形状的显示层：原文按形状 id 存、导入后不变，按（文档, 形状, 版式）缓存。 */
  const shapeVisualsCache = new Map<string, Map<string, ShapeVisuals | null>>()
  const visualsOf = (docId: string): PptxVisuals | null => {
    if (!visualsCache.has(docId)) {
      const pkg = store.getPackage(docId)
      let v: PptxVisuals | null = null
      try { v = pkg && pkg[0] === 0x50 && pkg[1] === 0x4B ? new PptxVisuals(pkg) : null } catch { v = null }
      if (visualsCache.size >= 16) {
        const oldest = visualsCache.keys().next().value!
        visualsCache.delete(oldest)
        shapeVisualsCache.delete(oldest)
      }
      visualsCache.set(docId, v)
    }
    return visualsCache.get(docId) ?? null
  }
  const deckVisuals = (docId: string, doc: ReturnType<typeof docs.get>) => {
    const v = visualsOf(docId)
    if (!v) return null
    try {
      const deck = v.deck()
      const shapes: Record<string, ShapeVisuals> = {}
      let cache = shapeVisualsCache.get(docId)
      if (!cache) shapeVisualsCache.set(docId, cache = new Map())
      doc.forEach(slide => {
        slide.forEach(shape => {
          if (shape.type.name !== 'shape' || !shape.attrs.id) return
          // 只需要原文的：组合、连接线，以及模型里没有颜色的填充（主题色）
          const kind = shape.attrs.kind as string
          if (kind !== 'group' && kind !== 'line' && kind !== 'text' && kind !== 'shape' && kind !== 'image' && kind !== 'table') return
          const key = `${shape.attrs.id}|${slide.attrs.layout ?? ''}`
          if (!cache.has(key)) {
            const xml = store.getNodeSrc(docId, shape.attrs.id as string)
            cache.set(key, xml ? v.shape(xml, slide.attrs.part as string | null, slide.attrs.layout as string | null) : null)
          }
          const sv = cache.get(key)
          if (sv) shapes[shape.attrs.id as string] = sv
        })
      })
      // 只发这份 deck 用到的版式（模板常带上百个版式）
      const used = new Set<string>()
      doc.forEach(slide => { if (slide.attrs.layout) used.add(slide.attrs.layout as string) })
      const layouts = Object.fromEntries(Object.entries(deck.layouts).filter(([k]) => used.has(k)))
      return { layouts, slides: deck.slides, shapes }
    } catch (err) {
      console.warn('[deck visuals]', (err as Error).message)
      return null
    }
  }

  /** 原始 pptx 包里的图片（画布显示母版 / 版式装饰与组合里的图片）。 */
  app.get('/api/docs/:id/package-media', async c => {
    const row = owned(c)
    if (!row || row.kind !== 'deck') return c.json({ error: 'not found' }, 404)
    const pkg = store.getPackage(row.id)
    const path = c.req.query('path') ?? ''
    let bytes = pkg ? PptxVisuals.mediaBytes(pkg, path) : null
    if (!bytes) return c.json({ error: 'not found' }, 404)
    let ext = path.split('.').pop()!.toLowerCase()
    if (ext === 'emf' || ext === 'wmf') {
      bytes = await deps.renderer.vectorToPng(bytes, ext)
      if (!bytes) return c.json({ error: '没有可用的 LibreOffice，无法显示 emf / wmf 图片' }, 404)
      ext = 'png'
    }
    const mime = ({ png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', bmp: 'image/bmp', svg: 'image/svg+xml', webp: 'image/webp' } as Record<string, string>)[ext] ?? 'application/octet-stream'
    return c.body(new Uint8Array(bytes), 200, { 'Content-Type': mime, 'Cache-Control': 'private, max-age=86400', 'X-Content-Type-Options': 'nosniff', ...(ext === 'svg' ? { 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'" } : {}) })
  })


  /** 导入时的原始 PDF（原版视图用；只读，读权限即可）。 */
  app.get('/api/docs/:id/original.pdf', c => {
    const row = owned(c)
    const info = row ? store.getImportInfo(row.id) : null
    const bytes = row && info?.kind === 'pdf' ? store.getPackage(row.id) : null
    if (!bytes) return c.json({ error: 'not found' }, 404)
    // 由页面里的 pdf.js 读取渲染，不交给浏览器自带的 PDF 查看器打开
    return c.body(new Uint8Array(bytes), 200, { 'Content-Type': 'application/pdf', 'Cache-Control': 'private, max-age=3600', 'Content-Disposition': 'attachment', 'X-Content-Type-Options': 'nosniff' })
  })

  /** 原版视图的映射：PDF 上的词与块 id → 导入时文字、对齐、区域（导入后不变，可长缓存）。 */
  app.get('/api/docs/:id/source-map', c => {
    const row = owned(c)
    const gz = row ? store.getSourceMapGz(row.id) : null
    if (!gz) return c.json({ error: 'not found' }, 404)
    return c.body(new Uint8Array(gz), 200, { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip', 'Cache-Control': 'private, max-age=86400' })
  })

  /**
   * 给没有原版映射的 PDF 稿补生成映射（早期导入、或当时退回了兜底解析）：重新解析原文件，按文字把块对到当前文档上。
   * 只写映射（原版视图的显示数据），不改文档内容。
   */
  app.post('/api/docs/:id/source-map/rebuild', async c => {
    const row = owned(c)
    if (!row) return c.json({ error: 'not found' }, 404)
    const bytes = store.getImportInfo(row.id)?.kind === 'pdf' ? store.getPackage(row.id) : null
    if (!bytes) return c.json({ error: '这份文档不是从 PDF 导入的' }, 404)
    if (!deps.docParser) return c.json({ error: '没有配置 PDF 解析服务，无法生成原版对照' }, 503)
    let fresh: Awaited<ReturnType<typeof importPdf>>
    try {
      fresh = await importPdf(bytes, `${row.title}.pdf`, { docParser: deps.docParser })
    } catch (err) {
      if (err instanceof PdfImportError) return c.json({ error: err.message }, 422)
      throw err
    }
    if (!fresh.sourceMap) return c.json({ error: '解析服务暂时不可用（这次退回了兜底解析），请稍后再试' }, 503)
    const rebound = rebindSourceMap(docs.get(row.id), fresh.doc, fresh.sourceMap)
    if (rebound.matched === 0) return c.json({ error: '重新解析的结果与当前文档对不上，无法生成原版对照' }, 409)
    store.putSourceMap(row.id, rebound.map)
    return c.json({ ok: true, matched: rebound.matched, total: rebound.total })
  })

  /** 幻灯片的精确预览（LibreOffice 或内置 Resvg 矢量光栅化渲染，按 rev 缓存）。 */
  app.get('/api/docs/:id/slides/:index/render.png', async c => {
    const row = owned(c)
    if (!row || row.kind !== 'deck') return c.json({ error: 'not found' }, 404)
    // 画布的页序含待采纳修订的页：按 slidePreviewView 换成渲染视图里的页序（导出视图会去掉待新增的页）
    const preview = slidePreviewView(docs.get(row.id), Number(c.req.param('index')))
    if (!preview) return c.json({ error: 'slide not found' }, 404)
    try {
      const info = ops.deckContextInfo(row.id)
      const pngs = await deps.renderer.render(slideRenderKey(row.id, docs.rev(row.id), preview.view), {
        pptx: () => pptxFor(docs, row.id, measureViews(c, row), preview.doc).bytes,
        getDoc: () => preview.doc,
        size: info.size,
        getAssetBytes: id => store.getAssetBytes(id),
      })
      const png = pngs[preview.index]
      if (!png) return c.json({ error: 'slide not found' }, 404)
      return c.body(readFileSync(png), 200, { 'Content-Type': 'image/png', 'Cache-Control': 'private, max-age=3600' })
    } catch (err) {
      return c.json({ error: (err as Error).message }, 503)
    }
  })

  /** 用户编辑（P1 编辑器上线前的入口）：同一操作层，actor=user。 */
  // 幻灯片主题（画布的主题选择与颜色板用；与 MCP apply_theme 同一份定义）
  app.get('/api/deck-themes', c => c.json(Object.fromEntries(themeKeysFor(c.get('user')).map(k => [k, DECK_THEMES[k]]))))
  // 模板清单：配色、说明、每个版式的占位符与装饰（模板选择器、加页的版式预览按它画）
  app.get('/api/deck-templates', c => c.json(templateCatalog(c.get('user'))))

  app.post('/api/docs/:id/edit', async c => {
    const row = owned(c)
    if (!row) return c.json({ error: 'not found' }, 404)
    const parsed = (row.kind === 'deck' ? DeckEditBatch : EditBatch).safeParse({ ...(await c.req.json<object>()), doc_id: row.id })
    if (!parsed.success) return c.json({ code: 'validation_error', message: parsed.error.message }, 400)
    try {
      return c.json(ops.edit(parsed.data, { actor: 'user', turnId: null, user: c.get('user') }))
    } catch (err) {
      if (err instanceof OpError) return c.json(err.toJSON(), 409)
      throw err
    }
  })

  /** 批量导入参考文献（RIS / BibTeX / PubMed / EndNote XML / DOI 列表）到登记表；与 MCP import_references 同一实现。 */
  app.post('/api/docs/:id/citations/import', async c => {
    const row = owned(c)
    if (!row) return c.json({ error: 'not found' }, 404)
    const { text, style } = await c.req.json<{ text?: string; style?: 'ama' | 'apa' | 'vancouver' | 'gbt7714' }>()
    if (!text?.trim()) return c.json({ error: '没有内容' }, 400)
    if (text.length > 5_000_000) return c.json({ error: '文件太大（最多 5MB）' }, 413)
    const refs = parseReferences(text)
    if (refs.length === 0) return c.json({ error: '没有识别出文献（支持 RIS、BibTeX、PubMed、EndNote XML，或每行一个 DOI / PMID）' }, 400)
    const pubmed = deps.pubmed ?? ({ summaries: async () => [] } as unknown as PubMedClient)
    return c.json(await importReferences({ store, crossref: deps.crossref, pubmed }, row.id, refs, style ?? 'ama'))
  })

  /** 文献实时模糊检索（PubMed / OpenAlex），供引用搜索建议使用。 */
  app.get('/api/citations/search', async c => {
    const q = c.req.query('q')?.trim()
    if (!q) return c.json({ results: [] })
    const results: Article[] = []
    if (deps.pubmed) {
      try {
        const pmHits = await deps.pubmed.search(q, 6)
        results.push(...pmHits)
      } catch { /* 忽略错误 */ }
    }
    if (results.length === 0 && deps.openalex) {
      try {
        const oaHits = await deps.openalex.search(q, 6)
        results.push(...oaHits)
      } catch { /* 忽略错误 */ }
    }
    return c.json({ results })
  })

  // —— 测量原子（W4.2，measurements/service.ts；与 MCP insert_measurement / list_measurements 对应） ——

  /** 绑定一个测量（来源须已确认；以本人对来源的权限）。返回 m_id，编辑器在光标处插入 [@m:id]。 */
  app.post('/api/docs/:id/measurements', async c => {
    const row = owned(c)
    if (!row) return c.json({ error: 'not found' }, 404)
    const body = await c.req.json<{ source?: string; lesion_id?: string; source_id?: string; field?: string; unit?: string; decimals?: number }>().catch(() => ({} as Record<string, never>))
    const sourceId = String(body.source_id ?? body.lesion_id ?? '').trim()
    if (!sourceId || !body.field) return c.json({ error: '请提供 lesion_id 与 field', code: 'bad_request' }, 400)
    if (body.source && !(SOURCE_KINDS as readonly string[]).includes(body.source)) return c.json({ error: `不支持的测量来源 ${body.source}`, code: 'measurement_source_unknown' }, 400)
    try {
      const r = measurementSvc().bind(measureActor(c, row), row, { source: body.source as SourceKind | undefined, source_id: sourceId, field: String(body.field), unit: body.unit, decimals: body.decimals })
      return c.json({ m_id: r.row.id, marker: `[@m:${r.row.id}]`, view: r.view }, 201)
    } catch (err) {
      if (err instanceof MeasurementError) return c.json({ error: err.message, code: err.code, hint: err.hint ?? null }, err.status)
      return patientFailure(c, err)
    }
  })

  app.get('/api/docs/:id/measurements', c => {
    const row = owned(c)
    if (!row) return c.json({ error: 'not found' }, 404)
    const views = measureViews(c, row)
    const rows = store.listMeasurements(row.id)
    const ctxPatientId = (() => {
      try { return row.context ? (JSON.parse(row.context)?.patient_id ?? null) : null } catch { return null }
    })()
    const patientId = ctxPatientId ?? rows.find(m => m.patient_id)?.patient_id ?? null
    return c.json({
      strict: measurementSvc().strict(row.id),
      explicit_strict: store.measurementStrict(row.id),
      patient_id: patientId,
      measurements: rows.map(m => ({ ...m, view: views.get(m.id) })),
    })
  })

  /**
   * 复制为 RIS 纯文本（T2.6 / W4.5）：测量原子按请求者的权限展开为「数值 单位」，不含 markdown 记号与内部 id；
   * 所见草稿另附核对结果（定稿状态、结节与随访变化是否已变、测量是否失效），界面在复制前提示。
   */
  app.get('/api/docs/:id/ris-text', c => {
    const row = owned(c)
    if (!row || row.kind === 'deck') return c.json({ error: 'not found' }, 404)
    try {
      const svc = deps.patients ? drafts(c) : null
      if (!svc) return c.json({ ...risPlainText(docs.get(row.id), { measurements: measureViews(c, row) }), issues: [], draft: null })
      return c.json(svc.risText(measureActor(c, row), row, measureViews(c, row)), 200, { 'Cache-Control': 'private, no-store' })
    } catch (err) { return draftFailure(c, err, patientFailure) }
  })

  /**
   * 「复制为 RIS 纯文本」成功后界面报告一次（效率埋点 T2.10：写所见的结束时刻）。只记所见草稿；AI 不复制到 RIS（403）。
   * 读权限即可（研究里的只读成员也能复制）。埋点失败不影响复制本身。
   */
  app.post('/api/docs/:id/ris-copied', c => {
    const row = owned(c)
    if (!row || row.kind === 'deck') return c.json({ error: 'not found' }, 404)
    try {
      if (!deps.patients) return c.json({ recorded: false, reason: 'patient_module_off' })
      return c.json(imagingMetrics(c).recordRisCopy(me(c), row.id))
    } catch (err) { return patientFailure(c, err) }
  })

  /** 测量严格模式（禁止 AI 写入裸测量数字）：strict = true / false / null（null = 自动：有测量登记即开启）。只能由用户本人设置。 */
  app.put('/api/docs/:id/measurements/policy', async c => {
    const row = owned(c)
    if (!row) return c.json({ error: 'not found' }, 404)
    if (viaByReq.get(c.req.raw)?.via === 'ai') return c.json({ error: '测量严格模式是对 AI 的约束，只能由用户本人设置', code: 'forbidden' }, 403)
    const body = await c.req.json<{ strict?: boolean | null }>().catch(() => ({} as { strict?: boolean | null }))
    if (body.strict !== true && body.strict !== false && body.strict !== null) return c.json({ error: 'strict 须为 true、false 或 null', code: 'bad_request' }, 400)
    store.setMeasurementStrict(row.id, body.strict, c.get('user'))
    return c.json({ strict: measurementSvc().strict(row.id), explicit: store.measurementStrict(row.id) })
  })

  /** 用户按 DOI / PMID / 关键词模糊登记引用（Crossref / PubMed / OpenAlex 核实），返回 cite_id，编辑器在光标处插入引用。 */
  app.post('/api/docs/:id/citations', async c => {
    const row = owned(c)
    if (!row) return c.json({ error: 'not found' }, 404)
    const body = await c.req.json<{ doi?: string; pmid?: string; query?: string; candidates?: boolean; style?: 'ama' | 'apa' | 'vancouver' | 'gbt7714' }>().catch(() => ({} as any))
    let doi = body.doi?.trim()
    let pmid = body.pmid?.trim()
    const query = body.query?.trim()

    if (!doi && !pmid && !query) return c.json({ error: '请提供 DOI、PMID 或文献检索词 (query)' }, 400)

    // 智能识别：若在 doi 字段中输入了纯数字 PMID 或 "PMID: 123456"，自动转为 pmid
    if (doi && (/^\d{6,9}$/.test(doi) || /^pmid:?\s*\d+/i.test(doi))) {
      pmid = doi.replace(/^pmid:?\s*/i, '').trim()
      doi = undefined
    }

    let article: Article | null = null
    let queryCandidates: Article[] = []

    if (doi) {
      article = await deps.crossref.lookup(doi).catch(() => null)
      if (!article && deps.openalex) article = await deps.openalex.lookup(doi).catch(() => null)
      if (!article && deps.pubmed) {
        const pm = await deps.pubmed.pmidForDoi(doi).catch(() => null)
        if (pm) {
          const list = await deps.pubmed.summaries([pm]).catch(() => [])
          if (list.length) article = list[0] ?? null
        }
      }
    }

    if (!article && pmid && deps.pubmed) {
      const cleanPmid = pmid.replace(/^pmid:?\s*/i, '').trim()
      const list = await deps.pubmed.summaries([cleanPmid]).catch(() => [])
      if (list.length) {
        article = list[0] ?? null
        if (article?.doi) {
          const enriched = await deps.crossref.lookup(article.doi).catch(() => null)
          if (enriched) article = enriched
        }
      }
    }

    if (!article && query) {
      if (deps.pubmed) {
        const hits = await deps.pubmed.search(query, 5).catch(() => [])
        if (hits.length) {
          queryCandidates = hits
          article = hits[0] ?? null
        }
      }
      if (!article && deps.openalex) {
        const hits = await deps.openalex.search(query, 5).catch(() => [])
        if (hits.length) {
          queryCandidates = hits
          article = hits[0] ?? null
        }
      }
      if (body.candidates && queryCandidates.length > 0) {
        return c.json({ candidates: queryCandidates.map(a => ({ ...a, formatted: formatCitation(a, body.style ?? 'ama') })) }, 200)
      }
    }

    if (!article) {
      const identifier = doi ? `DOI ${normalizeDoi(doi)}` : pmid ? `PMID ${pmid}` : `检索词「${query}」`
      return c.json({ error: `未能检索或核实到该文献 (${identifier})，请检查标识符或网络连接` }, 404)
    }

    const finalDoi = article.doi ? normalizeDoi(article.doi) : (article.pmid ? `pmid:${article.pmid}` : `ref:${randomUUID().slice(0, 8)}`)
    const finalUrl = article.doi ? `https://doi.org/${article.doi}` : (article.pmid ? `https://pubmed.ncbi.nlm.nih.gov/${article.pmid}/` : null)
    const formatted = formatCitation(article, body.style ?? 'ama')
    const cite = store.upsertCitation({ doc_id: row.id, doi: finalDoi, pmid: article.pmid ?? pmid ?? null, formatted, url: finalUrl })
    let abs = article.abstract?.trim() || null
    if (!abs && (article.pmid ?? pmid) && typeof deps.pubmed?.abstract === 'function') {
      abs = (await deps.pubmed.abstract((article.pmid ?? pmid)!).catch(() => null))?.trim() || null
    }
    if (abs) {
      store.putAbstract(finalDoi, article.pmid ?? pmid ?? null, abs)
    }
    return c.json({ cite_id: cite.id, formatted: cite.formatted, doi: cite.doi, pmid: cite.pmid }, 201)
  })

  /** 核对全部论断：排一个只核对、不改正文的回合。 */
  app.post('/api/docs/:id/verify', c => {
    const row = owned(c)
    if (!row) return c.json({ error: 'not found' }, 404)
    return streamTurn(c, deps, row.id, verifyPrompt(row.id))
  })

  /** 四阶段全文深度审稿（默认启用自演化模式 heurion_evolved，直接挂载结构化审稿批注并返回全文数字核对快照）。 */
  /**
   * 深度审稿。每次都记录质量数据（docs/design/REVIEW_QUALITY.md）；?async=1 时立即返回任务 id，
   * 界面用 GET …/deep-review/jobs/:job 轮询每一步的进度，结束后取结果（AI 调用时仍同步等待）。
   */
  const reviewJobs = new Map<string, { doc_id: string; user: string; status: 'running' | 'done' | 'error'; steps: Record<string, ReviewProgress>; started_at: number; result?: unknown; error?: string }>()
  const MAX_CONCURRENT_REVIEW_JOBS_PER_USER = 2
  const MAX_CONCURRENT_REVIEW_JOBS_GLOBAL = 12
  const MAX_REVIEW_JOBS_STORED = 200
  const MAX_DEEP_REVIEW_STARTS_PER_HOUR = 6
  const reviewStartHits = new Map<string, number[]>()

  const checkAndConsumeReviewQuota = (userId: string) => {
    let userRunning = 0
    let totalRunning = 0
    for (const j of reviewJobs.values()) {
      if (j.status === 'running') {
        totalRunning++
        if (j.user === userId) userRunning++
      }
    }
    if (userRunning >= MAX_CONCURRENT_REVIEW_JOBS_PER_USER) {
      throw new DeepReviewLimitError(
        'concurrency_limited',
        `同时最多运行 ${MAX_CONCURRENT_REVIEW_JOBS_PER_USER} 个深度审稿任务，请等待当前任务完成后再试`,
      )
    }
    if (totalRunning >= MAX_CONCURRENT_REVIEW_JOBS_GLOBAL) {
      throw new DeepReviewLimitError(
        'concurrency_limited',
        '当前深度审稿队列繁忙，请稍后再试',
      )
    }
    const now = Date.now()
    const recent = (reviewStartHits.get(userId) ?? []).filter(t => now - t < 3600_000)
    if (recent.length >= MAX_DEEP_REVIEW_STARTS_PER_HOUR) {
      throw new DeepReviewLimitError(
        'rate_limited',
        `每小时最多发起 ${MAX_DEEP_REVIEW_STARTS_PER_HOUR} 次完整四阶段大模型深度审稿，请稍后再试或先用 zero-LLM 的 deep_review_audit`,
      )
    }
    recent.push(now)
    reviewStartHits.set(userId, recent)
    if (reviewStartHits.size > 1000) {
      for (const [k, ts] of reviewStartHits) {
        if (!ts.some(t => now - t < 3600_000)) reviewStartHits.delete(k)
      }
    }
  }

  const runReview = async (
    row: DocRow,
    userId: string,
    onProgress?: (p: ReviewProgress) => void,
    opts?: { mode?: DeepReviewMode; anchorComments?: boolean },
  ) => {
    docs.flush(row.id)
    const llmComplete =
      deps.reviewComplete ??
      (deps.skillTrainer as unknown as { complete?: (s: string, u: string) => Promise<string> })?.complete ??
      (deps.evolution as unknown as { complete?: (s: string, u: string) => Promise<string> })?.complete ??
      (mail as unknown as { complete?: (s: string, u: string) => Promise<string> })?.complete
    // PDF 走 poppler 兜底导入的稿件：表格结构不可靠，审稿跳过依赖表格的核查并提示用户；
    // 走 Docling 的逐表判断，只跳过不可信的表（旧数据未记录解析路径，按可靠处理）
    const imp = store.getImportInfo(row.id)
    const docling = imp?.kind === 'pdf' && imp.import_engine === 'docling'
    // 有图像模型与原版映射时，先按页面图像核对表格（只发表格区域的截图，PDF_ORIGINAL_VIEW.md §12.3）
    const mapGz = docling && deps.reviewVision ? store.getSourceMapGz(row.id) : null
    const pdf = mapGz ? store.getPackage(row.id) : null
    const { runId, result } = await trackReview(store, { docId: row.id, owner: userId, rev: () => docs.rev(row.id) }, onP => sharedClaims.deepReview(row.id, {
      mode: opts?.mode ?? 'heurion_evolved',
      owner: userId,
      anchorComments: opts?.anchorComments ?? true,
      tablesUnreliable: imp?.kind === 'pdf' && imp.import_engine === 'poppler',
      // Docling 导入的 PDF：表格由版面推断，逐表判断可信度
      assessTables: docling,
      ...(mapGz && pdf && deps.reviewVision ? { tableVision: { source: tableSourceProvider(pdf, mapGz), complete: deps.reviewVision } } : {}),
      ...(typeof llmComplete === 'function' ? { complete: llmComplete } : {}),
      onProgress: onP,
    }), onProgress)
    if (typeof llmComplete !== 'function') {
      result.warnings.push('当前未配置审稿大模型，本次仅执行了确定性算术与规则核查（跳过了第 3 阶段大模型章节审稿与全文复核）。')
    }
    // 退化检测：近几次审稿的指标明显低于近期水平时告警管理员（一小时最多一封）
    try { const msg = detectRegression(store); if (msg) void deps.alerts?.notify('review_quality', msg) } catch (err) { console.error('[review-quality]', err) }
    return {
      ok: true,
      doc_id: row.id,
      run_id: runId,
      rev: docs.rev(row.id),
      scratchpad: result.scratchpad,
      raw_candidates_count: result.stage3_raw_candidates,
      comments_created: result.stage4_deduplicated_comments,
      exempted_count: Math.max(0, result.stage3_raw_candidates - result.stage4_deduplicated_comments.length),
      active_rules: result.active_rules_applied,
      warnings: result.warnings,
      coverage: result.coverage,
    }
  }

  const startReviewJob = (
    row: DocRow,
    userId: string,
    opts?: { mode?: DeepReviewMode; anchorComments?: boolean },
  ) => {
    const now = Date.now()
    for (const [k, j] of reviewJobs) if (now - j.started_at > 3600_000 && j.status !== 'running') reviewJobs.delete(k)
    if (reviewJobs.size >= MAX_REVIEW_JOBS_STORED) {
      for (const [k, j] of reviewJobs) {
        if (j.status !== 'running') {
          reviewJobs.delete(k)
          if (reviewJobs.size < MAX_REVIEW_JOBS_STORED) break
        }
      }
    }
    if (reviewJobs.size >= MAX_REVIEW_JOBS_STORED) {
      throw new DeepReviewLimitError('concurrency_limited', '当前深度审稿队列繁忙，请稍后再试')
    }
    checkAndConsumeReviewQuota(userId)
    const jobId = `job${randomUUID().replace(/-/g, '').slice(0, 10)}`
    const job = { doc_id: row.id, user: userId, status: 'running' as 'running' | 'done' | 'error', steps: {} as Record<string, ReviewProgress>, started_at: now, result: undefined as unknown, error: undefined as string | undefined }
    reviewJobs.set(jobId, job)
    void runReview(row, userId, p => { job.steps[p.step] = p }, opts)
      .then(r => { job.result = r; job.status = 'done' })
      .catch(err => {
        console.error('[deep-review]', err)
        job.error = err instanceof DeepReviewLimitError ? err.message : '深度审稿执行失败，请稍后重试'
        job.status = 'error'
      })
    return { job_id: jobId }
  }

  const getReviewJobStatus = (docId: string, jobId: string, userId: string) => {
    const job = reviewJobs.get(jobId)
    if (!job || job.doc_id !== docId || job.user !== userId) return null
    return { status: job.status, steps: job.steps, elapsed_ms: Date.now() - job.started_at, ...(job.status === 'done' ? { result: job.result } : {}), ...(job.error ? { error: job.error } : {}) }
  }

  if (!aegisMcpDeps.deepReviewJobs) {
    aegisMcpDeps.deepReviewJobs = { start: startReviewJob, status: getReviewJobStatus }
  }

  app.post('/api/docs/:id/deep-review', async c => {
    const row = owned(c)
    if (!row) return c.json({ error: 'not found' }, 404)
    const userId = c.get('user')
    try {
      if (c.req.query('async') !== '1') {
        checkAndConsumeReviewQuota(userId)
        return c.json(await runReview(row, userId))
      }
      return c.json(startReviewJob(row, userId))
    } catch (err) {
      if (err instanceof DeepReviewLimitError) {
        return c.json({ error: err.message, code: err.code }, 429)
      }
      throw err
    }
  })

  /** 深度审稿任务的进度（界面轮询）：每一步的状态与计数，结束后带结果。 */
  app.get('/api/docs/:id/deep-review/jobs/:job', c => {
    const row = owned(c)
    const st = row ? getReviewJobStatus(row.id, c.req.param('job'), c.get('user')) : null
    if (!row || !st) return c.json({ error: 'not found' }, 404)
    return c.json(st)
  })

  /** 采纳 / 拒绝待采纳修订（group = all 表示全部）。 */
  app.post('/api/docs/:id/suggestions/:group/:action{accept|reject}', c => {
    const row = owned(c)
    if (!row) return c.json({ error: 'not found' }, 404)
    docs.flush(row.id)
    const group = c.req.param('group') === 'all' ? null : c.req.param('group')
    const accept = c.req.param('action') === 'accept'
    const next = resolveSuggestions(docs.get(row.id), group, accept)
    const event = docs.commit(row.id, next, { actor: 'user', turnId: null, user: c.get('user'), ops: [{ op: accept ? 'accept_suggestion' : 'reject_suggestion', group }] })
    return c.json({ rev: docs.rev(row.id), changes: event?.changes.length ?? 0 })
  })

  /**
   * 确认 AI 写的文字（docs/design/PROVENANCE.md 4.1）：去掉指定块（不给 node_ids = 全文）里的 AI 来源标记，
   * 确认后这些文字算人写的，AI 再改它要按人写的文字的规则来。只能由用户本人做，不给 AI。
   */
  app.post('/api/docs/:id/confirm-ai', async c => {
    const row = owned(c)
    if (!row) return c.json({ error: 'not found' }, 404)
    if (row.kind !== 'doc') return c.json({ error: '只有文档里有 AI 来源标记' }, 400)
    const body = await c.req.json<{ node_ids?: unknown }>().catch(() => ({} as { node_ids?: unknown }))
    const ids = Array.isArray(body.node_ids) ? new Set(body.node_ids.filter((x): x is string => typeof x === 'string')) : null
    docs.flush(row.id)
    const { doc: next, blocks } = confirmBlocks(docs.get(row.id), ids)
    // 以 system 落库：确认只去掉标记、不改文字，不能算「用户改过这一块」
    // （否则冲突守卫会拦下 AI 对它的后续修改，记忆信号也会误记成「用户改了 AI 写的段落」）
    if (blocks > 0) {
      docs.commit(row.id, next, { actor: 'system', turnId: null, user: c.get('user'), ops: [{ op: 'confirm_text', node_ids: ids ? [...ids] : 'all' }] })
      audit(c, 'doc.confirm_ai', { target: row.id, detail: `${blocks} 段` })
    }
    return c.json({ confirmed: blocks, rev: docs.rev(row.id), remaining: aiStats(docs.get(row.id)) })
  })

  /**
   * 来源证明（docs/design/PROVENANCE.md 6.2）：AI 未确认的文字、绑定数字的来源、引用的证据、AI 的修改回合。
   * 随稿件附带，作者或审稿人逐条核对。
   */
  app.get('/api/docs/:id/provenance', c => {
    const row = owned(c)
    if (!row) return c.json({ error: 'not found' }, 404)
    if (row.kind !== 'doc') return c.json({ error: '只有文档有来源证明' }, 400)
    docs.flush(row.id)
    return c.json(provenanceProof(store, row.id, docs.get(row.id), measureViews(c, row)))
  })

  /** AI 使用声明草稿（中 / 英）：按来源证明统计，只陈述平台记录到的事实；有未确认的 AI 文字时附提醒。 */
  app.get('/api/docs/:id/ai-disclosure', c => {
    const row = owned(c)
    if (!row) return c.json({ error: 'not found' }, 404)
    if (row.kind !== 'doc') return c.json({ error: '只有文档有 AI 使用声明' }, 400)
    docs.flush(row.id)
    const proof = provenanceProof(store, row.id, docs.get(row.id), measureViews(c, row))
    const lang = c.req.query('lang') === 'en' ? 'en' : 'zh'
    const warnings: string[] = []
    if (proof.summary.ai_unconfirmed_blocks) warnings.push(`还有 ${proof.summary.ai_unconfirmed_blocks} 段 AI 写的文字没有确认，建议投稿前逐段审阅确认。`)
    if (proof.summary.citations_no_source) warnings.push(`有 ${proof.summary.citations_no_source} 条引用在平台上没有摘要或全文，无法核对其支持的论断。`)
    return c.json({ lang, text: aiDisclosure(proof, lang), summary: proof.summary, warnings })
  })

  /** 分析结果登记（docs/design/PROVENANCE.md 4.5）：用户能看到的结果；用户本人也可以登记（人写的数字，人负责）。 */
  app.get('/api/analysis-results', c => c.json(visibleResults(store, c.get('user'), c.req.query('doc_id') || null)))
  app.post('/api/analysis-results', async c => {
    const body = await c.req.json<{ doc_id?: string; name?: string; method?: string; values?: Record<string, unknown>; code_path?: string; dataset_ids?: string[] }>().catch(() => ({} as Record<string, never>))
    if (body.doc_id) {
      const d = store.getDoc(body.doc_id)
      if (!d || d.deleted_at || !access.docRole(c.get('user'), d)) return c.json({ error: 'not found' }, 404)
    }
    const via = viaByReq.get(c.req.raw) ? 'ai' : 'user'
    try {
      return c.json(registerResult(store, { owner: c.get('user'), name: String(body.name ?? ''), method: body.method, values: body.values ?? {}, doc_id: body.doc_id ?? null, code_path: body.code_path ?? null, dataset_ids: body.dataset_ids, via }))
    } catch (err) {
      if (err instanceof ResultError) return c.json({ error: err.message, code: err.code, hint: err.hint }, 400)
      throw err
    }
  })

  /** 撤销某个 AI 回合对本文档的改动（用户在此期间的编辑保留）。 */
  // 重试一轮（失败 / 超时 / 被停止的回合）：同样的要求、同样的选项重新排队
  app.post('/api/docs/:id/turns/:turnId/retry', c => {
    const row = owned(c)
    const turn = row ? store.getTurn(c.req.param('turnId')) : undefined
    if (!row || !turn || turn.doc_id !== row.id || turn.user_id !== c.get('user')) return c.json({ error: 'not found' }, 404)
    if (turn.status === 'running') return c.json({ error: '这一轮还在执行' }, 409)
    let opts: TurnOptions = {}
    try { opts = JSON.parse(turn.opts || '{}') as TurnOptions } catch { /* 默认选项 */ }
    void turns.submit(c.get('user'), row.id, turn.message, undefined, opts)
    return c.json({ queued: true }, 202)
  })

  const revertTurnRoute = (c: Context<{ Variables: { user: string } }>) => {
    const row = owned(c)
    if (!row) return c.json({ error: 'not found' }, 404)
    const rawTurnId = c.req.param('turnId')?.trim()
    const turnId = rawTurnId && rawTurnId !== 'latest' ? rawTurnId : store.latestUnrevertedTurnForDoc(row.id)
    if (!turnId || !docs.canRevertTurn(row.id, turnId)) return c.json({ error: '这一轮已经撤销过，或没有改动可撤销' }, 409)
    const result = docs.revertTurn(row.id, turnId)
    const version = docs.snapshot(row.id, 'user', '撤销一轮 AI 修改')
    return c.json({ rev: docs.rev(row.id), reverted_turn_id: turnId, changes: result?.event?.changes.length ?? 0, skipped: result?.skipped ?? [], version })
  }
  app.post('/api/docs/:id/turns/:turnId/revert', revertTurnRoute)

  /** 用户显式保存一个版本。 */
  app.post('/api/docs/:id/save', c => {
    const row = owned(c)
    if (!row) return c.json({ error: 'not found' }, 404)
    return c.json({ version: docs.snapshot(row.id, 'user', '手动保存') })
  })

  app.post('/api/docs/:id/versions/:seq/restore', c => {
    const row = owned(c)
    if (!row) return c.json({ error: 'not found' }, 404)
    if (!viaByReq.get(c.req.raw) && turns.isBusy(c.get('user'), row.id)) return c.json({ error: 'AI 正在编辑，先取消或等待完成' }, 409)
    return c.json({ version: docs.restore(row.id, Number(c.req.param('seq'))), rev: docs.rev(row.id) })
  })

  app.get('/api/docs/:id/diff', c => {
    const row = owned(c)
    if (!row) return c.json({ error: 'not found' }, 404)
    const before = docs.versionDoc(row.id, Number(c.req.query('from')))
    const to = c.req.query('to')
    const after = to ? docs.versionDoc(row.id, Number(to)) : docs.get(row.id)
    if (!before || !after) return c.json({ error: 'version not found' }, 404)
    return c.json({ changes: diff(before, after) })
  })

  /** 文档变更推送（预览实时刷新）。 */
  app.get('/api/docs/:id/stream', c => {
    const row = owned(c)
    if (!row) return c.json({ error: 'not found' }, 404)
    return streamSSE(c, async stream => {
      let closed = false
      const queue: unknown[] = []
      let wake: (() => void) | null = null
      const push = (e: unknown) => { queue.push(e); wake?.() }
      const onCommit = (e: CommitEvent) => {
        if (e.docId === row.id) push({ type: 'commit', rev: e.rev, actor: e.actor, turn_id: e.turnId, changes: e.changes })
      }
      // 该用户的回合事件（含 @heurion 自动触发的回合）：只转发与本文档相关的
      const onTurn = (e: TurnBusEvent) => {
        if (e.userId === c.get('user') && e.docId === row.id && e.event.type !== 'reasoning') push({ type: 'turn_event', event: e.event })
      }
      const onNotice = (n: Notice) => { if (n.doc_id === row.id) push({ type: 'notice', ...n }) }
      docs.on('commit', onCommit)
      turns.events.on('event', onTurn)
      deps.postcheck.on('notice', onNotice)
      stream.onAbort(() => { closed = true; wake?.() })
      await stream.writeSSE({ data: JSON.stringify({ type: 'hello', rev: docs.rev(row.id), busy: turns.isBusy(c.get('user'), row.id) }) })
      try {
        while (!closed) {
          if (queue.length === 0) await new Promise<void>(r => { wake = r; setTimeout(r, 25_000) })
          wake = null
          const batch = queue.splice(0)
          if (batch.length === 0) await stream.writeSSE({ event: 'ping', data: '' })
          for (const e of batch) await stream.writeSSE({ data: JSON.stringify(e) })
        }
      } finally {
        docs.off('commit', onCommit)
        turns.events.off('event', onTurn)
        deps.postcheck.off('notice', onNotice)
      }
    })
  })

  // —— 评论 ——

  app.post('/api/docs/:id/comments', async c => {
    const row = owned(c)
    if (!row) return c.json({ error: 'not found' }, 404)
    const body = await c.req.json<{ node_id?: string; snippet?: string; paragraph?: number; range?: { from: number; to: number }; text?: string }>()
    if (!body.node_id || !body.text?.trim()) return c.json({ error: 'node_id 与 text 必填' }, 400)
    const comment = store.addComment({ doc_id: row.id, node_id: body.node_id, snippet: body.snippet ?? '' })
    try {
      const anchored = attachComment(docs.get(row.id), body.node_id, body.snippet ?? '', comment.id, body.paragraph, body.range)
      docs.commit(row.id, anchored.doc, { actor: 'user', turnId: null, user: c.get('user'), ops: [{ op: 'comment', thread: comment.id }] })
      store.setCommentAnchor(comment.id, body.node_id, anchored.snippet)
    } catch (err) {
      store.db.prepare('DELETE FROM comments WHERE id = ?').run(comment.id)
      if (err instanceof AnchorError) return c.json({ error: err.message }, 400)
      throw err
    }
    store.addReply(comment.id, 'user', body.text.trim())
    // @heurion：评论即指令，自动排队处理
    if (wantsAi(body.text)) void turns.submit(c.get('user'), row.id, commentPrompt(row.id, comment.id, row.kind), undefined, { commentId: comment.id })
    return c.json({ ...store.getComment(row.id, comment.id), queued: wantsAi(body.text) }, 201)
  })

  app.post('/api/docs/:id/comments/:cid/replies', async c => {
    const row = owned(c)
    if (!row || !store.getComment(row.id, c.req.param('cid'))) return c.json({ error: 'not found' }, 404)
    const { text } = await c.req.json<{ text?: string }>()
    if (!text?.trim()) return c.json({ error: 'text 必填' }, 400)
    const reply = store.addReply(c.req.param('cid'), 'user', text.trim())
    if (wantsAi(text)) void turns.submit(c.get('user'), row.id, commentPrompt(row.id, c.req.param('cid'), row.kind), undefined, { commentId: c.req.param('cid') })
    return c.json({ ...reply, queued: wantsAi(text) }, 201)
  })

  app.post('/api/docs/:id/comments/:cid/:action{resolve|reopen}', c => {
    const row = owned(c)
    if (!row) return c.json({ error: 'not found' }, 404)
    const resolve = c.req.param('action') === 'resolve'
    return c.json({ ok: store.setCommentStatus(row.id, c.req.param('cid'), resolve ? 'resolved' : 'open', resolve ? 'user' : null) })
  })

  /** 将某条论断标记为临床经验豁免并关闭关联评论。 */
  app.post('/api/docs/:id/comments/:cid/exempt-claim', async c => {
    const row = owned(c)
    if (!row) return c.json({ error: 'not found' }, 404)
    const cid = c.req.param('cid')
    const body = await c.req.json<{ rebuttal?: string; category?: string; sentence?: string; reason?: string }>().catch(() => ({} as { rebuttal?: string; category?: string; sentence?: string; reason?: string }))
    const check = store.db.prepare('SELECT claim_id FROM claim_checks WHERE doc_id = ? AND comment_id = ?').get(row.id, cid) as { claim_id: string } | undefined
    const evolution = aegisMcpDeps.claims.evolveFromReviewComment(row.id, cid, {
      owner: c.get('user'),
      rebuttalText: body.rebuttal?.trim() || '临床经验/自身研究结果豁免，无需外部文献出处。',
      issueCategory: body.category,
      sentence: body.sentence,
      reason: body.reason,
    })
    if (check) {
      store.exemptClaim(row.id, check.claim_id)
    } else {
      store.addReply(cid, 'user', `【临床经验豁免】：${body.rebuttal?.trim() || '已标记为临床经验/无需出处，豁免文献核对。'}`)
      store.setCommentStatus(row.id, cid, 'resolved', 'user')
    }
    return c.json({ ok: true, comment_id: cid, status: 'resolved', evolution })
  })

  /** 采纳 AI 论断修改建议并一键纠正正文。 */
  app.post('/api/docs/:id/comments/:cid/apply-claim-fix', async c => {
    const row = owned(c)
    if (!row) return c.json({ error: 'not found' }, 404)
    const cid = c.req.param('cid')
    const body = await c.req.json<{ replace?: string; find?: string }>().catch(() => ({} as { replace?: string; find?: string }))
    const target = store.getComment(row.id, cid)
    if (!target) return c.json({ error: 'comment not found' }, 404)

    let replace = body.replace?.trim()
    if (!replace) {
      for (const r of target.replies) {
        const m = /【建议修改(?:为)?】：([^\n]+)/.exec(r.text) || /建议修改(?:为)?：([^\n]+)/.exec(r.text)
        if (m) { replace = m[1]?.trim(); break }
      }
    }
    if (!replace) return c.json({ error: 'no replacement suggestion found' }, 400)

    const doc = docs.get(row.id)
    const marks = threadMarks(doc)
    const loc = locate(doc, target, marks)
    const nodeId = loc.node_ids[0] || target.node_id
    const find = body.find?.trim() || loc.text || target.snippet
    if (!find || !nodeId) return c.json({ error: 'anchor not found' }, 400)

    let rev = docs.rev(row.id)
    let replacedText = false
    try {
      const editRes = deps.ops.edit({
        doc_id: row.id,
        base_rev: rev,
        mode: 'apply',
        ack_comments: [cid],
        ops: [{ op: 'replace_text', id: nodeId, find, replace }],
      }, { actor: 'user', turnId: null, user: c.get('user') })
      rev = editRes.rev
      replacedText = true
    } catch {
      /* 若锚点已被改写或建议为指导性说明，仍记录采纳信号并关闭批注 */
    }

    const evolution = aegisMcpDeps.claims.evolveFromReviewComment(row.id, cid, {
      owner: c.get('user'),
      acceptedFix: true,
    })
    store.addReply(
      cid,
      'user',
      replacedText
        ? `【一键采纳修改】：已将「${find}」替换为「${replace}」`
        : `【已采纳审稿建议】：${replace}`,
    )
    store.setCommentStatus(row.id, cid, 'resolved', 'user')
    return c.json({ ok: true, comment_id: cid, replaced: { find, replace }, applied: replacedText, rev, evolution })
  })

  /** 删除评论：去掉正文里的锚点标记与线程。 */
  app.delete('/api/docs/:id/comments/:cid', c => {
    const row = owned(c)
    const cid = c.req.param('cid')
    if (!row || !store.getComment(row.id, cid)) return c.json({ error: 'not found' }, 404)
    const doc = docs.get(row.id)
    const tr = new Transform(doc)
    tr.removeMark(0, doc.content.size, doc.type.schema.marks.comment!.create({ thread: cid }))
    docs.commit(row.id, tr.doc, { actor: 'user', turnId: null, user: c.get('user'), ops: [{ op: 'delete_comment', thread: cid }] })
    store.db.prepare('DELETE FROM comments WHERE doc_id = ? AND id = ?').run(row.id, cid)
    return c.json({ ok: true })
  })

  /** 让 AI 处理这条评论（可附追问）。 */
  app.post('/api/docs/:id/comments/:cid/ask', async c => {
    const row = owned(c)
    if (!row || !store.getComment(row.id, c.req.param('cid'))) return c.json({ error: 'not found' }, 404)
    const body = await c.req.json<{ text?: string; suggest?: boolean }>().catch(() => ({} as { text?: string; suggest?: boolean }))
    if (body.text?.trim()) store.addReply(c.req.param('cid'), 'user', body.text.trim())
    return streamTurn(c, deps, row.id, commentPrompt(row.id, c.req.param('cid'), row.kind), { suggest: body.suggest !== false, commentId: c.req.param('cid') })
  })

  // —— 对话 ——

  // —— 临床研究项目、队列与数据集 ——
  registerResearchRoutes(app, {
    store,
    studies: deps.studies,
    cohort: deps.cohort,
    patients: deps.patients,
    datasets: deps.datasets,
    me,
    patientFailure,
  })

  app.post('/api/docs/:id/chat', async c => {
    const row = owned(c)
    if (!row) return c.json({ error: 'not found' }, 404)
    const { message, suggest, kb_files, datasets, patients, images, memory } = await c.req.json<{ message?: string; suggest?: boolean; kb_files?: string[]; datasets?: string[]; patients?: string[]; images?: string[]; memory?: boolean }>()
    if (!message?.trim()) return c.json({ error: 'message 必填' }, 400)
    // 对话里选中的参考资料：告诉 AI 用哪几份（只认自己的资料）
    const picked = (kb_files ?? []).slice(0, 20).map(id => store.getKbFile(id)).filter(f => f && f.owner === c.get('user'))
    const note = picked.length === 0 ? '' : `\n\n［参考资料］请依据这些资料（kb_search 用 file_ids 限定检索，kb_read 读原文）：${picked.map(f => `《${f!.name}》(file_id=${f!.id})`).join('、')}`
    // 对话里选中的数据集（只认自己的、已可用的）；研究项目里的文档自动带上这个研究的数据集
    const ctx = row.context ? JSON.parse(row.context) as { kind?: string; study_id?: string; title?: string } : null
    const studySets = ctx?.kind === 'study' && ctx.study_id && deps.studies ? (() => { try { return deps.studies!.readyDatasets(c.get('user'), ctx.study_id!).map(d => d.dataset_id) } catch { return [] } })() : []
    const sets = [...new Set([...(datasets ?? []).slice(0, 10), ...studySets])].map(id => store.getDataset(id)).filter(d => d && access.canDataset(c.get('user'), d, 'read') && d.status === 'ready')
    const snote = ctx?.kind === 'study' ? `\n\n［研究］这份文档属于研究项目「${ctx.title ?? ''}」(study_id=${ctx.study_id})，可用 study_read 看方案、数据集、已有分析。` : ''
    const dnote = sets.length === 0 ? '' : `\n\n［数据集］请用这些数据分析（dataset_describe 看变量，dataset_open 放进工作区后用 Python 分析）：${sets.map(d => `《${d!.name}》(dataset_id=${d!.id}，${d!.rows} 行 × ${d!.cols} 列)`).join('、')}`
    // 对话里带上的患者（只认自己看得到的；只给代号）
    let pnote = ''
    if (patients?.length && deps.patients) {
      try {
        const visible = new Map(deps.patients.list({ userId: c.get('user'), via: 'user' }).map(p => [p.id, p]))
        const picked = patients.slice(0, 10).map(id => visible.get(id)).filter(Boolean)
        if (picked.length) pnote = `\n\n［患者］请用 patient_read / labs_query 查看（只用代号，不要写姓名）：${picked.map(p => `${p!.code}(patient_id=${p!.id})`).join('、')}`
      } catch { /* 本机构没开患者模块 */ }
    }
    // 对话里贴的图片（自己的图片资产）：放进 AI 工作区 attachments/，AI 用 read_image 看；要插进文稿可直接用资产 id
    let inote = ''
    const pics = (images ?? []).slice(0, 8).map(id => store.getAsset(id)).filter(a => a && a.size > 0 && a.owner === c.get('user') && a.mime.startsWith('image/'))
    if (pics.length && deps.workspaceDir) {
      const ws = deps.workspaceDir(c.get('user'))
      const dir = join(ws, 'attachments')
      let dirOk = false
      try {
        if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
        chmodIfOwned(dir, 0o2777)
        dirOk = true
      } catch { /* 权限或符号链接拦截：跳过写入工作区附件 */ }
      const EXT: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/svg+xml': 'svg' }
      const files: string[] = []
      for (const a of dirOk ? pics : []) {
        if (!a) continue
        const bytes = store.getAssetBytes(a.id)
        if (!bytes || bytes.length === 0) continue
        const rel = `attachments/${a.id}.${EXT[a.mime] ?? 'png'}`
        const filePath = join(ws, rel)
        try {
          rmSync(filePath, { force: true })
          writeFileSync(filePath, bytes)
          chmodIfOwned(filePath, 0o666)
        } catch { /* 容错 */ }
        files.push(`${rel}(asset_id=${a.id})`)
      }
      if (files.length) {
        inote = `\n\n［图片附件］用户在对话中附带了 ${files.length} 张图片：${files.join('、')}。
- 请直接调用 read_image 工具查看图片内容。切勿尝试运行计算或命令行访问底层文件路径。
- 若图片属于医学影像（如超声波声像图、CT 扫描、MRI、X 线胸片、心电图、病理切片等）或临床化验单：请从专业医学/影像学视角进行深度解读（包括影像模态、解剖结构、可疑病灶、声像/密度特征、初步临床鉴别与处置建议）；若需精准 3D 容积量化与 RECIST 疗效比对，可建议用户导入「患者 -> 影像中心」进行 MONAI 3D 深度学习分析。
- 若图片需要插入文稿，直接使用 ![说明](asset:<asset_id> "图注") 并在正文中给出专业图解说明。`
      }
    }
    return streamTurn(c, deps, row.id, message.trim() + note + dnote + snote + pnote + inote, { suggest: suggest !== false, ...(memory === false ? { memory: false } : {}) })
  })

  // 任务队列：正在执行的一个 + 排队中的；可逐个取消
  app.get('/api/queue', c => c.json(turns.view(c.get('user'))))
  app.post('/api/queue/:jid/cancel', async c => {
    const ok = await turns.cancelJob(c.get('user'), c.req.param('jid'))
    return ok ? c.json({ ok: true }) : c.json({ error: '任务已结束或不存在' }, 404)
  })

  app.post('/api/cancel', async c => {
    await turns.cancel(c.get('user'))
    return c.json({ ok: true })
  })

  // —— 全局 Co-Pilot 随航助手 ——
  function getOrCreateCopilotDoc(userId: string): DocRow {
    const existing = (store as any).getCopilotDoc
      ? (store as any).getCopilotDoc(userId)
      : (store as any).db
          ?.prepare(
            "SELECT * FROM docs WHERE owner = ? AND deleted_at IS NULL AND json_extract(context, '$.kind') = 'copilot' ORDER BY created_at DESC LIMIT 1",
          )
          .get(userId)
    if (existing) return existing as DocRow

    const list = store.listDocs(userId)
    for (const d of list) {
      if (d.context && !d.deleted_at) {
        try {
          const ctx = JSON.parse(d.context) as { kind?: string }
          if (ctx.kind === 'copilot') return d
        } catch {}
      }
    }
    const row = docs.create({
      owner: userId,
      title: 'Heurion Co-Pilot 随航工作台',
      kind: 'doc',
    })
    store.setDocContext(row.id, { kind: 'copilot' })
    return store.getDoc(row.id)!
  }

  app.get('/api/copilot/status', c => {
    const user = c.get('user')
    const doc = getOrCreateCopilotDoc(user)
    const rawMessages = store.listMessages(doc.id)
    const messages = rawMessages.slice(-50).map(m => {
      let text = m.text
      if (m.role === 'user' && text.includes('用户需求：')) {
        text = text.split('用户需求：').pop()?.trim() || text
      }
      return {
        id: m.id,
        role: m.role,
        text,
        turn_id: m.turn_id,
        created_at: m.created_at,
      }
    })
    const turnsList = store.listTurns(doc.id).slice(-30).map(t => {
      const text = t.message
      const userPart = text.includes('用户需求：') ? text.split('用户需求：').pop()?.trim() : text
      return {
        id: t.id,
        user_message: userPart || t.message,
        status: t.status,
        started_at: t.started_at,
        ended_at: t.ended_at,
        error: t.error,
      }
    })
    return c.json({ doc_id: doc.id, messages, turns: turnsList, busy: deps.turns.isCopilotBusy(user) })
  })

  app.post('/api/copilot/chat', async c => {
    const user = c.get('user')
    const body = await c.req.json<{
      message?: string
      space?: string
      study_id?: string
      patient_id?: string
      doc_id?: string
      title?: string
    }>().catch(() => ({} as any))

    const message = body.message?.trim()
    if (!message) return c.json({ error: 'message 必填' }, 400)

    const copilotDoc = getOrCreateCopilotDoc(user)

    let prompt = `［Heurion 全局 Co-Pilot 随航指令］\n`
    if (body.space) prompt += `【当前所在工作区】${body.space}\n`
    if (body.study_id) {
      const st = store.getStudy(body.study_id)
      if (st) prompt += `【关联研究项目】《${st.title}》(study_id=${st.id})\n`
    }
    if (body.patient_id && deps.patients) {
      try {
        const visible = deps.patients.list({ userId: user, via: 'user' })
        const pt = visible.find(p => p.id === body.patient_id || p.code === body.patient_id)
        if (pt) prompt += `【关联患者】代号 ${pt.code} (patient_id=${pt.id})\n`
      } catch {}
    }
    if (body.doc_id) {
      const d = store.getDoc(body.doc_id)
      if (d) prompt += `【关联文档】《${d.title}》(doc_id=${d.id})\n`
    }
    prompt += `\n用户需求：${message}`

    return streamTurn(c, deps, copilotDoc.id, prompt, {
      suggest: false,
      lane: 'copilot',
      ...(body.doc_id ? { contextDocId: body.doc_id } : {}),
    })
  })

  app.post('/api/copilot/clear', c => {
    const user = c.get('user')
    const doc = getOrCreateCopilotDoc(user)
    store.clearDocTurns(doc.id)
    return c.json({ ok: true, doc_id: doc.id })
  })

  // —— 资产 ——

  // —— 图库（Unsplash）：搜索、插入幻灯片（与 MCP image_search / slide_add_photo 同一个服务） ——
  const imageFailure = (c: Context, err: unknown) => {
    if (err instanceof UnsplashError) return c.json({ error: err.message, code: err.code }, err.status)
    throw err
  }
  app.get('/api/images', c => c.json({ configured: deps.images?.configured ?? false, source: 'unsplash' }))
  app.get('/api/images/search', async c => {
    if (!deps.images?.configured) return c.json({ error: '图库未配置', code: 'unsplash_unconfigured' }, 503)
    try { return c.json(await deps.images.search(c.req.query('q') ?? '', Number(c.req.query('page') ?? 1) || 1)) } catch (err) { return imageFailure(c, err) }
  })
  app.post('/api/docs/:id/slides/:slide/photo', async c => {
    if (!deps.images?.configured) return c.json({ error: '图库未配置', code: 'unsplash_unconfigured' }, 503)
    const body = await c.req.json<{ photo_id?: string; x?: number; y?: number; w?: number }>().catch(() => ({} as { photo_id?: string }))
    if (typeof body.photo_id !== 'string') return c.json({ error: '缺少 photo_id' }, 400)
    try {
      return c.json(await deps.images.addToSlide(c.get('user'), { doc_id: c.req.param('id'), slide_id: c.req.param('slide'), photo_id: body.photo_id }, { actor: 'user', turnId: null }), 201)
    } catch (err) { return err instanceof OpError ? c.json(err.toJSON(), 409) : imageFailure(c, err) }
  })

  /** 用户在编辑器里插图：上传图片为资产（导出 docx 支持 png / jpeg / gif）。 */
  app.post('/api/docs/:id/assets', async c => {
    const row = owned(c)
    if (!row) return c.json({ error: 'not found' }, 404)
    const form = await c.req.parseBody()
    const file = form.file instanceof File ? form.file : null
    if (!file || file.size <= 0) return c.json({ error: '图片文件为空' }, 400)
    if (!['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(file.type)) return c.json({ error: '只支持 png / jpg / gif / webp 图片' }, 400)
    if (file.size > 10 * 1024 * 1024) return c.json({ error: '图片超过 10MB' }, 400)
    const bytes = new Uint8Array(await file.arrayBuffer())
    if (bytes.length === 0) return c.json({ error: '图片数据为空' }, 400)
    const asset = store.putAsset({ owner: c.get('user'), mime: file.type, name: file.name, bytes })
    return c.json({ asset_id: asset.id, name: asset.name }, 201)
  })

  app.get('/api/assets/:id/provenance', c => {
    const asset = store.getAsset(c.req.param('id'))
    if (!asset || !access.canAsset(c.get('user'), asset)) return c.json({ error: 'not found' }, 404)
    return c.json(store.getAssetProvenance(asset.id))
  })
  app.get('/api/assets/:id', async c => {
    // 带图模板的内置照片（公开授权，任何登录用户可取）
    const builtin = themePhoto(c.req.param('id'))
    if (builtin) return c.body(Buffer.from(builtin.bytes), 200, { 'Content-Type': builtin.mime, 'Cache-Control': 'public, max-age=86400' })
    // 机构院徽：只给本机构成员
    const logo = orgLogo(c.req.param('id'), c.get('user'))
    if (logo) return c.body(Buffer.from(logo.bytes), 200, { 'Content-Type': logo.mime, 'Cache-Control': 'private, no-cache' })
    const asset = store.getAsset(c.req.param('id'))
    if (!asset || asset.size <= 0 || !access.canAsset(c.get('user'), asset)) return c.json({ error: 'not found' }, 404)
    const bytes = store.getAssetBytes(asset.id)
    if (!bytes || bytes.length === 0) return c.json({ error: 'not found' }, 404)
    // 画布显示（view=1）：emf / wmf 浏览器不能显示，转成 png；下载与导出仍给原文件
    const vector = /(^|\/)(x-)?(emf|wmf)$/.exec(asset.mime)?.[3] as 'emf' | 'wmf' | undefined
    if (c.req.query('view') === '1' && vector) {
      const png = await deps.renderer.vectorToPng(bytes, vector)
      if (png) return c.body(Buffer.from(png), 200, { 'Content-Type': 'image/png', 'Cache-Control': 'private, max-age=31536000, immutable' })
    }
    return c.body(Buffer.from(bytes), 200, { 'Content-Type': asset.mime, 'Cache-Control': 'private, max-age=31536000, immutable' })
  })

  // —— AI 发起、等用户确认的高风险操作（docs/design/AI_PERMISSIONS.md）——
  // 确认 / 拒绝只接受用户本人的登录会话：进程内的 AI 调用（MCP）一律拒绝，AI 不能确认自己发起的操作
  const ACTION_TTL_MS = 24 * 3600_000
  const actionView = (a: NonNullable<ReturnType<typeof store.getPendingAction>>) => ({
    id: a.id, tool: a.tool, action: a.action, summary: a.summary, reason: a.reason, status: a.status, doc_id: a.doc_id,
    editable: a.editable ? JSON.parse(a.editable) as Record<string, string> : null, result: a.result ? JSON.parse(a.result) as unknown : null,
    created_at: a.created_at, decided_at: a.decided_at, expires_at: new Date(Date.parse(a.created_at) + ACTION_TTL_MS).toISOString(),
  })
  app.get('/api/actions', c => {
    store.expirePendingActions(ACTION_TTL_MS)
    const status = c.req.query('status')
    return c.json(store.listPendingActions(c.get('user'), status || undefined).map(actionView))
  })
  app.get('/api/actions/:aid', c => {
    store.expirePendingActions(ACTION_TTL_MS)
    const a = store.getPendingAction(c.req.param('aid'))
    if (!a || a.user_id !== c.get('user')) return c.json({ error: '没有这条待确认操作' }, 404)
    return c.json(actionView(a))
  })
  app.post('/api/actions/:aid/:decision{confirm|reject}', async c => {
    if (viaByReq.get(c.req.raw)) return c.json({ error: 'AI 不能确认或拒绝操作，只能由用户本人在界面上决定', code: 'human_only' }, 403)
    store.expirePendingActions(ACTION_TTL_MS)
    const user = c.get('user')
    const a = store.getPendingAction(c.req.param('aid'))
    if (!a || a.user_id !== user) return c.json({ error: '没有这条待确认操作' }, 404)
    if (a.status !== 'pending') return c.json({ error: a.status === 'expired' ? '已超过 24 小时，操作已过期；需要的话请让 AI 重新发起' : '这条操作已经处理过了', code: a.status }, 409)
    if (c.req.param('decision') === 'reject') {
      store.setPendingActionStatus(a.id, 'pending', 'rejected', { decided_by: user })
      audit(c, 'ai.action_reject', { detail: `${a.tool}.${a.action}：${a.summary}` })
      return c.json(actionView(store.getPendingAction(a.id)!))
    }
    // 用户可以改确认卡上的字段（例如紧急访问的理由）
    const edits = ((await c.req.json().catch(() => ({}))) as { fields?: Record<string, unknown> }).fields ?? {}
    const editable = a.editable ? Object.keys(JSON.parse(a.editable) as object) : []
    const stored = a.body ? JSON.parse(a.body) as { json?: Record<string, unknown>; bytes_b64?: string; mime?: string; form?: Record<string, string>; file?: { b64: string; name: string; mime: string } } : null
    if (stored?.json && editable.length) for (const k of editable) if (typeof edits[k] === 'string') stored.json[k] = edits[k]
    // 先占住状态，防止同一条被确认两次
    if (!store.setPendingActionStatus(a.id, 'pending', 'running', { decided_by: user, body: stored ? JSON.stringify(stored) : null })) return c.json({ error: '这条操作已经处理过了' }, 409)
    const body = !stored ? undefined
      : stored.json !== undefined ? { json: stored.json }
      : stored.bytes_b64 !== undefined ? { bytes: new Uint8Array(Buffer.from(stored.bytes_b64, 'base64')), mime: stored.mime ?? 'application/octet-stream' }
      : { form: stored.form ?? {}, ...(stored.file ? { file: { bytes: new Uint8Array(Buffer.from(stored.file.b64, 'base64')), name: stored.file.name, mime: stored.file.mime } } : {}) }
    // 修订决定卡：以用户身份采纳合作者的修订，再以 AI 身份重新提交被拦的修改（仍经全部守卫）
    if (a.action === 'accept_revision' && a.followup) {
      const followup = JSON.parse(a.followup) as RevisionFollowup
      const row = a.doc_id ? store.getDoc(a.doc_id) : undefined
      const role = row && !row.deleted_at ? access.docRole(user, row) : null
      if (!row || !role || !allows(role, 'write')) {
        store.setPendingActionStatus(a.id, 'running', 'failed', { result: JSON.stringify({ ok: false, error: '没有这篇文档的编辑权限' }), decided_by: user })
        return c.json(actionView(store.getPendingAction(a.id)!), 403)
      }
      const out = acceptRevisionAndRetry({ docs, ops: deps.ops }, user, followup)
      store.setPendingActionStatus(a.id, 'running', 'done', { result: JSON.stringify({ ok: true, ...out }), decided_by: user })
      audit(c, 'ai.action_confirm', { detail: `${a.tool}.${a.action}：${a.summary}（重新提交${out.retry.ok ? '成功' : `被拦：${out.retry.code}`}）`, status: 200 })
      return c.json(actionView(store.getPendingAction(a.id)!))
    }
    const r = await invoke(user, a.method, a.path, body, { via: 'ai-confirmed', confirmedBy: user })
    const result = { status: r.status, ok: r.ok, response: r.json ?? (r.text ? r.text.slice(0, 2000) : null) }
    store.setPendingActionStatus(a.id, 'running', r.ok ? 'done' : 'failed', { result: JSON.stringify(result), decided_by: user })
    audit(c, 'ai.action_confirm', { detail: `${a.tool}.${a.action}：${a.summary}（${r.status}）`, status: r.status })
    return c.json(actionView(store.getPendingAction(a.id)!), r.ok ? 200 : 422)
  })

  // —— 邮件工作流与日历排期 ——
  registerMailCalendarRoutes(app, {
    store,
    docs,
    mail,
    calendar,
    kb: deps.kb,
    projectOf,
    me,
    pt,
  })

  return app
}

/**
 * 对话 / 评论触发的回合。默认以 SSE 返回本回合事件（API 调用方）；`?async=1` 立即返回 202，
 * 事件经文档流（/stream）推送（页面用这种方式，自动触发的回合也走同一条路）。
 */
function streamTurn(c: Context<{ Variables: { user: string } }>, deps: ApiDeps, docId: string, message: string, opts: TurnOptions = {}) {
  const user = c.get('user')
  if (c.req.query('async')) {
    const wasBusy = opts.lane === 'copilot' ? deps.turns.isCopilotBusy(user) : deps.turns.isBusy(user, docId)
    void deps.turns.submit(user, docId, message, undefined, opts)
    const queued = wasBusy || deps.turns.queueIds(user).includes(docId)
    return c.json({ queued }, 202)
  }
  return streamSSE(c, async stream => {
    // 串行写出，结束前等全部写完
    let writes = Promise.resolve()
    const emit = (e: unknown) => { writes = writes.then(() => stream.writeSSE({ data: JSON.stringify(e) })).catch(() => {}) }
    await deps.turns.submit(user, docId, message, emit, opts)
    await writes
  })
}
