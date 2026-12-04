import { formatPrice } from "./format.ts";
import type { PreparedProduct } from "./types.ts";

export const TEMPLATE_VARIABLES = [
  { key: "sku", label: "артикул" },
  { key: "sku_price", label: "цена товара" },
  { key: "sku_link", label: "ссылка на товар" },
  { key: "site_link", label: "ссылка на сайт" },
  { key: "address", label: "наш адрес" },
  { key: "timetable", label: "расписание" },
  { key: "phone_number", label: "номер телефона" },
] as const;

export type TemplateVars = Record<(typeof TEMPLATE_VARIABLES)[number]["key"], string>;

export const DEFAULT_PUBLIC_TEMPLATE =
  "Здравствуйте! Артикул изделия {{sku}}. Подробности на сайте {{site_link}} (также ссылка в шапке профиля).";

export const DEFAULT_PRIVATE_TEMPLATE = [
  "Здравствуйте! Артикул {{sku}}, цена {{sku_price}}.",
  "Карточка: {{sku_link}}",
  "Телефон: {{phone_number}}",
  "Режим: {{timetable}}",
  "Адрес: {{address}}",
].join("\n");

export const DEFAULT_DM_CLOSED_TEMPLATE =
  "К сожалению, у вас закрыт директ. Артикул изделия {{sku}} вы можете посмотреть на нашем сайте {{site_link}}";

/** Public reply posted under the comment once Direct has actually been delivered. */
export const DM_SENT_PUBLIC_NOTE = "Добрый день. Ответили в директ";

/**
 * Stored on a failed row when Direct already went out but the public note did not.
 * A later send must not deliver Direct a second time.
 */
export const DIRECT_ALREADY_SENT_MARK = "Директ уже отправлен, повторно не шлём";

export function directAlreadyDelivered(comment: { status: string; reason?: string | null }): boolean {
  return comment.status === "failed" && (comment.reason ?? "").includes(DIRECT_ALREADY_SENT_MARK);
}

/**
 * Which public comment to post for this send.
 * Direct delivered → short thread note. Direct closed → fallback template.
 * Direct not attempted → the drafted public reply.
 */
export function choosePublicReply(options: {
  publicEnabled: boolean;
  directSent: boolean;
  directClosed: boolean;
  draftedPublic: string;
  closedDirectPublic: string;
}): string {
  if (!options.publicEnabled) return "";
  if (options.directSent) return DM_SENT_PUBLIC_NOTE;
  if (options.directClosed) return options.closedDirectPublic.trim();
  return options.draftedPublic.trim();
}

export function renderTemplate(template: string, vars: Partial<TemplateVars>): string {
  return template
    .replace(/\{\{\s*([a-z_]+)\s*\}\}/gi, (_, key: string) => {
      const value = vars[key as keyof TemplateVars];
      return value == null ? "" : String(value);
    })
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const DIRECT_UTM = { utm_source: "instagram", utm_medium: "social" } as const;

/** Append Instagram campaign tags used on Direct links (idempotent). */
export function withInstagramUtm(url: string): string {
  const trimmed = url.trim();
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    if (!parsed.searchParams.has("utm_source")) {
      parsed.searchParams.set("utm_source", DIRECT_UTM.utm_source);
    }
    if (!parsed.searchParams.has("utm_medium")) {
      parsed.searchParams.set("utm_medium", DIRECT_UTM.utm_medium);
    }
    return parsed.toString();
  } catch {
    const hashIndex = trimmed.indexOf("#");
    const beforeHash = hashIndex >= 0 ? trimmed.slice(0, hashIndex) : trimmed;
    const hash = hashIndex >= 0 ? trimmed.slice(hashIndex) : "";
    if (/[?&]utm_source=/.test(beforeHash)) return trimmed;
    const sep = beforeHash.includes("?") ? "&" : "?";
    return `${beforeHash}${sep}utm_source=${DIRECT_UTM.utm_source}&utm_medium=${DIRECT_UTM.utm_medium}${hash}`;
  }
}

export function productTemplateVars(
  product: Pick<PreparedProduct, "code" | "url" | "price"> | null | undefined,
  shop: {
    siteLink: string;
    address: string;
    timetable: string;
    phone: string;
    includePrice?: boolean;
  },
  options: { forDirect?: boolean } = {},
): TemplateVars {
  const includePrice = shop.includePrice !== false;
  const price = includePrice ? formatPrice(product?.price ?? null) : null;
  const skuLink = product?.url ?? "";
  const siteLink = shop.siteLink;
  return {
    sku: product?.code ?? "",
    sku_price: price ?? "",
    sku_link: options.forDirect ? withInstagramUtm(skuLink) : skuLink,
    site_link: options.forDirect ? withInstagramUtm(siteLink) : siteLink,
    address: shop.address,
    timetable: shop.timetable,
    phone_number: shop.phone,
  };
}

/** Meta / Instagram signals that the person cannot receive a private reply right now. */
export function isDmUnavailableError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? "");
  const lower = message.toLowerCase();
  if (/\b551\b/.test(message)) return true;
  if (/2534022|2018108|1545041/.test(message)) return true;
  return (
    /isn['’]?t receiving messages/i.test(message) ||
    /isn['’]?t available right now/i.test(message) ||
    /can['’]?t receive your messages/i.test(message) ||
    /cannot be reached/i.test(message) ||
    /requested user cannot be found/i.test(message) ||
    /закрыт директ|не принимает сообщения|недоступен для сообщений/i.test(lower)
  );
}
