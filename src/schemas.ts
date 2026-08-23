import { z } from "zod";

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

// ── Clients ──────────────────────────────────────────────────────────────────

export const ListClientsSchema = z
  .object({
    search: z.string().optional().describe("Filter by name or business (partial match)"),
    stage: z
      .enum(["discovery", "development", "delivered"])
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
    stage: z.enum(["discovery", "development", "delivered"]).default("discovery"),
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
    stage: z.enum(["discovery", "development", "delivered"]).optional(),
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
    site: z.enum(["framestudio", "keel"]).optional().describe("Filter by site"),
    published: z.boolean().optional().describe("Filter by published status"),
    search: z.string().optional().describe("Search title/excerpt"),
    limit: LimitSchema,
    offset: OffsetSchema,
  })
  .strict();

export const GetBlogSchema = z.object({ id: IdSchema }).strict();

export const CreateBlogSchema = z
  .object({
    slug: z.string().min(1).max(200),
    title: z.string().min(1).max(300),
    excerpt: z.string().optional(),
    author: z.string().default("Lewis"),
    site: z.enum(["framestudio", "keel"]).default("framestudio"),
    tags: z.array(z.string()).default([]),
    published: z.boolean().default(false),
    coverPalette: z.string().optional(),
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
    site: z.enum(["framestudio", "keel"]).optional(),
    tags: z.array(z.string()).optional(),
    published: z.boolean().optional(),
    coverPalette: z.string().optional(),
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
    limit: LimitSchema,
    offset: OffsetSchema,
  })
  .strict();

export const CreateIncomeSchema = z
  .object({
    clientName: z.string().min(1),
    amount: z.number().min(0),
    description: z.string().min(1),
    date: z.string().describe("ISO date, e.g. 2026-08-01"),
    paymentMethod: z.enum(["M-Pesa", "Bank", "Cash"]).default("M-Pesa"),
  })
  .strict();

export const ListExpensesSchema = z
  .object({
    category: z.string().optional(),
    limit: LimitSchema,
    offset: OffsetSchema,
  })
  .strict();

export const CreateExpenseSchema = z
  .object({
    description: z.string().min(1),
    amount: z.number().min(0),
    category: z.string().default("General"),
    date: z.string().describe("ISO date"),
    paymentMethod: z.enum(["M-Pesa", "Bank", "Cash"]).default("Bank"),
  })
  .strict();

export const ListInvoicesSchema = z
  .object({
    status: z.enum(["draft", "sent", "partial", "paid"]).optional(),
    limit: LimitSchema,
    offset: OffsetSchema,
  })
  .strict();

export const CreateInvoiceSchema = z
  .object({
    clientName: z.string().min(1),
    amount: z.number().min(0),
    status: z.enum(["draft", "sent", "partial", "paid"]).default("draft"),
    issued: z.string().optional().describe("ISO date"),
    due: z.string().optional().describe("ISO date"),
    description: z.string().optional(),
  })
  .strict();

export const UpdateInvoiceSchema = z
  .object({
    id: IdSchema,
    status: z.enum(["draft", "sent", "partial", "paid"]).optional(),
    amount: z.number().min(0).optional(),
    paidAt: z.string().optional().describe("ISO date"),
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
  })
  .strict();

export const LockShopSchema = z.object({ shopId: IdSchema }).strict();

export const SetShopPlanSchema = z
  .object({
    shopId: IdSchema,
    plan: z.enum(["free", "starter", "beta", "pro"]),
  })
  .strict();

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
