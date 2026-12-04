import { z } from "zod";
import { FIND_KINDS } from "./lib/kinds.js";

// ── Shared ───────────────────────────────────────────────────────────────────

export const LimitSchema = z
  .number()
  .int()
  .min(1)
  .max(200)
  .default(50)
  .describe("Max results to return");
export const OffsetSchema = z
  .number()
  .int()
  .min(0)
  .default(0)
  .describe("Results offset for pagination");
export const IdSchema = z.string().min(1).describe("Record UUID");

// ── Read surface: find / get / today ─────────────────────────────────────────

export const FindSchema = z
  .object({
    type: z.enum(FIND_KINDS).describe("What kind of record to list"),
    search: z
      .string()
      .optional()
      .describe("Free text, matched against that type's title/name fields"),
    status: z
      .union([z.string(), z.boolean()])
      .optional()
      .describe(
        "Status filter. For blog/portfolio this is published (true/false); for price, included; for notification, read"
      ),
    stage: z.string().optional().describe("Clients only: pipeline stage"),
    priority: z.string().optional().describe("Jobs or focus: high / medium / low"),
    client: z.string().optional().describe("Invoice or income: client name (partial)"),
    assignee: z.string().optional().describe("Jobs: email or name of the assignee"),
    category: z
      .string()
      .optional()
      .describe("Type-specific: link category, expense category, income service type, asset variant, announcement variant"),
    project: z.string().optional().describe("Focus: project name (partial)"),
    kind: z.string().optional().describe("Portfolio or library: project/design, or the library kind"),
    published: z.boolean().optional().describe("Blog or portfolio publish state"),
    included: z.boolean().optional().describe("Pricing: included in the published list"),
    unread: z.boolean().optional().describe("Notifications: unread only"),
    overdue: z.boolean().optional().describe("Invoice, job or focus: past its date and still open"),
    unassigned: z.boolean().optional().describe("Jobs: nobody assigned"),
    includeDrafts: z.boolean().default(false).describe("Jobs: include drafts (invisible to assignees)"),
    since: z.string().optional().describe("ISO date lower bound"),
    until: z.string().optional().describe("ISO date upper bound"),
    limit: LimitSchema,
    offset: OffsetSchema,
  })
  .strict();

export const GetRecordSchema = z
  .object({
    type: z.enum(FIND_KINDS).describe("What kind of record this is"),
    ref: z
      .string()
      .min(1)
      .describe("A uuid, JB-0007, FS-INV-0007, a slug, or an exact name/title"),
  })
  .strict();

export const TodaySchema = z
  .object({
    days: z
      .number()
      .int()
      .min(1)
      .max(60)
      .default(7)
      .describe("How far ahead the deadline window reaches"),
  })
  .strict();

// ── Clients ──────────────────────────────────────────────────────────────────

export const ListClientsSchema = z
  .object({
    search: z.string().optional().describe("Filter by name or business (partial match)"),
    stage: z
      .enum(["discovery", "design", "development", "review", "delivered"])
      .optional()
      .describe("Filter by pipeline stage"),
    limit: LimitSchema,
    offset: OffsetSchema,
  })
  .strict();

export const GetClientSchema = z.object({ id: IdSchema }).strict();

export const CreateClientSchema = z
  .object({
    name: z.string().min(1).max(200),
    business: z.string().min(1).max(200),
    email: z.string().email().optional(),
    phone: z.string().optional(),
    whatsapp: z.string().optional(),
    liveUrl: z.string().url().optional(),
    supabaseProject: z.string().optional(),
    vercelDashboard: z.string().optional(),
    githubRepo: z.string().optional(),
    projectStatus: z
      .enum(["planning", "building", "delivered", "on_retainer"])
      .default("planning"),
    invoiceStatus: z.enum(["pending", "partial", "paid"]).default("pending"),
    projectValue: z.number().min(0).default(0),
    whatWasBuilt: z.string().optional(),
    stage: z.enum(["discovery", "design", "development", "review", "delivered"]).default("discovery"),
    notes: z.string().optional(),
  })
  .strict();

export const UpdateClientSchema = z
  .object({
    id: IdSchema,
    name: z.string().min(1).optional(),
    business: z.string().min(1).optional(),
    email: z.string().optional(),
    phone: z.string().optional(),
    whatsapp: z.string().optional(),
    liveUrl: z.string().optional(),
    supabaseProject: z.string().optional(),
    vercelDashboard: z.string().optional(),
    githubRepo: z.string().optional(),
    projectStatus: z.enum(["planning", "building", "delivered", "on_retainer"]).optional(),
    invoiceStatus: z.enum(["pending", "partial", "paid"]).optional(),
    projectValue: z.number().min(0).optional(),
    whatWasBuilt: z.string().optional(),
    stage: z.enum(["discovery", "design", "development", "review", "delivered"]).optional(),
    notes: z.string().optional(),
  })
  .strict();

export const DeleteClientSchema = z.object({ id: IdSchema }).strict();

// ── Focus Items ──────────────────────────────────────────────────────────────

export const ListFocusItemsSchema = z
  .object({
    status: z.enum(["todo", "in_progress", "done"]).optional().describe("Filter by status"),
    priority: z.enum(["high", "medium", "low"]).optional().describe("Filter by priority"),
    project: z.string().optional().describe("Filter by project name"),
    limit: LimitSchema,
    offset: OffsetSchema,
  })
  .strict();

export const CreateFocusItemSchema = z
  .object({
    content: z.string().min(1).max(500),
    project: z.string().optional(),
    priority: z.enum(["high", "medium", "low"]).default("medium"),
    dueDate: z.string().optional().describe("ISO date, e.g. 2026-08-01"),
    status: z.enum(["todo", "in_progress", "done"]).default("todo"),
  })
  .strict();

export const UpdateFocusItemSchema = z
  .object({
    id: IdSchema,
    content: z.string().min(1).optional(),
    project: z.string().optional(),
    priority: z.enum(["high", "medium", "low"]).optional(),
    dueDate: z.string().optional(),
    status: z.enum(["todo", "in_progress", "done"]).optional(),
  })
  .strict();

export const DeleteFocusItemSchema = z.object({ id: IdSchema }).strict();

export const ChangeFocusStatusSchema = z
  .object({
    id: IdSchema,
    status: z.enum(["todo", "in_progress", "done"]),
  })
  .strict();

// ── Blogs ────────────────────────────────────────────────────────────────────

export const ListBlogsSchema = z
  .object({
    site: z.enum(["all", "framestudio", "keel"]).optional().describe("Filter by site"),
    published: z.boolean().optional().describe("Filter by published status"),
    search: z.string().optional().describe("Search title/excerpt"),
    limit: LimitSchema,
    offset: OffsetSchema,
  })
  .strict();

export const GetBlogSchema = z.object({ id: IdSchema }).strict();

export const CreateBlogSchema = z
  .object({
    slug: z.string().min(1).max(200).optional().describe("Auto-generated from title if omitted"),
    title: z.string().min(1).max(300),
    excerpt: z.string().optional(),
    author: z.string().default("FrameStudio"),
    site: z.enum(["all", "framestudio", "keel"]).default("all"),
    tags: z.array(z.string()).default([]),
    published: z.boolean().default(false),
    coverPalette: z.number().int().min(0).max(5).default(0).describe("Cover palette index 0-5"),
    content: z.any().optional().describe("JSON content blocks"),
  })
  .strict();

export const UpdateBlogSchema = z
  .object({
    id: IdSchema,
    slug: z.string().min(1).optional(),
    title: z.string().min(1).optional(),
    excerpt: z.string().optional(),
    author: z.string().optional(),
    site: z.enum(["all", "framestudio", "keel"]).optional(),
    tags: z.array(z.string()).optional(),
    published: z.boolean().optional(),
    coverPalette: z.number().int().min(0).max(5).optional(),
    content: z.any().optional(),
  })
  .strict();

export const DeleteBlogSchema = z.object({ id: IdSchema }).strict();

// ── Links ────────────────────────────────────────────────────────────────────

export const ListLinksSchema = z
  .object({
    category: z
      .enum(["client-sites", "products", "internal"])
      .optional()
      .describe("Filter by category"),
    favourite: z.boolean().optional(),
    search: z.string().optional().describe("Search clientName or tags"),
    limit: LimitSchema,
    offset: OffsetSchema,
  })
  .strict();

export const CreateLinkSchema = z
  .object({
    clientName: z.string().min(1),
    liveUrl: z.string().url().optional(),
    supabaseProject: z.string().optional(),
    vercelDashboard: z.string().optional(),
    githubRepo: z.string().optional(),
    notes: z.string().optional(),
    category: z.enum(["client-sites", "products", "internal"]).default("client-sites"),
    favourite: z.boolean().default(false),
    tags: z.array(z.string()).default([]),
  })
  .strict();

export const UpdateLinkSchema = z
  .object({
    id: IdSchema,
    clientName: z.string().min(1).optional(),
    liveUrl: z.string().optional(),
    supabaseProject: z.string().optional(),
    vercelDashboard: z.string().optional(),
    githubRepo: z.string().optional(),
    notes: z.string().optional(),
    category: z.enum(["client-sites", "products", "internal"]).optional(),
    favourite: z.boolean().optional(),
    tags: z.array(z.string()).optional(),
  })
  .strict();

export const DeleteLinkSchema = z.object({ id: IdSchema }).strict();

// ── Finances ─────────────────────────────────────────────────────────────────

export const ListIncomeSchema = z
  .object({
    clientName: z.string().optional().describe("Filter by client name (partial match)"),
    serviceType: z
      .enum(["Website", "Bot", "Dashboard", "SaaS", "Maintenance"])
      .optional()
      .describe("Filter by service type"),
    dateFrom: z.string().optional().describe("ISO date, inclusive lower bound on date"),
    dateTo: z.string().optional().describe("ISO date, inclusive upper bound on date"),
    limit: LimitSchema,
    offset: OffsetSchema,
  })
  .strict();

export const UpdateIncomeSchema = z
  .object({
    id: IdSchema,
    clientName: z.string().min(1).optional(),
    amount: z.number().min(0).optional(),
    description: z.string().min(1).optional(),
    date: z.string().optional().describe("ISO date, e.g. 2026-08-01"),
    paymentMethod: z.enum(["M-Pesa", "Bank", "Cash", "Card"]).optional(),
    serviceType: z.enum(["Website", "Bot", "Dashboard", "SaaS", "Maintenance"]).optional(),
  })
  .strict();

export const CreateIncomeSchema = z
  .object({
    clientName: z.string().min(1),
    amount: z.number().min(0),
    description: z.string().min(1),
    date: z.string().describe("ISO date, e.g. 2026-08-01"),
    paymentMethod: z.enum(["M-Pesa", "Bank", "Cash", "Card"]).default("M-Pesa"),
    serviceType: z
      .enum(["Website", "Bot", "Dashboard", "SaaS", "Maintenance"])
      .default("Website")
      .describe("Service type for revenue-by-service analytics"),
  })
  .strict();

export const ListExpensesSchema = z
  .object({
    category: z.string().optional(),
    dateFrom: z.string().optional().describe("ISO date, inclusive lower bound on date"),
    dateTo: z.string().optional().describe("ISO date, inclusive upper bound on date"),
    search: z.string().optional().describe("Search description (partial match)"),
    limit: LimitSchema,
    offset: OffsetSchema,
  })
  .strict();

export const UpdateExpenseSchema = z
  .object({
    id: IdSchema,
    description: z.string().min(1).optional(),
    amount: z.number().min(0).optional(),
    category: z.string().optional(),
    date: z.string().optional().describe("ISO date"),
    paymentMethod: z.enum(["M-Pesa", "Bank", "Cash", "Card"]).optional(),
  })
  .strict();

export const CreateExpenseSchema = z
  .object({
    description: z.string().min(1),
    amount: z.number().min(0),
    category: z.string().default("Hosting"),
    date: z.string().describe("ISO date"),
    paymentMethod: z.enum(["M-Pesa", "Bank", "Cash", "Card"]).default("Bank"),
  })
  .strict();

export const ListInvoicesSchema = z
  .object({
    status: z.enum(["draft", "sent", "partial", "paid", "overdue", "cancelled"]).optional(),
    clientName: z.string().optional().describe("Filter by client name (partial match)"),
    overdueOnly: z.boolean().optional().describe("Only invoices past due date and unpaid"),
    limit: LimitSchema,
    offset: OffsetSchema,
  })
  .strict();

export const GetInvoiceSchema = z.object({ id: IdSchema }).strict();

export const CreateInvoiceSchema = z
  .object({
    clientName: z.string().min(1),
    amount: z.number().min(0),
    status: z.enum(["draft", "sent", "partial", "paid", "overdue", "cancelled"]).default("draft"),
    issued: z.string().optional().describe("ISO date"),
    due: z.string().optional().describe("ISO date"),
    description: z.string().optional(),
  })
  .strict();

export const UpdateInvoiceSchema = z
  .object({
    id: IdSchema,
    status: z.enum(["draft", "sent", "partial", "paid", "overdue", "cancelled"]).optional(),
    amount: z.number().min(0).optional(),
    paidAt: z.string().optional().describe("ISO date"),
  })
  .strict();

export const RecordInvoicePaymentSchema = z
  .object({
    invoice: z.string().min(1).describe("Invoice UUID or its number, e.g. FS-INV-0007"),
    amount: z.number().positive().describe("Amount received, in KES"),
    method: z
      .string()
      .default("M-Pesa")
      .describe('How it arrived: "M-Pesa", "Bank", "Cash", "Card", "Paystack"'),
    reference: z
      .string()
      .optional()
      .describe(
        "M-Pesa/bank reference. Unique: repeating the same reference is a no-op instead of a second payment"
      ),
    paidAt: z.string().optional().describe("ISO date it arrived; defaults to now"),
  })
  .strict();

// ── Keel Shops ───────────────────────────────────────────────────────────────

export const ListKeelShopsSchema = z
  .object({
    limit: LimitSchema,
    offset: OffsetSchema,
  })
  .strict();

export const RenewShopSchema = z
  .object({
    shopId: IdSchema,
    days: z.number().int().min(1).max(365).default(30).describe("Days to extend"),
    recordPayment: z.boolean().default(false).describe(
      "Also record a subscription payment (dashboard parity: the UI auto-records on every renew)"
    ),
    amount: z.number().min(0).optional().describe(
      "Payment amount in KES; defaults to the prorated monthly plan price (lib/plans.ts, mirrors the dashboard: pro 1000 / beta 500 / starter 0)"
    ),
    method: z.string().default("M-Pesa").describe("Payment method for the recorded payment"),
  })
  .strict();

export const LockShopSchema = z.object({ shopId: IdSchema }).strict();

export const SetShopPlanSchema = z
  .object({
    shopId: IdSchema,
    plan: z.enum(["free", "starter", "beta", "pro"]),
  })
  .strict();

// ── Portfolio ───────────────────────────────────────────────────────────────

export const ListPortfolioSchema = z
  .object({
    category: z
      .enum(["Websites", "Bots", "Dashboards"])
      .optional()
      .describe("Filter by category"),
    kind: z
      .enum(["project", "design"])
      .optional()
      .describe("Filter by shelf: 'project' = whole build, 'design' = one section of a site"),
    site: z
      .enum(["all", "framestudio", "keel"])
      .optional()
      .describe("Filter by site"),
    published: z.boolean().optional().describe("Filter by published status"),
    search: z.string().optional().describe("Search title/excerpt/tags"),
    limit: LimitSchema,
    offset: OffsetSchema,
  })
  .strict();

export const GetPortfolioSchema = z.object({ id: IdSchema }).strict();

export const GetPortfolioBySlugSchema = z
  .object({ slug: z.string().min(1) })
  .strict();

export const CreatePortfolioSchema = z
  .object({
    title: z.string().min(1).max(300),
    slug: z.string().min(1).max(200).optional().describe("Auto-generated from title if omitted"),
    category: z.enum(["Websites", "Bots", "Dashboards"]).default("Websites"),
    excerpt: z.string().optional().describe("Short summary for cards"),
    date: z.string().optional().describe("ISO date, e.g. 2026-08-01"),
    tags: z.array(z.string()).default([]),
    liveUrl: z.string().url().optional(),
    site: z.enum(["all", "framestudio", "keel"]).default("all"),
    published: z.boolean().default(false),
    coverPalette: z.number().int().min(0).max(5).default(0).describe("Gradient palette index 0-5"),
    kind: z
      .enum(["project", "design"])
      .default("project")
      .describe(
        "Which shelf: 'project' = a whole build (work grid, /portfolio/<slug>), 'design' = one section of a site (design shelf, /portfolio/designs/<slug>)"
      ),
    coverFit: z
      .enum(["cover", "contain"])
      .default("cover")
      .describe("How the first screenshot fills its card. Use 'contain' for tall or very wide captures"),
    sortOrder: z.number().int().min(0).default(0),
    screenshots: z
      .array(
        z.object({
          title: z.string().optional(),
          caption: z.string().optional(),
          url: z.string().url(),
        })
      )
      .default([]),
    palette: z
      .array(
        z.object({
          name: z.string(),
          hex: z.string(),
          role: z.string().optional(),
        })
      )
      .default([]),
    fonts: z
      .array(
        z.object({
          name: z.string(),
          role: z.string().optional(),
          specimen: z.string().optional(),
        })
      )
      .default([]),
    stack: z.array(z.string()).default([]).describe("Tech stack, e.g. [\"React\",\"Supabase\"]"),
    story: z
      .array(
        z.object({
          type: z.enum(["paragraph", "heading"]),
          text: z.string(),
        })
      )
      .default([]),
  })
  .strict();

export const UpdatePortfolioSchema = z
  .object({
    id: IdSchema,
    title: z.string().min(1).optional(),
    slug: z.string().min(1).optional(),
    category: z.enum(["Websites", "Bots", "Dashboards"]).optional(),
    excerpt: z.string().optional(),
    date: z.string().optional(),
    tags: z.array(z.string()).optional(),
    liveUrl: z.string().url().optional().nullable(),
    site: z.enum(["all", "framestudio", "keel"]).optional(),
    published: z.boolean().optional(),
    coverPalette: z.number().int().min(0).max(5).optional(),
    kind: z
      .enum(["project", "design"])
      .optional()
      .describe("Which shelf: 'project' = whole build, 'design' = one section of a site"),
    coverFit: z
      .enum(["cover", "contain"])
      .optional()
      .describe("How the first screenshot fills its card"),
    sortOrder: z.number().int().min(0).optional(),
    screenshots: z
      .array(
        z.object({
          title: z.string().optional(),
          caption: z.string().optional(),
          url: z.string().url(),
        })
      )
      .optional(),
    palette: z
      .array(
        z.object({
          name: z.string(),
          hex: z.string(),
          role: z.string().optional(),
        })
      )
      .optional(),
    fonts: z
      .array(
        z.object({
          name: z.string(),
          role: z.string().optional(),
          specimen: z.string().optional(),
        })
      )
      .optional(),
    stack: z.array(z.string()).optional(),
    story: z
      .array(
        z.object({
          type: z.enum(["paragraph", "heading"]),
          text: z.string(),
        })
      )
      .optional(),
  })
  .strict();

export const DeletePortfolioSchema = z.object({ id: IdSchema }).strict();

// ── Notifications ────────────────────────────────────────────────────────────

export const ListNotificationsSchema = z
  .object({
    unreadOnly: z.boolean().default(false),
    limit: LimitSchema,
  })
  .strict();

export const MarkNotificationReadSchema = z
  .object({ id: IdSchema })
  .strict();

// ── Announcements (Keel project) ─────────────────────────────────────────────

export const AnnouncementVariantSchema = z.enum(["info", "warning", "alert", "sale", "maintenance"]);

export const ListAnnouncementsSchema = z
  .object({
    variant: AnnouncementVariantSchema.optional().describe("Filter by variant"),
    activeOnly: z.boolean().optional().describe("Only announcements currently live (started, not expired)"),
    limit: LimitSchema,
  })
  .strict();

export const CreateAnnouncementSchema = z
  .object({
    title: z.string().min(1).max(300),
    message: z.string().optional(),
    linkUrl: z.string().url().optional().nullable(),
    bgImageUrl: z.string().url().optional().nullable(),
    variant: AnnouncementVariantSchema.default("info"),
    priority: z.number().int().min(0).default(0),
    startsAt: z.string().optional().describe("ISO datetime; defaults to now"),
    expiresAt: z.string().optional().nullable().describe("ISO datetime or null for no expiry"),
    linkText: z.string().default("Learn More"),
  })
  .strict();

export const UpdateAnnouncementSchema = z
  .object({
    id: IdSchema,
    title: z.string().min(1).max(300).optional(),
    message: z.string().optional().nullable(),
    linkUrl: z.string().url().optional().nullable(),
    bgImageUrl: z.string().url().optional().nullable(),
    variant: AnnouncementVariantSchema.optional(),
    priority: z.number().int().min(0).optional(),
    startsAt: z.string().optional(),
    expiresAt: z.string().optional().nullable(),
    linkText: z.string().optional(),
  })
  .strict();

// ── Keel Docs (Keel project help-center guides) ──────────────────────────────

export const KeelDocModeSchema = z.enum(["both", "product", "service"]);

export const ListKeelDocsSchema = z
  .object({
    category: z.string().optional().describe("Filter by category, e.g. Getting started"),
    mode: KeelDocModeSchema.optional().describe("Filter by audience mode"),
    published: z.boolean().optional().describe("Filter by published status"),
    search: z.string().optional().describe("Search title/summary/category"),
    limit: LimitSchema,
  })
  .strict();

export const GetKeelDocSchema = z
  .object({
    id: z.string().min(1).optional().describe("Record UUID (provide id or slug)"),
    slug: z.string().min(1).optional().describe("URL slug (provide id or slug)"),
  })
  .strict();

export const KeelDocContentSchema = z
  .array(
    z.object({
      heading: z.string().optional(),
      paragraphs: z.array(z.string()).optional(),
      steps: z.array(z.string()).optional(),
    })
  )
  .default([])
  .describe("Sections: { heading?, paragraphs[]?, steps[]? }");

export const CreateKeelDocSchema = z
  .object({
    title: z.string().min(1).max(300),
    slug: z.string().min(1).max(200).optional().describe("Auto-generated from title if omitted"),
    category: z.string().default("Getting started"),
    summary: z.string().default(""),
    mode: KeelDocModeSchema.default("both"),
    published: z.boolean().default(false),
    content: KeelDocContentSchema,
    related: z.array(z.string()).default([]).describe("Related doc slugs"),
  })
  .strict();

export const UpdateKeelDocSchema = z
  .object({
    id: IdSchema,
    title: z.string().min(1).max(300).optional(),
    slug: z.string().min(1).max(200).optional(),
    category: z.string().optional(),
    summary: z.string().optional(),
    mode: KeelDocModeSchema.optional(),
    published: z.boolean().optional(),
    content: z
      .array(
        z.object({
          heading: z.string().optional(),
          paragraphs: z.array(z.string()).optional(),
          steps: z.array(z.string()).optional(),
        })
      )
      .optional(),
    related: z.array(z.string()).optional(),
  })
  .strict();

// ── Timers ───────────────────────────────────────────────────────────────────

export const TimerTypeSchema = z.enum(["elapsed", "stopwatch"]);

export const ListTimersSchema = z
  .object({
    running: z.boolean().optional().describe("Filter by running state"),
    limit: LimitSchema,
    offset: OffsetSchema,
  })
  .strict();

export const CreateTimerSchema = z
  .object({
    title: z.string().min(1).max(200),
    description: z.string().default(""),
    type: TimerTypeSchema.default("elapsed").describe(
      "elapsed = days-since-milestone (runs from creation), stopwatch = pausable"
    ),
  })
  .strict();

export const UpdateTimerSchema = z
  .object({
    id: IdSchema,
    title: z.string().min(1).max(200).optional(),
    description: z.string().optional(),
    type: TimerTypeSchema.optional(),
  })
  .strict();

export const ToggleTimerSchema = z.object({ id: IdSchema }).strict();
export const ResetTimerSchema = z.object({ id: IdSchema }).strict();

// ── Craftbook (personal business notebook) ───────────────────────────────────

export const ListCraftEntriesSchema = z
  .object({
    search: z.string().optional().describe("Search title (partial match)"),
    tag: z.string().optional().describe("Filter by tag"),
    pinned: z.boolean().optional().describe("Filter by pinned state"),
    limit: LimitSchema,
    offset: OffsetSchema,
  })
  .strict();

export const GetCraftEntrySchema = z.object({ id: IdSchema }).strict();

export const CreateCraftEntrySchema = z
  .object({
    content: z.string().min(1).describe("Markdown entry text"),
    title: z.string().optional().nullable().describe("Auto-derived from content if omitted"),
    tags: z.array(z.string()).default([]),
    category: z.string().default("business-journal"),
    pinned: z.boolean().default(false),
  })
  .strict();

export const UpdateCraftEntrySchema = z
  .object({
    id: IdSchema,
    content: z.string().min(1).optional(),
    title: z.string().optional().nullable(),
    tags: z.array(z.string()).optional(),
    category: z.string().optional(),
    pinned: z.boolean().optional(),
  })
  .strict();

// ── Schema diagrams ──────────────────────────────────────────────────────────

export const ListDiagramsSchema = z
  .object({
    diagramType: z.string().optional().describe("Filter by diagram_type, e.g. database/flow"),
    limit: LimitSchema,
    offset: OffsetSchema,
  })
  .strict();

export const GetDiagramSchema = z
  .object({ diagramId: z.string().min(1).describe("Natural key, e.g. framestudio-db") })
  .strict();

export const UpsertDiagramSchema = z
  .object({
    diagramId: z.string().min(1).describe("Natural key — creates or overwrites"),
    name: z.string().min(1).max(200),
    description: z
      .string()
      .optional()
      .describe("Short summary. Omit when updating to keep the stored one."),
    diagramType: z
      .enum(["architecture", "flow", "database"])
      .optional()
      .describe("Defaults to architecture on create; omit when updating to keep the stored type."),
    tables: z
      .array(z.any())
      .optional()
      .describe("Components. Each is { id, type, label, technology?, description?, notes?, x, y, width }."),
    relationships: z
      .array(z.any())
      .optional()
      .describe("Connections. Each is { id, fromTable, toTable, label?, protocol?, description?, dash? }."),
    zoom: z.number().optional().describe("Canvas zoom, 0.15–2.5. Omit to keep the stored value."),
    projectRef: z.string().optional().nullable(),
    notes: z
      .string()
      .max(50000)
      .optional()
      .describe("Markdown system document: purpose, request flow, decisions, failure paths."),
    tags: z.array(z.string()).optional().describe("Up to 12 short tags, e.g. auth, production."),
  })
  .strict();

// ── Keel activity / payments / feature visibility ────────────────────────────

export const ListKeelActivitySchema = z
  .object({
    action: z.string().optional().describe("Filter by action, e.g. renewal/payment/new_shop"),
    shop: z.string().optional().describe("Filter by shop name (partial match)"),
    limit: LimitSchema,
  })
  .strict();

export const ListSubscriptionPaymentsSchema = z
  .object({
    shopName: z.string().optional().describe("Filter by shop name (partial match)"),
    plan: z.enum(["free", "starter", "beta", "pro"]).optional(),
    limit: LimitSchema,
  })
  .strict();

export const RecordSubscriptionPaymentSchema = z
  .object({
    shopId: z.string().min(1),
    shopName: z.string().min(1),
    amount: z.number().min(0),
    plan: z.enum(["free", "starter", "beta", "pro"]).default("starter"),
    months: z.number().int().min(1).default(1),
    method: z.string().default("M-Pesa"),
    paidAt: z.string().optional().describe("ISO datetime; defaults to now"),
    notes: z.string().default(""),
  })
  .strict();

export const UnlockShopSchema = z.object({ shopId: IdSchema }).strict();

export const ListFeatureVisibilitySchema = z.object({}).strict();

export const UpdateFeatureVisibilitySchema = z
  .object({
    key: z.string().min(1).describe("Feature key, e.g. invoicing"),
    onPricing: z.boolean().optional().describe("Show on Keel pricing page"),
    onNav: z.boolean().optional().describe("Show in Keel sidebar nav"),
    locked: z.boolean().optional().describe("Grey out with a reason instead of hiding"),
    lockedReason: z.string().optional().nullable(),
  })
  .strict();

// ── Agents / leads / conversations ───────────────────────────────────────────

export const ListAgentsSchema = z.object({}).strict();

export const ListLeadsSchema = z
  .object({
    status: z.string().optional().describe("Filter by status, e.g. qualifying/qualified/closed-won"),
    limit: LimitSchema,
    offset: OffsetSchema,
  })
  .strict();

export const ListConversationsSchema = z
  .object({
    leadId: z.string().optional().describe("Filter by lead ID"),
    limit: z.number().int().min(1).max(100).default(15).describe("Max messages to return"),
  })
  .strict();

// ── Notifications extras ─────────────────────────────────────────────────────

export const MarkAllNotificationsReadSchema = z.object({}).strict();

export const CreateNotificationSchema = z
  .object({
    type: z.string().default("generic"),
    message: z.string().min(1),
    link: z.string().default("/"),
  })
  .strict();

// ── Keel content items (help videos linked to docs) ──────────────────────────

export const ListContentItemsSchema = z
  .object({
    docSlug: z.string().optional().describe("Filter by linked doc slug"),
    published: z.boolean().optional().describe("Filter by published status"),
    staleOnly: z.boolean().optional().describe("Only videos unreviewed for 90+ days (dashboard staleness rule)"),
    limit: LimitSchema,
  })
  .strict();

export const CreateContentItemSchema = z
  .object({
    docSlug: z.string().min(1).describe("Slug of the linked Keel doc"),
    youtubeUrl: z.string().min(1).describe("Bare 11-char video ID or any pasted YouTube URL (watch/shorts/embed/youtu.be)"),
    title: z.string().min(1).max(300),
    description: z.string().default(""),
    sortOrder: z.number().int().min(0).default(0),
    published: z.boolean().default(false),
  })
  .strict();

export const UpdateContentItemSchema = z
  .object({
    id: IdSchema,
    docSlug: z.string().min(1).optional(),
    youtubeUrl: z.string().min(1).optional().describe("Bare ID or pasted YouTube URL"),
    title: z.string().min(1).max(300).optional(),
    description: z.string().optional(),
    sortOrder: z.number().int().min(0).optional(),
    published: z.boolean().optional(),
    markReviewed: z.boolean().optional().describe("Stamp last_reviewed_at to now (re-confirms a stale video)"),
  })
  .strict();

// ── Keel insights (per-shop health, fees, usage, feedback) ───────────────────

export const GetShopActivitySchema = z
  .object({
    shopId: z.string().min(1).optional().describe("Single shop ID; omit for all shops"),
  })
  .strict();

export const ListChatConfigsSchema = z.object({}).strict();

export const PlatformFeeSummarySchema = z
  .object({
    days: z.number().int().min(1).max(365).default(30).describe("Lookback window in days"),
  })
  .strict();

export const PlatformUsageStatsSchema = z.object({}).strict();

export const ListFeedbackSchema = z.object({}).strict();

export const DismissalCountsSchema = z
  .object({
    announcementIds: z.array(z.string().min(1)).optional().describe("Defaults to all announcements"),
  })
  .strict();

// ── Analytics & search ───────────────────────────────────────────────────────

export const DashboardSummarySchema = z.object({}).strict();

export const SearchAllSchema = z
  .object({
    query: z.string().min(1).describe("Search text across clients, tasks, links, invoices, blogs"),
    limitPerDomain: z.number().int().min(1).max(20).default(5).describe("Max hits per domain"),
  })
  .strict();

// ── Jobs ─────────────────────────────────────────────────────────────────────

export const JobStatusSchema = z
  .enum(["draft", "assigned", "accepted", "working", "delivered", "approved", "changes", "cancelled"])
  .describe("Job lifecycle status");

export const JobPrioritySchema = z.enum(["low", "medium", "high"]);

export const CriteriaInputSchema = z.union([
  z.string().min(1),
  z
    .object({
      id: z.string().optional(),
      text: z.string().min(1),
      done: z.boolean().optional(),
    })
    .describe("A criterion, optionally already ticked"),
]);

export const ListJobsSchema = z.object({
  status: z.array(JobStatusSchema).optional().describe("Filter to these statuses"),
  assignee: z.string().optional().describe("Assignee email or name (partial name match)"),
  unassigned: z.boolean().optional().describe("Only jobs with nobody assigned"),
  priority: JobPrioritySchema.optional(),
  clientId: z.string().optional().describe("Filter by client UUID"),
  search: z.string().optional().describe("Partial title match"),
  overdue: z.boolean().optional().describe("Only open jobs past their due date"),
  includeDrafts: z.boolean().optional().describe("Drafts are owner-only and excluded by default"),
  limit: LimitSchema,
  offset: OffsetSchema,
}).strict();

export const GetJobSchema = z.object({
  job: z.string().min(1).describe("Job UUID, or a reference like JB-0007"),
}).strict();

export const CreateJobSchema = z.object({
  title: z.string().min(1).describe("The task in one line"),
  summary: z.string().optional().describe("The paragraph they read first: what it is, and what is out of scope"),
  details: z.string().optional().describe("Markdown: the what. What was asked for, the shape of the work"),
  instructions: z.string().optional().describe("Markdown: the how. Files to touch, patterns to follow, what NOT to do"),
  criteria: z.array(CriteriaInputSchema).optional().describe("Acceptance criteria the assignee ticks"),
  priority: JobPrioritySchema.optional(),
  dueDate: z.string().optional().describe("YYYY-MM-DD"),
  estimateHours: z.number().min(0).optional(),
  assignee: z.string().optional().describe("Email or name. Omit to leave it a draft"),
  clientId: z.string().optional().describe("Client UUID, if this is client work"),
  status: JobStatusSchema.optional().describe("Defaults to assigned when there is an assignee, else draft"),
}).strict();

export const UpdateJobSchema = z.object({
  job: z.string().min(1).describe("Job UUID or JB-0007"),
  title: z.string().min(1).optional(),
  summary: z.string().optional(),
  details: z.string().optional(),
  instructions: z.string().optional(),
  criteria: z.array(CriteriaInputSchema).optional().describe("Replaces the whole list"),
  priority: JobPrioritySchema.optional(),
  dueDate: z.string().nullable().optional().describe("YYYY-MM-DD, or null to clear"),
  estimateHours: z.number().min(0).nullable().optional(),
  clientId: z.string().nullable().optional(),
}).strict();

export const AssignJobSchema = z.object({
  job: z.string().min(1).describe("Job UUID or JB-0007"),
  assignee: z
    .string()
    .nullable()
    .describe("Email or name, or null to unassign. Reassigning resets an open job to 'assigned'"),
}).strict();

export const ChangeJobStatusSchema = z.object({
  job: z.string().min(1).describe("Job UUID or JB-0007"),
  status: JobStatusSchema.describe("Target status; only legal moves are offered"),
  note: z.string().optional().describe("Optional comment written to the thread in the same breath"),
}).strict();

export const AddJobCommentSchema = z.object({
  job: z.string().min(1).describe("Job UUID or JB-0007"),
  body: z.string().min(1),
  kind: z.enum(["note", "question", "decision"]).default("note").describe("A decision changes the brief"),
}).strict();

export const UpdateJobCriteriaSchema = z.object({
  job: z.string().min(1).describe("Job UUID or JB-0007"),
  // `operation`, not `action`: the tool that carries this schema already uses
  // `action` for create/update/assign/status/comment/criteria, and a second
  // `action` in the same object would be shadowed.
  operation: z.enum(["add", "tick", "untick", "remove", "replace"]),
  text: z.string().optional().describe("Criterion text (for add, or to find one by text)"),
  id: z.string().optional().describe("Criterion id, the safer way to find one"),
  items: z.array(z.string().min(1)).optional().describe("Full list of texts, for operation=replace"),
}).strict();

// ── Team access ──────────────────────────────────────────────────────────────

export const ListTeamSchema = z.object({}).strict();

export const ListRolesSchema = z.object({}).strict();

export const GrantCapabilitiesSchema = z.object({
  member: z.string().min(1).describe("Member email or name"),
  grant: z.array(z.string().min(1)).optional().describe('Capabilities to add, e.g. ["jobs:assigned"]'),
  revoke: z.array(z.string().min(1)).optional().describe("Capabilities to remove for this person only"),
}).strict();

export const SetMemberRoleSchema = z.object({
  member: z.string().min(1).describe("Member email or name"),
  role: z.string().min(1).describe("Role name, e.g. Developer, Manager, Writer"),
}).strict();

export const SetMemberStatusSchema = z.object({
  member: z.string().min(1).describe("Member email or name"),
  status: z.enum(["active", "suspended", "invited"]).describe("suspended denies every read and write immediately"),
}).strict();

export const CheckJobAccessSchema = z.object({
  member: z.string().min(1).describe("Member email or name"),
  job: z.string().min(1).describe("Job UUID or JB-0007"),
}).strict();

// ── Studio (the studio's own record) ─────────────────────────────────────────

export const ListStudioDocsSchema = z.object({
  search: z.string().optional().describe("Partial match on title, summary or body"),
  limit: LimitSchema,
  offset: OffsetSchema,
}).strict();

export const GetStudioDocSchema = z.object({
  doc: z.string().min(1).describe("Document slug or UUID"),
}).strict();

export const CreateStudioDocSchema = z.object({
  title: z.string().min(1).describe("Document title, e.g. Terms of service"),
  summary: z.string().optional().describe("One line describing what this document is for"),
  body: z.string().optional().describe("Markdown body. This is the document itself"),
  slug: z.string().optional().describe("URL-friendly key; generated from the title when omitted"),
  sortOrder: z.number().int().optional().describe("Position in the list; lower comes first"),
}).strict();

export const UpdateStudioDocSchema = z.object({
  doc: z.string().min(1).describe("Document slug or UUID"),
  title: z.string().min(1).optional(),
  summary: z.string().optional(),
  body: z.string().optional(),
  slug: z.string().optional(),
  sortOrder: z.number().int().optional(),
}).strict();

export const DeleteStudioDocSchema = z.object({
  doc: z.string().min(1).describe("Document slug or UUID"),
}).strict();

export const ListStudioAssetsSchema = z.object({
  kind: z.string().optional().describe("Filter by kind, e.g. logo, wordmark, mark"),
}).strict();

export const CreateStudioAssetSchema = z.object({
  name: z.string().min(1).describe("Asset name, e.g. FrameStudio logo"),
  kind: z.string().optional().describe("logo | wordmark | mark | other (default logo)"),
  variant: z.string().optional().describe("e.g. light, dark, mono"),
  format: z.string().optional().describe("png | svg | pdf (default png)"),
  storagePath: z
    .string()
    .optional()
    .describe("Path in the public studio-brand bucket. Store a path, never a signed URL"),
  externalUrl: z.string().optional().describe("Where the asset already lives, if not in the bucket"),
  description: z.string().optional(),
  sortOrder: z.number().int().optional(),
}).strict();

export const ListStudioLinksSchema = z.object({}).strict();

export const CreateStudioLinkSchema = z.object({
  label: z.string().min(1).describe("What the link is"),
  url: z.string().min(1).describe("Full URL"),
  description: z.string().optional(),
  kind: z.string().optional().describe("internal | client | social | external (default internal)"),
  icon: z.string().optional().describe("Icon key used by the page (default site)"),
  sortOrder: z.number().int().optional(),
}).strict();

// ── Studio Library (the shelf of finds) ──────────────────────────────────────
//
// Mirrors src/lib/library.js in the dashboard: the kinds, the statuses and the
// tag limits are `check` constraints on studio_library, so a tool that invents
// a seventh kind gets a constraint error rather than a card the filter chips
// cannot show.

export const LIBRARY_KIND_VALUES = [
  "repo",
  "library",
  "site",
  "article",
  "tool",
  "other",
] as const;

export const LIBRARY_STATUS_VALUES = ["worth", "using", "passed"] as const;

/** Tags as a comma-separated string or an array; both mean the same shelf. */
const LibraryTagsSchema = z
  .union([z.array(z.string()), z.string()])
  .optional()
  .describe(
    'Tags, e.g. ["tailwind","ui"] or "tailwind, ui". Deduped case-insensitively, capped at 8 tags of 24 chars'
  );

export const ListStudioLibrarySchema = z.object({
  kind: z.enum(LIBRARY_KIND_VALUES).optional().describe("Filter by kind"),
  status: z
    .enum(LIBRARY_STATUS_VALUES)
    .optional()
    .describe("worth = worth a look, using = in the stack, passed = tried and rejected"),
  tag: z.string().optional().describe("Only entries wearing this tag"),
  search: z.string().optional().describe("Partial match on title, summary, note or URL"),
  limit: LimitSchema,
  offset: OffsetSchema,
}).strict();

export const CreateStudioLibraryEntrySchema = z.object({
  title: z.string().min(1).describe("What it is called, e.g. Sileo"),
  url: z
    .string()
    .min(1)
    .describe("Where it lives. A bare domain is repaired to https://, an unsafe scheme is refused"),
  kind: z.enum(LIBRARY_KIND_VALUES).optional().describe("Default site"),
  status: z
    .enum(LIBRARY_STATUS_VALUES)
    .optional()
    .describe("Default worth. Use using only for something actually in the stack"),
  summary: z.string().optional().describe("One line saying what it is"),
  note: z
    .string()
    .optional()
    .describe("Why it is here: what we would use it for, what we tried, why we passed"),
  tags: LibraryTagsSchema,
  allowDuplicate: z
    .boolean()
    .optional()
    .describe(
      "Insert even when the same URL or the same title is already on the shelf. Off by default, because a second card for one find is usually a mistake"
    ),
}).strict();

export const UpdateStudioLibraryEntrySchema = z.object({
  entry: z.string().min(1).describe("Entry UUID, or its exact title"),
  title: z.string().min(1).optional(),
  url: z.string().min(1).optional(),
  kind: z.enum(LIBRARY_KIND_VALUES).optional(),
  status: z.enum(LIBRARY_STATUS_VALUES).optional(),
  summary: z.string().optional(),
  note: z.string().optional(),
  tags: LibraryTagsSchema,
}).strict();

// ── Pricing (the public price list) ──────────────────────────────────────────
//
// Mirrors src/lib/pricing.js in the dashboard. The modes, the periods and the
// figure shapes are `check` constraints on `pricing_items`, so a tool that
// invents a fifth mode gets a constraint error instead of a card the website
// cannot render.
//
// Two states matter and neither is a column:
//   `included = false`  → a draft, left out of the published list entirely
//   `updated_at > published_at` → saved, but the website still has the old list
// `list_pricing` computes both and reports them as `state`.

export const PRICE_MODE_VALUES = ["fixed", "from", "range", "custom"] as const;
export const PRICE_PERIOD_VALUES = [
  "project",
  "month",
  "year",
  "day",
  "each",
  "none",
] as const;

/** Features as an array, or one per line — both mean the same card. */
const PricingFeaturesSchema = z
  .union([z.array(z.string()), z.string()])
  .optional()
  .describe(
    'What the figure buys, one per line: ["Up to five pages","Basic SEO"] or "Up to five pages\nBasic SEO". Trimmed, blanks dropped, capped at 16'
  );

export const ListPricingSchema = z
  .object({
    category: z
      .string()
      .optional()
      .describe("Only this list, e.g. Websites, Bots, Integrations, Maintenance"),
    included: z
      .boolean()
      .optional()
      .describe("true = in the price list, false = draft. Omit for both"),
    state: z
      .enum(["live", "changed", "draft"])
      .optional()
      .describe(
        "live = the website has this figure, changed = saved but not published, draft = not in the price list at all"
      ),
    search: z
      .string()
      .optional()
      .describe("Partial match on name, summary, category, badge or a feature"),
    limit: LimitSchema,
    offset: OffsetSchema,
  })
  .strict();

export const GetPricingItemSchema = z
  .object({
    item: z.string().min(1).describe("Item UUID, or its exact name, e.g. Business"),
  })
  .strict();

export const CreatePricingItemSchema = z
  .object({
    category: z
      .string()
      .min(1)
      .max(60)
      .describe("Which list it belongs to, e.g. Websites, Bots, AI products"),
    name: z
      .string()
      .min(1)
      .max(80)
      .describe("The line the website prints, e.g. Business"),
    summary: z
      .string()
      .max(400)
      .optional()
      .describe("One line for someone deciding whether to read the features"),
    priceMode: z
      .enum(PRICE_MODE_VALUES)
      .default("fixed")
      .describe(
        "fixed | from | range | custom. `custom` carries no figure at all and prints Let's talk"
      ),
    amount: z
      .number()
      .min(0)
      .optional()
      .describe(
        "The figure in KES. Required unless priceMode is custom; omitted for a range"
      ),
    amountMax: z
      .number()
      .min(0)
      .optional()
      .describe("The ceiling. Only for priceMode `range`, and at least `amount`"),
    period: z
      .enum(PRICE_PERIOD_VALUES)
      .default("project")
      .describe(
        "What the figure buys: project | month | year | day | each | none"
      ),
    priceNote: z
      .string()
      .max(200)
      .optional()
      .describe("Small print beside the figure, e.g. 50% deposit to start"),
    features: PricingFeaturesSchema,
    badge: z
      .string()
      .max(40)
      .optional()
      .describe("Ribbon above the card, e.g. Most popular"),
    ctaLabel: z
      .string()
      .max(40)
      .optional()
      .describe("Button text; defaults to Get started"),
    featured: z
      .boolean()
      .optional()
      .describe("Highlight the card. One per list reads best"),
    included: z
      .boolean()
      .optional()
      .describe(
        "Default true. false keeps the card out of the published list entirely - a draft"
      ),
    sortOrder: z
      .number()
      .int()
      .optional()
      .describe(
        "Position, lower first. A section's place follows the lowest card in it; omitted puts it last"
      ),
    internalNote: z
      .string()
      .optional()
      .describe("Why this number is this number. Never published"),
  })
  .strict();

export const UpdatePricingItemSchema = z
  .object({
    item: z.string().min(1).describe("Item UUID, or its exact name"),
    category: z.string().min(1).max(60).optional(),
    name: z.string().min(1).max(80).optional(),
    summary: z.string().max(400).optional(),
    priceMode: z
      .enum(PRICE_MODE_VALUES)
      .optional()
      .describe("Switching to `custom` clears the figures for you"),
    amount: z
      .number()
      .min(0)
      .nullable()
      .optional()
      .describe("New figure in KES. Pass null to clear it"),
    amountMax: z
      .number()
      .min(0)
      .nullable()
      .optional()
      .describe("New ceiling, for priceMode range"),
    period: z.enum(PRICE_PERIOD_VALUES).optional(),
    priceNote: z.string().max(200).optional(),
    features: PricingFeaturesSchema,
    badge: z.string().max(40).optional(),
    ctaLabel: z.string().max(40).optional(),
    featured: z.boolean().optional(),
    included: z
      .boolean()
      .optional()
      .describe("false moves the card to Draft; publishing stops including it"),
    sortOrder: z.number().int().optional(),
    internalNote: z.string().optional(),
  })
  .strict();

export const DeletePricingItemSchema = z
  .object({
    item: z.string().min(1).describe("Item UUID, or its exact name"),
  })
  .strict();

export const PublishPricingSchema = z.object({}).strict();

export const GetPublishedPricingSchema = z.object({}).strict();

