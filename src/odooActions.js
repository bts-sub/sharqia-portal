// ===========================================================================
// odooActions.js — طبقة العمليات الموحّدة مع Odoo (نقطة الدخول: POST /api/odoo)
//   كل عملية Odoo تُعرّف هنا كـ action باسم، وتُستدعى بـ { action, params }.
//   منطق Test Mode: لو TEST_MODE مفعّل أو فشل الاتصال بأودو → ترجع fixtures.
//   ملاحظة الأمان: ctx.user يأتي من الجلسة (JWT) ويحدّد الموظف المرتبط في Odoo.
// ===========================================================================
import * as odoo from "./lib/odooClient.js";
import { waNumber } from "./lib/whatsapp.js";
import { userPerms, rankOf, isoDate } from "./lib/permissions.js";
import { isTestMode, profileGateMode, generalGateOpen } from "./lib/settings.js";
import { readAll, writeAll } from "./lib/store.js";
import { nearestLocation } from "./lib/geo.js";
// تحدّي الحيوية يُوقَّع بنفس مفتاح الجلسة — فلا يُصنَع خارجنا
import { signToken, verifyToken } from "./lib/jwt.js";
import { NATIONALITIES } from "./lib/nationalities.js";
import * as FX from "./fixtures.js";

// غلاف موحّد: يجرّب Odoo، ويسقط لبيانات الاختبار عند التفعيل اليدوي أو فشل الاتصال
//   forceLiveErrors: عمليات الكتابة الحسّاسة — لا تُخفِ الخطأ خلف fixtures.
//   emptyOnError:    بيانات يراها الموظف كحقيقة (رصيد، إجازات، تعاميم) — عند الفشل
//                    نرجع فراغًا صريحًا مع تحذير، لا أرقامًا تجريبية يصدّقها.
//                    (fixtures تبقى كاملة في وضع الاختبار — لم تُمسّ ميزة العرض التجريبي.)
async function withOdoo(liveFn, fixtureFn, { forceLiveErrors = false, emptyOnError = null } = {}) {
  if (isTestMode()) return { source: "test", data: await fixtureFn() };
  try {
    return { source: "odoo", data: await liveFn() };
  } catch (e) {
    if (forceLiveErrors) throw e;
    if (emptyOnError) {
      console.warn("⚠️ تعذّرت قراءة بيانات حقيقية من Odoo:", e.message);
      return { source: "unavailable", data: emptyOnError(), warning: e.message };
    }
    return { source: "test-fallback", data: await fixtureFn(), warning: e.message };
  }
}

// معرّف الموظف قد يصل من الواجهة بصيغة "E42" — نحوّله لرقم Odoo
// (بدونه كان domain يحمل نصًّا فلا يُرجع أودو أي إجازة أبدًا → شاشتا الإجازات فارغتان)
function toEmpId(v) {
  if (v == null || v === "") return null;
  if (typeof v === "number") return v;
  const m = String(v).match(/\d+/);
  return m ? Number(m[0]) : null;
}

// حقول hr.employee التي نقرأها ونحوّلها لشكل الواجهة
const EMP_FIELDS = ["name", "job_title", "department_id", "work_email", "work_phone", "parent_id",
  "employee_type", "work_location_id", "company_id", "image_128", "image_256"];

// حقول شاشة «ملفي الوظيفي» — أوسع من EMP_FIELDS التي تُقرأ لكل عضو فريق.
//   الأسماء مأخوذة من فحص hr.employee على أودو 19: رقم الموظف
//   registration_number لا حقل id، وتاريخ التعيين joining_date،
//   والجوال mobile_phone (كان يُقرأ work_phone وحده فيظهر فارغًا دائمًا
//   رغم وجود الرقم في أودو).
const EMP_ME_FIELDS = [...EMP_FIELDS, "job_id", "mobile_phone", "private_phone", "private_email",
  "registration_number", "barcode", "joining_date", "identification_id", "passport_id",
  "permit_no", "marital", "birthday", "primary_bank_account_id",
  // الجنسية: تحدّد أيّ رقمٍ يُعرض — الهوية للسعودي والإقامة لغيره
  "country_id",
  // تاريخ التعيين الحقيقي: joining_date في أودو هو تاريخ إنشاء السجل
  "sharqia_hire_date", "sharqia_smart_att"];

/**
 * الاسم المختصر للواجهات: الاسم الأول والأخير فقط. الاسم الكامل (رباعيًّا أو
 * خماسيًّا) يطول في الترحيب والعناوين فيُقطع، ويبقى كاملًا في المستندات.
 */
export function shortName(full) {
  const parts = String(full || "").trim().split(/\s+/).filter(Boolean);
  if (parts.length <= 2) return parts.join(" ");
  // «عبد الله» و«أبو بكر» اسمٌ واحد مكتوبٌ كلمتين
  const joiners = new Set(["عبد", "أبو", "ابو", "بن", "بنت", "آل", "ال"]);
  const first = joiners.has(parts[0]) && parts.length > 2 ? parts[0] + " " + parts[1] : parts[0];
  const n = parts.length;
  const last = joiners.has(parts[n - 2]) && n - 2 > 0 ? parts[n - 2] + " " + parts[n - 1] : parts[n - 1];
  return first === last ? first : first + " " + last;
}

// نوع التوظيف في أودو إنجليزي — يُعرض في التطبيق تحت «على رأس العمل»
const EMP_TYPE_AR = {
  employee: "موظف", worker: "عامل", student: "طالب",
  trainee: "متدرّب", contractor: "متعاقد", freelance: "مستقل",
};
const MARITAL_AR = {
  single: "أعزب/عزباء", married: "متزوج/متزوجة", cohabitant: "شريك قانوني",
  widower: "أرمل/أرملة", divorced: "مطلق/مطلقة",
};
// الوردية المفتوحة يُنبَّه عليها مرّةً واحدة لا في كل فتحةٍ للشاشة:
// شاشة الحضور تُفتح عشرات المرات، وإشعارٌ مكرَّر يُقرأ ضجيجًا فيُهمَل.
//
// ⚠️ وهذا الحارسُ في الذاكرة وحدَها لا يكفي، وقد ثبت: ٨١٣ إشعارًا
//    لوردياتٍ مفتوحة، وفي الملفّ الواحد سبعةٌ وثلاثون لحضورٍ واحد
//    (٢٦-٠٩-٢٠٢٦ ١٤:٥٣). والسبب أنّ الخريطةَ تموت مع الحاوية — وهي
//    تُعاد مع كل نشر — وتُفرَّغ كلَّها متى تجاوزت خمسَ مئة. فصار
//    الحارسُ الحقيقيُّ في القاعدة: يُسأل عنها قبل الكتابة.
const openShiftPinged = new Map();

const OPEN_SHIFT_TITLE = "وردية مفتوحة بلا انصراف";

/**
 * هل أُشعِر هذا المستخدمُ بهذه الوردية من قبل؟
 *
 * المفتاحُ (نوعُ الإشعار + الوردية): العنوانُ يحدّد النوع، ونصُّ الوقت
 * `when` يحدّد الوردية — وهو تاريخُ الحضور وساعتُه، لا يتكرّر لموظّف.
 * وهذا سؤالٌ واحدٌ للقاعدة قبل كلِّ كتابة، وثمنُه أرخص من إشعارٍ زائد.
 */
async function openShiftAlreadySent(pu, when) {
  try {
    const n = await odoo.execKw("sharqia.portal.notification", "search_count", [[
      ["portal_user_id", "=", pu],
      ["title", "=", OPEN_SHIFT_TITLE],
      ["body", "like", when],
    ]]);
    return n > 0;
  } catch (e) {
    // تعذّر السؤال: لا يُكتب. إشعارٌ ناقصٌ أهونُ من ثمانمئةِ مكرَّر.
    console.warn("⚠️ تعذّر فحصُ تكرار إشعار الوردية:", e.message);
    return true;
  }
}

/**
 * وردية بلا انصراف: تبقى مفتوحة، ويُبلَّغ بها أهلها.
 *
 * ساعاتُ يومٍ كامل تدخل الراتب، وانصرافٌ يقدّره النظام رقمٌ لم يسجّله أحد
 * ويمرّ إلى المسيَّر بلا مراجعة. فلا يُغلق النظام شيئًا: يُبلَّغ الموظف
 * والموارد البشرية لتُغلق بطلب «تصحيح انصراف» بيد إنسان يعرف الوقت.
 */
async function flagOpenShift(empId, attId, checkIn) {
  const key = `${attId}`;
  if (openShiftPinged.get(key)) return;
  openShiftPinged.set(key, true);
  if (openShiftPinged.size > 2000) openShiftPinged.clear();
  try {
    const [emp] = await odoo.searchRead("hr.employee", [["id", "=", empId]], ["name"], { limit: 1 });
    const inL = localParts(checkIn);
    const when = inL ? `${inL.date} ${showTime(checkIn) || inL.hhmm}` : checkIn;
    const body = `حضورك المسجَّل في ${when} ما زال مفتوحًا بلا بصمة انصراف. `
      + `ارفع طلب «تصحيح انصراف» بوقت انصرافك الفعلي ليُغلقه المسؤول — `
      + `ولن يُحتسب لك يومٌ كامل قبل إغلاقه.`;
    const PU = "sharqia.portal.user";
    const [me] = await odoo.searchRead(PU,
      [["employee_id", "=", empId], ["status", "=", "active"]], ["id"], { limit: 1 });
    const hrs = await odoo.searchRead(PU,
      [["role", "in", ["hr", "admin"]], ["status", "=", "active"]], ["id"], { limit: 10 });
    const mk = async (pu, title, text) => {
      if (await openShiftAlreadySent(pu, when)) return;
      return odoo.create("sharqia.portal.notification", {
        portal_user_id: pu, ntype: "system", title, body: text,
      }).catch(() => {});
    };
    if (me) await mk(me.id, OPEN_SHIFT_TITLE, body);
    for (const h of hrs) {
      await mk(h.id, OPEN_SHIFT_TITLE,
        `${emp?.name || ""}: حضور ${when} بلا بصمة انصراف — تحتاج إغلاقًا بطلب «تصحيح انصراف» قبل الرواتب.`);
    }
  } catch (e) { console.warn("⚠️ تعذّر التنبيه على الوردية المفتوحة:", e.message); }
}

// نوع الصورة يُستنتج من بايتاتها لا بالتخمين: أودو يخزّن ما رُفع كما هو
// (JPEG في الغالب)، ووسمُها png في الـ data URI وسمٌ كاذب يرفضه بعض العملاء.
function imgDataUri(b64) {
  if (!b64) return "";
  // ⚠️ صورةُ أودو المولَّدةُ تلقائيًّا ليست صورةً: SVG صغيرٌ فيه حرفٌ على
  //   خلفيّةٍ ملوّنة، يُولّده أودو لمن لا صورةَ له. وكانت تُرسَل فتُعرض —
  //   فيرى الموظفُ «A» على أخضرَ مكان صورته، وهو حرفٌ من اسمٍ آخرَ أحيانًا
  //   (اسمِ المستخدم المرتبط لا اسمِ الموظف). والتطبيقُ له بديلُه: أوّلُ
  //   حرفٍ من اسم صاحب البطاقة بطقم ألوانه. فتُردّ فارغةً ليظهر البديل.
  //   (مُثبت: الموظف ٢٣١ `image_256` طولُه ٤٢٠ بايتًا يبدأ بـ`<?xml`.)
  const h0 = String(b64).slice(0, 12);
  if (h0.startsWith("PHN2Z") || h0.startsWith("PD94bWw")) return "";
  const head = String(b64).slice(0, 12);
  const mime = head.startsWith("/9j/") ? "jpeg"
    : head.startsWith("iVBORw0") ? "png"
    : head.startsWith("UklGR") ? "webp"
    : head.startsWith("R0lGOD") ? "gif"
    // ⚠️ صورة أودو الافتراضية للموظف SVG لا JPEG («PHN2Zy…» = «<svg»،
    //   و«PD94bWw…» = «<?xml»). وسمُها jpeg يجعل المتصفّح يرفضها فتظهر
    //   أيقونةَ صورةٍ مكسورة مكان صورة الموظف.
    : (head.startsWith("PHN2Z") || head.startsWith("PD94bWw")) ? "svg+xml"
    : "jpeg";
  return `data:image/${mime};base64,${b64}`;
}

// أنواع الخطابات وحالاتها → عربي (مطابقة لـ portal_letter.py في الأدون)
const LETTER_TYPE_AR = {
  salary_def: "تعريف بالراتب", emp_def: "تعريف موظف", experience: "شهادة خبرة",
  bank: "خطاب للبنك", embassy: "خطاب للسفارة", traffic: "خطاب للمرور",
  noc: "خطاب عدم ممانعة", custom: "خطاب مخصّص",
};
const LETTER_STATE_AR = {
  draft: "مسودة", submitted: "مُرسَل", hr: "لدى الموارد البشرية", done: "صادر",
};

// نصّ مقروء من HTML المحرّر: نزع الوسوم وحده يلصق الكلمات عبر الفقرات
// («...الدوام<p>اعتباراً» → «الدوامعتباراً»)، فنحوّل نهايات الكتل إلى مسافات.
function htmlToText(html) {
  return String(html || "")
    .replace(/<\s*br\s*\/?>/gi, " ")
    .replace(/<\/(p|div|li|h[1-6]|tr)\s*>/gi, " ")
    .replace(/<[^>]*>/g, "")
    .replace(/&nbsp;/gi, " ").replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<").replace(/&gt;/gi, ">").replace(/&quot;/gi, '"')
    .replace(/\s+/g, " ")
    .trim();
}

// نص المستخدم يدخل جسم رسالة HTML في محادثة أودو — بلا تهريب يصير أي تعليق
// ثغرة حقن سكربت في واجهة أودو نفسها
const HTML_ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const escapeHtml = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => HTML_ESC[c]);

// إخفاء جزئي للأرقام الحسّاسة (هوية/آيبان) — تُعرض في شاشة «مخفية جزئياً»
function maskTail(v, keep = 4) {
  const s = String(v ?? "").trim();
  if (!s || s === "false") return "";
  return s.length > keep ? "•••• " + s.slice(-keep) : s;
}

// أدوار مستخدم التطبيق — نفس قيم sharqia.portal.user.role في أودو ونفس
// تسمياتها العربية، فلا تعرض شاشة الأدوار أدوارًا لا وجود لها ولا تُسقط دورًا
// موجودًا (كانت تعرض تسع تسميات مخترعة وتُسقط «تقنية المعلومات» كليًّا).
export const PORTAL_ROLES = ["employee", "manager", "hr", "finance", "it", "admin"];
export const ROLE_LABEL_AR = {
  employee: "موظف", manager: "مدير قسم", hr: "موارد بشرية",
  finance: "مسؤول مالي", it: "تقنية المعلومات", admin: "مدير النظام",
};

// سجل sharqia.portal.user → الشكل الذي ترسمه شاشة «إدارة المستخدمين»
function mapPortalUser(r) {
  if (!r) return null;
  const suspended = r.status === "suspended";
  return {
    id: r.id,
    name: r.name || "",
    login: r.login || "",
    roleKey: r.role || "employee",
    role: ROLE_LABEL_AR[r.role] || r.role || "",
    status: suspended ? "موقوف" : "فعال",
    empNo: r.employee_id?.[0] ? String(r.employee_id[0]) : "",
    employeeName: r.employee_id?.[1] || "",
    odooEmployeeId: r.employee_id?.[0] || null,
    dept: r.department_id?.[1] || "",
    branch: "",
    lastLogin: r.last_login || "—",
    backendId: r.backend_id || "",
  };
}

// ---------------------------------------------------------------------------
// تفاصيل الطلب: جمعها من الحمولة، وتحويلها لحقول Odoo
//   التطبيق يرسل تفاصيل كل خدمة بمفاتيح مختلفة (نوع الإجازة، من/إلى، المبلغ…)
//   مرة في المستوى الأعلى ومرة داخل extra. نجمع الاثنين حتى لا تضيع تفاصيل مع
//   أي نسخة من الواجهة، ثم نعيّن ما نعرفه على أعمدة مخصّصة ونحفظ الباقي JSON.
//   ⚠️ هذه المرادفات مطابقة لـ EXTRA_ALIASES في الأدون (models/portal_request.py)
//   حتى تُقرأ التفاصيل بنفس الشكل من الطرفين.
// ---------------------------------------------------------------------------
const DETAIL_ALIASES = {
  sub_type: ["subType", "sub_type", "leaveType", "assetType", "letterType", "certType", "trainingType", "complaintType"],
  date_from: ["from", "dateFrom", "startDate", "date", "needDate", "changeDate", "birthDate"],
  date_to: ["to", "dateTo", "endDate", "returnDate", "expiry"],
  days: ["days", "duration_days", "numDays"],
  amount: ["amount", "salary", "value"],
  quantity: ["quantity", "copies", "qty"],
  purpose: ["purpose", "to_entity", "toEntity", "delivery", "destination", "lang"],
  reason: ["reason", "notes", "note"],
};

// مفاتيح الحمولة التي ليست تفاصيل (رأس الطلب أو حقول تحكّم في الواجهة)
const CONTROL_KEYS = new Set([
  "service", "category", "title", "desc", "description", "priority", "confidential",
  "extra", "attachments", "idempotencyKey", "ack",
  "id", "odooId", "status", "state", "flow", "stageIndex", "audit", "at", "emp", "employee",
  // المستفيد ليس تفصيلًا من تفاصيل الطلب بل هو صاحبه — يُعيَّن على employee_id
  "beneficiaryId", "beneficiaryName", "onBehalf",
  // التوقيع صورةٌ بـ base64 يرسلها التطبيق مع الطلب. ليس تفصيلًا من تفاصيله،
  // وتخزينُه في extra_json يُخرجه في شاشة الطلب سطرًا من حروفٍ لا تُقرأ.
  "signature", "sig", "signatureData", "empSignature",
]);

const isEmpty = (v) =>
  v === null || v === undefined || v === "" ||
  (Array.isArray(v) && v.length === 0) ||
  (typeof v === "object" && !Array.isArray(v) && Object.keys(v).length === 0);

// كل ما أرسله التطبيق كتفاصيل: المستوى الأعلى + extra (extra له الأولوية)
function collectDetails(params = {}) {
  const out = {};
  const put = (k, v) => { if (!isEmpty(v)) out[k] = v; };
  for (const [k, v] of Object.entries(params)) if (!CONTROL_KEYS.has(k)) put(k, v);
  const ex = params.extra;
  if (ex && typeof ex === "object" && !Array.isArray(ex)) for (const [k, v] of Object.entries(ex)) put(k, v);
  // أسماء المرفقات تُحفظ ضمن التفاصيل حتى تظهر في Odoo حتى لو لم تُرفع الملفات
  const names = (params.attachments || []).map((a) => a?.name || a?.fileName).filter(Boolean);
  if (names.length) out.attachmentNames = names;
  return out;
}

const toNum = (v) => { const n = parseFloat(v); return Number.isNaN(n) ? null : n; };
// تاريخ فقط (YYYY-MM-DD). قيم الوقت مثل "09:00" ليست تواريخ → تبقى في extra_json
const toDate = (v) => {
  if (typeof v !== "string" && typeof v !== "number") return null;
  const s = String(v).trim();
  if (!/^\d{4}-\d{2}-\d{2}/.test(s)) return null;
  const d = new Date(s.slice(0, 10));
  return Number.isNaN(d.getTime()) ? null : s.slice(0, 10);
};

// تعيين التفاصيل على أعمدة sharqia.portal.request
function mapDetailFields(details) {
  const vals = {};
  const pick = (keys) => { for (const k of keys) if (!isEmpty(details[k])) return details[k]; return null; };
  // للتاريخ/الرقم: خذ أول مرادف **يصلح** فعلًا، لا أول مرادف موجود.
  // (استئذان بالساعات يرسل from="09:00" وdate="2026-09-03" — لولا هذا لضاع التاريخ)
  const pickBy = (keys, conv) => {
    for (const k of keys) {
      if (isEmpty(details[k])) continue;
      const v = conv(details[k]);
      if (v !== null) return v;
    }
    return null;
  };
  const subType = pick(DETAIL_ALIASES.sub_type);
  const dateFrom = pickBy(DETAIL_ALIASES.date_from, toDate);
  const dateTo = pickBy(DETAIL_ALIASES.date_to, toDate);
  const days = pickBy(DETAIL_ALIASES.days, toNum);
  const amount = pickBy(DETAIL_ALIASES.amount, toNum);
  const quantity = pickBy(DETAIL_ALIASES.quantity, toNum);
  const purpose = pick(DETAIL_ALIASES.purpose);
  const reason = pick(DETAIL_ALIASES.reason);
  if (subType != null) vals.sub_type = String(subType);
  if (dateFrom) vals.date_from = dateFrom;
  if (dateTo) vals.date_to = dateTo;
  if (amount != null) vals.amount = amount;
  if (quantity != null) vals.quantity = quantity;
  if (purpose != null) vals.purpose = String(purpose);
  if (reason != null) vals.reason = String(reason);
  if (days != null) vals.days = days;
  else if (dateFrom && dateTo) {
    const diff = Math.round((new Date(dateTo) - new Date(dateFrom)) / 86400000) + 1;
    if (diff > 0) vals.days = diff;
  }
  return vals;
}

// تسميات عربية لملخّص التفاصيل (تُستخدم عند تعذّر كتابة الأعمدة المخصّصة)
const DETAIL_LABELS = {
  leaveType: "نوع الإجازة", from: "من", to: "إلى", days: "عدد الأيام", assetType: "نوع العهدة",
  quantity: "الكمية", needDate: "تاريخ الاحتياج", duration: "مدة العهدة", returnDate: "تاريخ الإرجاع",
  to_entity: "الجهة الموجّه إليها", purpose: "الغرض", lang: "اللغة", inc: "يتضمّن الراتب",
  incSalary: "يتضمّن الراتب", copies: "عدد النسخ", delivery: "طريقة الاستلام", letterType: "نوع الخطاب",
  date: "التاريخ", time: "الوقت", amount: "المبلغ", months: "عدد أشهر السداد", reason: "السبب",
  notes: "ملاحظات", new: "القيمة الجديدة", confirm: "تأكيد القيمة", expiry: "تاريخ الانتهاء",
  changeDate: "تاريخ التغيير", bankName: "اسم البنك", name: "الاسم", birthDate: "تاريخ الميلاد",
  gender: "الجنس", babyId: "رقم الهوية", items: "العناصر", attachmentNames: "المرفقات",
  leaveTypeId: "معرّف نوع الإجازة", productId: "معرّف المنتج",
  beneficiaryId: "المستفيد", onBehalf: "بالنيابة عن الموظف", requester: "مقدّم الطلب",
  originalLeave: "الإجازة الأصلية", changeType: "نوع التعديل",
};

// التفاصيل المخزَّنة في أعمدة الطلب → شكل جاهز للعرض في التطبيق
const DETAIL_COLUMN_LABELS = {
  sub_type: "النوع", date_from: "من تاريخ", date_to: "إلى تاريخ", days: "عدد الأيام",
  amount: "المبلغ", quantity: "الكمية", purpose: "الغرض / الجهة", reason: "السبب",
};
function pickDetailValues(rec = {}) {
  const out = [];
  for (const [key, label] of Object.entries(DETAIL_COLUMN_LABELS)) {
    const v = rec[key];
    if (isEmpty(v) || v === false || v === 0) continue;
    out.push({ key, label, value: String(v) });
  }
  return out;
}

function detailsSummary(details) {
  const lines = [];
  for (const [k, v] of Object.entries(details)) {
    if (isEmpty(v)) continue;
    const shown = typeof v === "boolean" ? (v ? "نعم" : "لا")
      : Array.isArray(v) && v.every((x) => typeof x !== "object") ? v.join("، ")
        : (typeof v === "object" ? JSON.stringify(v, null, 1) : String(v));
    lines.push(`• ${DETAIL_LABELS[k] || k}: ${shown}`);
  }
  return lines.join("\n");
}

// أسماء حقول الطلب في Odoo — نقرأها مرة ونخزّنها، حتى لا نرسل حقلًا غير موجود
// (لو لم يُرقَّ الأدون بعد، يُنشأ الطلب بالتفاصيل داخل extra_json + الوصف بدل أن يفشل)
const REQUEST_BASE_FIELDS = ["employee_id", "category", "service", "title", "description", "priority", "confidential", "extra_json"];
let reqFieldsCache = { at: 0, names: null };

// الحقول التي نقرأها للطلب — مفلترة على ما يوجد فعلًا في الموديل
const REQUEST_READ_BASE = ["name", "employee_id", "category", "service", "title", "description",
  "priority", "confidential", "state", "current_stage", "create_date",
  // المرفقات ومقدّم الطلب: بدونهما لا يرى المدير ما أرفقه الموظف ولا يعرف
  // من قدّم الطلب حين يُقدَّم نيابةً عن غيره
  "attachment_ids", "requested_by",
  // المرافقون: بهم تبدأ مهمّة العمل بمرحلة موافقتهم — فيُقرأ المسار صحيحًا
  "companion_ids",
  // مرجع السجل المُنشأ عند الاعتماد — به يعرف التطبيق أن نتيجة هذا الطلب
  // خطابٌ فيعرض زر تنزيله. بدونه لا يصل المرجع للواجهة إطلاقًا.
  "odoo_ref_model", "odoo_ref_id",
  // ⚠️ رقم المرحلة من أودو لا يُشتقّ من اسمها: مسار المخالصة يمرّ بالموارد
  // البشرية مرّتين، فاشتقاقُه بـ indexOf يعطي الأولى دائمًا — فيرتدّ الشريط
  // بعد إقرار الموظف إلى أوّل الطريق وتبدو الدورة قد استُؤنفت.
  "stage_index"];
const REQUEST_READ_DETAILS = ["sub_type", "date_from", "date_to", "days", "amount", "quantity",
  "purpose", "reason", "extra_json"];

async function requestReadFields() {
  const known = await requestFieldNames();
  const all = [...REQUEST_READ_BASE, ...REQUEST_READ_DETAILS];
  return known ? all.filter((f) => known.has(f)) : REQUEST_READ_BASE.filter((f) => f !== "current_stage");
}

// سجل Odoo → شكل يفهمه التطبيق (extra جاهزة + تفاصيل معنونة)
//   ⚠️ empId ضروري: شاشة «طلباتي» تفلتر بـ (request.empId === employee.id)
//   وصيغة معرّف الموظف في التطبيق هي "E"+رقم أودو (انظر mapEmployee).
//   بدونه تظهر الشاشة فارغة تمامًا مهما كان عدد الطلبات.
// ---------------------------------------------------------------------------
// البلاغ السري: الهوية تُحجب عمّن يعتمده.
//   الغرض من البلاغ السري أن يُقال ما لا يُقال باسم — فإبقاء اسم المُبلِّغ
//   ظاهرًا لمن يستقبل البلاغ يُبطله من أصله. الهوية تبقى محفوظة في سجلّ أودو
//   لمن يملك صلاحيةَ السجلّ نفسِه عند حاجة تحقيق، ولا تخرج إلى التطبيق لأحد
//   سوى صاحبها. والحجب هنا — عند تشكيل الرد — لا في الواجهة: ما لا يُرسَل
//   لا يُكشف بفتح أدوات المتصفّح.
// ---------------------------------------------------------------------------
const CONFIDENTIAL_MASK = "بلاغ سري — الهوية محجوبة";
function maskConfidential(out, viewerEmpKey) {
  if (!out?.confidential) return out;
  if (viewerEmpKey && out.empId && out.empId === viewerEmpKey) return out;
  return {
    ...out,
    empId: "", empName: CONFIDENTIAL_MASK, employee_id: false,
    requestedBy: "", requested_by: "", beneficiaryName: "",
  };
}


// ---------------------------------------------------------------------------
// البلاغُ السريّ: إلى واحدٍ لا إلى بابٍ مفتوح
//
// ⚠️ كان البلاغُ السريُّ يمضي في مسار «الشكاوى» (hr → done)، فيقع في صندوق
//   وارِدِ **كلِّ** من يحمل دور الموارد البشرية أو المالية أو التقنية
//   أو الإدارة. والهويةُ محجوبةٌ نعم (maskConfidential)، لكنّ البلاغَ نفسَه
//   مقروءٌ للجميع — ومن شكا من زميلٍ في الموارد البشرية شكا إليه.
//   فصار له مُستقبِلٌ واحد، ويصله بالبريد أيضًا فلا ينتظر فتحَ التطبيق.
//
// ⚠️ ومن هو: يُقرأ من `ir.config_parameter` بالمفتاح
//   `sharqia_portal.confidential_to` — قيمتُه تسجيلُ دخولٍ أو بريد. وإن لم
//   يُضبط فمديرُ الموارد البشرية النشط (دور `hrm`). ولا يُكتب اسمٌ في
//   الكود: من يستقبل البلاغاتِ قرارُ إدارةٍ يتبدّل، وكتابتُه هنا تجعل
//   تبديلَه نشرًا.
// ---------------------------------------------------------------------------
const CONF_PARAM = "sharqia_portal.confidential_to";
let CONF_TO = { at: 0, val: null };

/** @returns {Promise<{puId:number, empId:number, email:string, name:string}|null>} */
async function confidentialRecipient() {
  if (CONF_TO.val && Date.now() - CONF_TO.at < 600000) return CONF_TO.val;
  let val = null;
  try {
    const want = String(await odoo.execKw("ir.config_parameter", "get_param",
      [CONF_PARAM]) || "").trim();
    const PU = "sharqia.portal.user";
    let rows = [];
    if (want) {
      rows = await odoo.searchRead(PU,
        [["login", "=ilike", want], ["status", "=", "active"]],
        ["id", "login", "name", "employee_id"], { limit: 1 });
    }
    if (!rows.length) {
      rows = await odoo.searchRead(PU,
        [["role", "=", "hrm"], ["status", "=", "active"]],
        ["id", "login", "name", "employee_id"], { limit: 1 });
    }
    if (rows.length) {
      const pu = rows[0];
      const empId = Array.isArray(pu.employee_id) ? pu.employee_id[0] : 0;
      let email = want.includes("@") && !rows.length ? want : "";
      if (!email && empId) {
        const [emp] = await odoo.searchRead("hr.employee", [["id", "=", empId]],
          ["work_email"], { limit: 1 });
        email = String(emp?.work_email || "").trim();
      }
      if (!email && String(pu.login || "").includes("@")) email = pu.login;
      val = { puId: pu.id, empId, email, name: pu.name || pu.login || "" };
    } else if (want.includes("@")) {
      val = { puId: 0, empId: 0, email: want, name: want };
    }
  } catch (e) {
    console.warn("⚠️ تعذّر تحديد مُستقبِل البلاغ السري:", e.message);
    return CONF_TO.val;     // آخرُ معروفٍ أفضلُ من لا شيء
  }
  CONF_TO = { at: Date.now(), val };
  return val;
}

/** هل صاحبُ الجلسة هو مُستقبِلُ البلاغات السريّة؟ */
async function isConfidentialReader(user) {
  const to = await confidentialRecipient();
  if (!to) return false;
  const empId = toEmpId(user?.odooEmployeeId);
  if (to.empId && empId && to.empId === empId) return true;
  const login = String(user?.login || "").toLowerCase();
  return !!login && login === String(to.email || "").toLowerCase();
}

/**
 * يُبلَّغ المُستقبِلُ وحدَه: إشعارٌ في التطبيق وبريدٌ من أودو.
 * ⚠️ ولا يُكتب في البريد اسمُ المُبلِّغ ولا رقمُه الوظيفي: البلاغُ سريٌّ،
 *   والبريدُ يمرّ بخوادمَ وصناديقَ لا نضمنها. فيه رقمُ الطلب ومكانُه
 *   في التطبيق، ومن أراد التفاصيلَ فتحها هناك.
 */
async function notifyConfidential(reqId, reqName, service) {
  const to = await confidentialRecipient();
  if (!to) { console.warn("⚠️ بلاغٌ سريٌّ بلا مُستقبِلٍ مضبوط:", reqName); return; }
  const title = "بلاغ سري جديد";
  const body = `وصل بلاغٌ سريٌّ جديد — ${service || "بلاغ"} رقم ${reqName}. `
    + "افتحه من «الطلبات» في التطبيق. والهويةُ محجوبةٌ في العرض، "
    + "ولا يصل هذا البلاغُ أحدًا غيرَك.";
  if (to.puId) {
    await odoo.create("sharqia.portal.notification", {
      portal_user_id: to.puId, ntype: "system", title, body,
    }).catch((e) => console.warn("⚠️ تعذّر إشعارُ مُستقبِل البلاغ:", e.message));
  }
  if (to.email) {
    await odoo.create("mail.mail", {
      subject: `[بوابة الموظفين] ${title} — ${reqName}`,
      email_to: to.email,
      body_html: `<p dir="rtl">${body}</p>`,
      auto_delete: false,
    }).then((mid) => odoo.execKw("mail.mail", "send", [[mid]]))
      .catch((e) => console.warn("⚠️ تعذّر بريدُ البلاغ السري:", e.message));
  }
}


// روابط مستندات الطلبات — تُحسَب هنا لا في المتصفّح.
//
// المتصفّح لا يعرف إن كان للطلب خطابٌ صادر ولا إن كان سجلّ إجازته لا يزال
// قائمًا، فكان الزرّ يظهر لطلبٍ لا مستند له فيُفضي إلى خطأ. وزرٌّ يُخيّب
// أسوأ من زرٍّ غائب. فالخادم — وهو من يملك الجواب — يُرسله معه: خطابٌ
// مرتبطٌ بالطلب (وفيه المخالصة) أوّلًا، ثم نموذج الإجازة أو محضر العهدة إن
// كان سجلُّهما قائمًا، ثم أوّل مرفق. فإن لم يكن شيء فسلسلةٌ فارغة والزرّ يختفي.
//
// ⚠️ دفعةً واحدة للقائمة كلّها: أربعة استعلاماتٍ مهما بلغ عددُ الطلبات، لا
// استعلامان لكلّ طلب. «طلباتي» تحمل مئتَي طلب، والحسابُ الفرديّ كان يعني
// أربعمئة نداءٍ في فتحةٍ واحدة — ولذلك لم تكن القائمة تحمل الروابط أصلًا،
// فلم يظهر للموظف زرُّ مستندٍ في أيّ طلب، وهو ما اشتكى منه.
async function docUrlMap(recs) {
  const map = new Map();
  const ids = recs.map((r) => r && r.id).filter(Boolean);
  if (!ids.length) return map;
  try {
    // تصاعديًّا ثم الكتابة فوق السابق: يبقى أحدثُ خطابٍ صدر عن الطلب.
    const letters = await odoo.searchRead("sharqia.portal.letter",
      [["request_id", "in", ids]], ["id", "request_id"], { order: "id asc" });
    for (const l of letters) {
      const rid = Array.isArray(l.request_id) ? l.request_id[0] : l.request_id;
      if (rid) map.set(rid, "/api/letters/" + l.id + "/pdf");
    }
  } catch (e) { console.warn("⚠️ تعذّر البحث عن خطابات الطلبات:", e.message); }
  for (const rec of recs) {
    if (!rec || map.has(rec.id)) continue;
    if (rec.odoo_ref_model === "sharqia.portal.letter" && rec.odoo_ref_id)
      map.set(rec.id, "/api/letters/" + rec.odoo_ref_id + "/pdf");
  }
  // وجودُ السجل يُتحقَّق منه دفعةً: سجلٌّ يُحذف من أودو يترك الطلب مشيرًا إليه.
  const REFS = [
    ["hr.leave", (i) => "/api/leave/" + i + "/form"],
    ["hr.custody", (i) => "/api/custody/" + i + "/receipt"],
  ];
  for (const [model, toUrl] of REFS) {
    const want = recs.filter((r) => r && !map.has(r.id)
      && r.odoo_ref_model === model && r.odoo_ref_id);
    if (!want.length) continue;
    try {
      const live = new Set((await odoo.searchRead(model,
        [["id", "in", want.map((r) => r.odoo_ref_id)]], ["id"])).map((x) => x.id));
      for (const r of want) {
        if (live.has(r.odoo_ref_id)) map.set(r.id, toUrl(r.odoo_ref_id));
      }
    } catch (e) { console.warn(`⚠️ تعذّرت قراءة ${model}:`, e.message); }
  }
  for (const rec of recs) {
    if (!rec || map.has(rec.id)) continue;
    const att = (rec.attachment_ids || [])[0];
    if (att) map.set(rec.id, "/api/attachments/" + att);
  }
  return map;
}

// الطلب الواحد يمرّ بالطريق نفسه، فلا تفترق القائمةُ عن شاشة التفاصيل.
async function requestDocUrl(rec) {
  if (!rec || !rec.id) return "";
  return (await docUrlMap([rec])).get(rec.id) || "";
}

// ⚠️ صورةُ التوقيع بـ base64 تسرّبت إلى وصف طلباتٍ قديمة وإلى تفاصيلها قبل
// أن تُستبعَد عند الإنشاء، فتخرج في الشاشة سطرًا من آلاف الحروف لا تُقرأ —
// وهو ما رآه المستخدم. تُنظَّف عند القراءة لا في قاعدة البيانات: السجلّ لا
// يُمسّ، والطلب القديم يُعرض سليمًا كالجديد.
//
// شرطٌ من مئةٍ وعشرين محرفًا من أبجدية base64 بلا فاصل ليس كلامًا بحال،
// والعربية خارج هذه الأبجدية أصلًا فلا يطالها الحذف.
const BLOB_RE = /(?:data:[a-z.+-]+\/[a-z.+-]+;base64,)?[A-Za-z0-9+/]{120,}={0,2}/g;
const stripBlobs = (v) => String(v ?? "")
  .replace(BLOB_RE, "")
  .replace(/[ \t]{2,}/g, " ")
  .replace(/\n{3,}/g, "\n\n")
  .trim();

function mapRequestRecord(rec) {
  let extra = {};
  try { extra = JSON.parse(rec.extra_json || "{}") || {}; } catch { extra = {}; }
  if (typeof extra !== "object" || Array.isArray(extra)) extra = {};
  const emp = Array.isArray(rec.employee_id) ? rec.employee_id : null;
  // attachment_ids تصل معرّفات فقط. نحوّلها لروابط تنزيل عبر الباك إند —
  // لا نُرسل محتوى الملفات في قائمة الطلبات (رد بعشرات الميغابايت لكل فتحة).
  const attachments = (Array.isArray(rec.attachment_ids) ? rec.attachment_ids : [])
    .map((id) => ({ id, name: `مرفق ${id}`, url: `/api/attachments/${id}` }));
  // والتفاصيل كذلك: قيمةٌ صارت فارغةً بعد التنظيف تُسقَط، فلا يبقى عنوانٌ
  // بلا قيمةٍ تحته.
  for (const k of Object.keys(extra)) {
    if (typeof extra[k] !== "string") continue;
    BLOB_RE.lastIndex = 0;
    if (!BLOB_RE.test(extra[k])) continue;
    const clean = stripBlobs(extra[k]);
    if (clean) extra[k] = clean; else delete extra[k];
  }
  // ⚠️ و`extra_json` لا يخرج مع القائمة: هو النصُّ الخامُّ لما صار كائنًا
  //   في `extra` أعلاه — نسخةٌ ثانيةٌ من الشيء نفسِه. وفي قائمةِ خمسين
  //   طلبًا كان وزنُه ١٦١ كيلوبايت من أصل ٢١٦ للطلبات كلِّها. والحزمةُ
  //   تقرؤه بديلًا عند غياب `extra` وحدَه، و`extra` حاضرٌ دائمًا.
  const { extra_json: _rawExtra, ...bare } = rec;
  return {
    ...bare,
    description: stripBlobs(rec.description),
    empId: emp ? "E" + emp[0] : "",
    empName: emp ? emp[1] : "",
    requestedBy: rec.requested_by || "",
    attachments,
    extra,
    details: pickDetailValues(rec).filter((d) => !!stripBlobs(d.value)),
  };
}

// أسماء حقول أي موديل — تُقرأ مرة وتُخزَّن. تُستخدم لتصفية قائمة حقول مطلوبة
// على الموجود فعلًا، فاختلاف اسم حقل بين نسخ أودو لا يُفشل القراءة كلها.
const modelFieldsCache = new Map();
async function modelFieldNames(model) {
  const hit = modelFieldsCache.get(model);
  if (hit && Date.now() - hit.at < 5 * 60 * 1000) return hit.names;
  let names = null;
  try {
    const f = await odoo.execKw(model, "fields_get", [[], ["type"]]);
    names = new Set(Object.keys(f || {}));
  } catch { names = null; }
  modelFieldsCache.set(model, { at: Date.now(), names });
  return names;
}
async function availableFields(model, wanted) {
  const names = await modelFieldNames(model);
  if (!names) return wanted;
  const ok = wanted.filter((f) => names.has(f));
  return ok.length ? ok : wanted;
}

async function requestFieldNames() {
  if (reqFieldsCache.names && Date.now() - reqFieldsCache.at < 5 * 60 * 1000) return reqFieldsCache.names;
  try {
    const f = await odoo.execKw("sharqia.portal.request", "fields_get", [[], ["type"]]);
    reqFieldsCache = { at: Date.now(), names: new Set(Object.keys(f || {})) };
  } catch {
    reqFieldsCache = { at: Date.now(), names: null }; // تعذّرت القراءة → نكتفي بالحقول الأساسية
  }
  return reqFieldsCache.names;
}

function mapEmployee(rec) {
  if (!rec) return null;
  return {
    id: "E" + rec.id, odooId: rec.id, name: rec.name, shortName: shortName(rec.name),
    // المسمّى قد يكون نصًّا حرًّا أو مرتبطًا بوظيفة hr.job — نقبل الاثنين
    jobTitle: rec.job_title || rec.job_id?.[1] || "",
    dept: rec.department_id?.[1] || "",
    branch: rec.work_location_id?.[1] || "",
    // الرقم الوظيفي من الملف الأساسي وحده. كان يُعرض رقم السجل الداخلي في
    // أودو حين يغيب — رقمٌ لا يعرفه أحد يبدو رقمًا وظيفيًّا صحيحًا.
    empNo: rec.registration_number || rec.barcode || "",
    manager: rec.parent_id?.[1] || "",
    email: rec.work_email || rec.private_email || "",
    // الجوال أولًا: هو ما يملؤه الناس فعلًا، وwork_phone يبقى فارغًا غالبًا
    phone: rec.mobile_phone || rec.work_phone || rec.private_phone || "",
    contract: EMP_TYPE_AR[rec.employee_type] || rec.employee_type || "",
    company: rec.company_id?.[1] || "",
    hireDate: rec.sharqia_hire_date || rec.joining_date || "",
    nationalIdMasked: maskTail(rec.identification_id),
    iban: maskTail(rec.primary_bank_account_id?.[1]),
    passport: maskTail(rec.passport_id),
    iqama: maskTail(rec.permit_no),
    // السعودي له رقم هوية وغيره رقم إقامة — وعرضُ الحقلين معًا يُظهر
    // لكلٍّ منهما سطرًا فارغًا لا يعنيه. الجنسية هي الفيصل، فإن غابت
    // حكَمَ الرقم الموجود: من له إقامة ليس سعوديًّا.
    ...(() => {
      const nat = rec.country_id?.[1] || "";
      const saudi = /saudi|السعودية|سعودي/i.test(nat);
      const useIqama = nat ? !saudi : !!rec.permit_no;
      return {
        nationality: nat,
        idLabel: useIqama ? "رقم الإقامة" : "رقم الهوية",
        idValue: maskTail(useIqama ? rec.permit_no : rec.identification_id)
          || maskTail(useIqama ? rec.identification_id : rec.permit_no) || "",
      };
    })(),
    marital: MARITAL_AR[rec.marital] || "",
    birthday: rec.birthday || "",
    // صورة الموظف من أودو كـ data URI جاهزة للعرض في <img> مباشرة
    photo: imgDataUri(rec.image_256 || rec.image_128),
    leaveBalance: rec.leaveBalance ?? null,
    // الحضورُ الذكيُّ لمن فُتح له وحدَه — ومن لا، حلّت بطاقتُه المهنيّة مكانَه.
    smartAtt: !!rec.sharqia_smart_att,
  };
}

// حالات الطلب المغلقة — لا تظهر في صندوق وارد أحد
// ⚠️ و«admin_done» منها: الخدمةُ الإداريةُ اعتُمدت وأُغلقت ولا أثرَ لها في
//    أودو. ولو غابت عن هذه القائمة لبقيت في وارد المعتمِدين إلى الأبد.
const CLOSED_STATES = ["done", "admin_done", "rejected", "cancelled"];


// مديرُ القسم صاحبِ المرحلة يعتمدها ولو لم يحمل دورَها.
//
// ⚠️ الدورُ في البوابة واحدٌ لكل حساب: فمديرُ قسم تقنية المعلومات لا يستطيع
// أن يكون «مديرًا» و«تقنيةً» معًا — ولو أُعطي الدور الثاني لفقد فريقه. وقد
// قرّرت الإدارة أن اعتماد مرحلة التقنية عند مدير ذلك القسم، فيُعرَف بإدارته
// لا بدوره. والمطابقة بكلمات اسم القسم لا بمعرّفٍ ثابت: الأقسام تُنشأ
// وتُسمّى في أودو، ومعرّفٌ مكتوبٌ في الكود يعطب أوّلَ ما يُعاد ترتيبها.
// ⚠️ مطابقة لما في الأدون (portal_request.py → STAGE_DEPT_WORDS)، فلا تفترق
// قراءةُ الطرفين: الخادم يأذن لمن لا يُشعره الأدون، أو العكس.
const STAGE_DEPT_WORDS = {
  it: ["تقني", "معلومات", "حاسب", "it"],
  finance: ["مالي", "ماليه", "مالية", "محاسب", "finance"],
  hr: ["موارد", "شؤون الموظفين", "hr"],
};

// ⚠️ «فريقُ المدير» تعريفٌ واحد: مرؤوسوه المباشرون (`parent_id`) ومعهم
//    موظفو الأقسام التي يُديرها (`hr.department.manager_id`).
//
//    وكان كلُّ شاشةٍ تقرؤه بتعريفها: «فريق القسم» بـ`parent_id` وحدَه،
//    فمديرُ قسمٍ لم يُكتب اسمُه «مديرًا مباشرًا» في بطاقات موظفيه يرى
//    «لا يوجد موظفون مرتبطون بإدارتك» وقسمُه مملوء. وأودو نفسُه يَعُدُّه
//    مديرًا من إدارته للقسم (`portal_account`) — فكان الدورُ يُمنَح
//    بتعريفٍ والفريقُ يُقرأ بتعريفٍ آخر.
//
// ⚠️ وتعذُّرُ القراءة يُعيد قائمةً فارغةً لا يرمي: شاشةُ الفريق تُعرَض
//    منقوصةً ولا تسقط.
// ⚠️ وقراءةٌ واحدةٌ تخدم الثلاثة: أقسامُ المدير تُطلب في كلِّ فتحةِ شاشةٍ
//    رئيسيّة — من «فريقي»، ومن وارِد الطلبات، ومن فحص مراحل الأقسام. وكانت
//    ثلاثَ رحلاتٍ إلى أودو على السحابة لجوابٍ واحدٍ لا يتغيّر في الشهر.
//    فتُخبَّأ دقيقةً، والشاشةُ تفتح أسرع.
const deptCache = new Map();

async function managedDepartments(empId) {
  const id = Number(empId) || 0;
  if (!id) return [];
  const hit = deptCache.get(id);
  if (hit && Date.now() - hit.at < 60 * 1000) return hit.rows;
  try {
    const rows = (await odoo.searchRead("hr.department",
      [["manager_id", "=", id]], ["id", "name"], { limit: 80 })) || [];
    deptCache.set(id, { at: Date.now(), rows });
    return rows;
  } catch (e) {
    console.warn("⚠️ تعذّرت قراءةُ أقسام المدير:", e.message);
    return [];
  }
}

export async function managedDepartmentIds(empId) {
  return (await managedDepartments(empId)).map((d) => d.id).filter(Boolean);
}

/** نطاقُ طلبات من تحت إدارتِه — مرؤوسوه وأقسامُه معًا.
 *
 * ⚠️ ولكلِّ مستخدمٍ لا لحاملِ دور «مدير» وحدَه: كثيرٌ ممّن يُدير قسمًا
 *    حسابُه بدور «موظف»، فكان لا يرى طلبات من تحته ولا يعتمدها — وشاشةُ
 *    «فريقي» تعرضهم له. فالإدارةُ تُقرأ من أودو (المدير المباشر وإدارةُ
 *    القسم) لا من حقلِ الدور.
 *
 * ⚠️ ولا اعتمادَ ذاتيّ: صاحبُ الطلب يُستثنى من وارِدِه مديرًا.
 */
export async function teamRequestDomain(empId) {
  const id = Number(empId) || 0;
  if (!id) return null;
  // ⚠️ وبالشجرة كاملةً كما في «فريقي» — تعريفٌ واحدٌ لا تعريفان: من يراه
  //    المديرُ في شاشته يجب أن يرى طلباتِه ويعتمدَها. انظر teamDomain.
  const deptIds = await managedDepartmentIds(id);
  return deptIds.length
    ? ["&", ["employee_id", "!=", id],
      "|", ["employee_id.id", "child_of", id],
      ["employee_id.department_id", "child_of", deptIds]]
    : [["employee_id.id", "child_of", id], ["employee_id", "!=", id]];
}

/** نطاقُ «فريقي» على hr.employee — يستثني صاحبَه وحساباتِ النظام.
 *
 * ⚠️ ومديرُ الموارد البشرية فريقُه المنشأةُ كلُّها، ومعها موظفو إدارته:
 *    مسؤوليتُه ملفُّ كلِّ موظف، ومرحلةُ «الموارد البشرية» تأتيه عن الجميع،
 *    ومرحلةُ «المدير المباشر» ينوب فيها عمّن لا مديرَ له. فكانت شاشةُ
 *    «فريقي» تعرض له مرؤوسيه المباشرين وحدَهم — ولا مرؤوسَ له غالبًا —
 *    فتخرج فارغةً وهو من يُسأل عن الكلّ.
 */
// ⚠️ والموارد البشرية معهم: مسؤوليتُها ملفُّ كلِّ موظّفٍ وحضورُه، وشاشةُ
//    «فريقي» عندها قائمةُ المنشأة مرتَّبةً بالأقسام — لا مرؤوسيها
//    المباشرين وحدَهم، ولا مرؤوسَ لها غالبًا فتخرج فارغة.
const TEAM_IS_EVERYONE = ["hr", "hrm", "admin"];

// ⚠️ والشجرةُ كاملةً لا الصفُّ الأوّل: `parent_id = X` لا يُرجع إلّا من
//    يرفع تقريرَه إليه مباشرةً. ومن تحت هؤلاء — مرؤوسو مرؤوسيه — لا
//    يظهرون، وهم من فريقه بالقياس وبشجرةِ أودو نفسِها. قِيس على الإنتاج
//    (٢٦ ديسمبر ٢٠٢٦): «م. عبداللطيف» له ٦ مباشرين و**١٠** في شجرته،
//    فأربعةٌ من رجاله كانوا خارجَ شاشته وخارجَ وارِدِه.
//    و`child_of` على `id` يُرجع الشجرةَ ومعها صاحبُها — وقد استُثني في
//    `base`. وعلى الأقسام كذلك: قسمٌ تحته أقسامٌ يملكها مديرُه كلَّها.
export async function teamDomain(empId, role = "") {
  const base = [["id", "!=", empId], ["sharqia_hide_in_lists", "=", false]];
  if (TEAM_IS_EVERYONE.includes(String(role || ""))) return base;
  const deptIds = await managedDepartmentIds(empId);
  return deptIds.length
    ? [...base, "|", ["id", "child_of", empId],
      ["department_id", "child_of", deptIds]]
    : [...base, ["id", "child_of", empId]];
}

/** هل تحرّك الطلبُ عمّا كان عليه قبل الإجراء؟ — السجلُّ هو الحَكَم لا الردّ.
 *
 * ⚠️ ردُّ أودو ليس دليلًا على ما جرى: الاعتمادُ يُنفَّذ ويُثبَّت في القاعدة،
 *    ثمّ ينقطع جسدُ الردّ في الطريق، فيقرأ العميلُ «لم يصل ردٌّ مقروء من
 *    أودو» ويُشعل خطأً أحمرَ تحت زرٍّ نجح. وقع في HR-REQ-00500: وصل إشعارُ
 *    «اعتُمد — انتقل إلى مدير الموارد البشرية» إلى جوّال صاحب الطلب، ومسارُ
 *    الطلب انتقل إلى الموارد البشرية، والشاشةُ تقول «حاول مرّة أخرى». فيضغط
 *    المعتمِد ثانيةً على اعتمادٍ تمّ.
 *
 * ⚠️ والمقارنةُ بما كان قبل النداء لا بقيمةٍ متوقَّعة: الاعتمادُ قد ينقل
 *    مرحلةً أو يُغلق الطلبَ أو يرجع به إلى الموارد البشرية (اعتراضُ العامل
 *    على مخالصته) — وكلُّها «تحرَّك». وبلا `before` لا حكمَ: يُرمى الخطأ كما
 *    هو، فظنُّ النجاحِ بلا دليلٍ أسوأُ من رسالةِ خطأٍ صادقة.
 */
async function requestMovedFrom(id, before) {
  if (!before || before.state === undefined) return null;
  try {
    const [r] = await odoo.searchRead("sharqia.portal.request",
      [["id", "=", id]], ["name", "state", "stage_index"], { limit: 1 });
    if (!r) return null;
    const sameState = String(r.state || "") === String(before.state || "");
    const sameIdx = Number(r.stage_index || 0) === Number(before.stageIndex || 0);
    return (sameState && sameIdx) ? null : r;
  } catch (e) {
    console.warn("⚠️ تعذّرت قراءةُ حال الطلب بعد إجراءٍ فشل ردُّه:", e.message);
    return null;
  }
}

export async function ownedStagesByDepartment(empId) {
  const out = new Set();
  const id = Number(empId) || 0;
  if (!id) return out;
  try {
    const deps = await managedDepartments(id);
    for (const d of deps) {
      const n = String(d.name || "").toLowerCase();
      for (const [stage, words] of Object.entries(STAGE_DEPT_WORDS))
        if (words.some((w) => n.includes(w))) out.add(stage);
    }
  } catch (e) { console.warn("⚠️ تعذّر فحص إدارات المراحل:", e.message); }
  return out;
}

export const ownsStageByDepartment = async (empId, stage) =>
  (await ownedStagesByDepartment(empId)).has(String(stage || ""));
// أبواب لائحة الجزاءات ومراحلها بالعربية
const DISC_CATEGORY_AR = {
  timing: "مواعيد العمل", organization: "تنظيم العمل", conduct: "سلوك العامل",
};
const DISC_STATE_AR = {
  draft: "مسودة", hr_review: "مراجعة الموارد البشرية",
  summoned: "استدعاء للتحقيق", investigation: "قيد التحقيق", decided: "معتمَد",
  applied: "نُفِّذ", dismissed: "حُفظت بلا جزاء", cancelled: "ملغاة",
};
const DISC_FIELDS = ["name", "employee_id", "violation_id", "category",
  "occurred_on", "discovered_on", "occurrence", "penalty_label",
  "deduction_days", "state", "description", "employee_statement",
  "statement_taken", "investigation_notes", "decision_notes", "grievance",
  "decided_on", "applied_on", "reported_by_id",
  "employee_signed_on", "hr_signed_on", "hr_signed_by_id",
  "discovered_at", "submitted_on", "investigated_by_id", "investigated_on",
  "investigator_signed_on", "grievance_on", "grievance_due_on",
  "grievance_reply", "grievance_decided_on", "grievance_accepted",
  "hr_reviewed_by_id", "hr_reviewed_on", "hr_review_notes",
  "summons_type", "summons_datetime", "summons_place", "summons_sent_on",
  "summons_mode", "summons_link", "summons_recorded",
  "summons_ack_on", "summons_ack_by", "summons_refused",
  "statement_on", "statement_updated_on", "statement_revisions",
  "penalty_ladder", "department_id"];

// أوقات أودو بالتوقيت العالمي بلا علامة ("2026-09-17 09:30:00") — تُعاد ISO
// صريحةً فيعرضها الهاتف بتوقيته، ويُحوَّل ما يرسله الهاتف إلى صيغة أودو.
const odooDtToIso = (v) => (v ? String(v).replace(" ", "T") + "Z" : null);

/** ساعةُ أودو بتوقيت الرياض — «08:05».
 *
 * ⚠️ أودو يخزّن الأوقاتَ بتوقيت غرينتش، والمنشأةُ كلُّها في الرياض
 *    (+٣ بلا توقيتٍ صيفيّ). فبصمةُ الثامنة صباحًا تُقرأ «05:00» إن
 *    قُطعت من النصّ مباشرةً — وهو ما كان يحدث في شاشات الفريق.
 */
const odooDtToRiyadhTime = (v) => {
  if (!v) return "";
  const at = new Date(odooDtToIso(v));
  if (Number.isNaN(at.getTime())) return "";
  const riyadh = new Date(at.getTime() + 3 * 3600 * 1000);
  return riyadh.toISOString().slice(11, 16);
};
function isoToOdooDt(v) {
  if (!v) return false;
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) throw new Error("وقتٌ غير صالح");
  return d.toISOString().slice(0, 19).replace("T", " ");
}
/** سياقٌ يحمل الموظف الفاعل: أودو يُنادى بحسابٍ خدمي، فيُسمّى الفاعل صراحةً. */
const actorCtx = (ctx) => ({
  context: {
    sharqia_actor_employee_id: Number(ctx?.user?.odooEmployeeId || 0) || false,
    tz: "Asia/Riyadh",
    // فحوص الخادم على القاعدة الحيّة فقط — لا يضعه أيُّ مسارٍ من الهاتف
    ...(ctx?.silent ? { sharqia_disc_silent: true } : {}),
  },
});

/** مقاس صورة من بايتاتها — PNG و JPEG، وما عداهما يُترك بلا فحص. */
function imageSize(b64) {
  let b;
  try { b = Buffer.from(b64, "base64"); } catch { return null; }
  if (b.length > 24 && b[0] === 0x89 && b[1] === 0x50) {
    return { w: b.readUInt32BE(16), h: b.readUInt32BE(20), kind: "png" };
  }
  if (b.length > 4 && b[0] === 0xFF && b[1] === 0xD8) {
    let i = 2;
    while (i < b.length - 9) {
      if (b[i] !== 0xFF) { i++; continue; }
      const m = b[i + 1];
      if (m >= 0xC0 && m <= 0xC3) {
        return { h: b.readUInt16BE(i + 5), w: b.readUInt16BE(i + 7), kind: "jpeg" };
      }
      if (m === 0xD8 || m === 0x01 || (m >= 0xD0 && m <= 0xD7)) { i += 2; continue; }
      i += 2 + b.readUInt16BE(i + 2);
    }
  }
  return null;
}

/**
 * التوقيع ورقةٌ عريضة لا صورةٌ من الكاميرا.
 *
 * رفع أحدُ المعتمِدين صورةَ سقفِ مبنًى في خانة توقيعه، فطُبعت في كل مستندٍ
 * اعتمده مربّعاتٍ لا تُقرأ — ولا أحد يفتح المستند بعد ختمه ليراها. والفحص
 * هنا لا في الشاشة: الشاشة تُتجاوَز، والخانة تبقى.
 */
function assertSignatureShape(b64) {
  const s = imageSize(b64);
  if (!s) return;
  if (s.w < 100 || s.h < 30) {
    throw new Error("صورة التوقيع صغيرة جدًّا — أعِد رسمه أو صوّره أوضح.");
  }
  if (s.w / s.h < 1.15) {
    throw new Error("هذه صورةٌ لا توقيع: التوقيع يكون عريضًا لا طوليًّا. "
      + "ارسم توقيعك في المربّع، أو ارفع صورة التوقيع وحده على ورقة بيضاء.");
  }
}

const pdfCache = new Map();
const PDF_CACHE_TTL = 30 * 60 * 1000, PDF_CACHE_MAX = 60;
/** ملفٌّ مخزَّن في أودو (خطاب صادر) يُقرأ مرّةً ويُخدَم من الذاكرة. */
async function storedPdf(model, id, field, extra = []) {
  let stamp = "";
  const [head] = await odoo.searchRead(model, [["id", "=", id]], ["write_date", ...extra], { limit: 1 });
  if (!head) return null;
  stamp = String(head.write_date || "");
  const key = model + ":file:" + id + ":" + stamp;
  const hit = pdfCache.get(key);
  if (hit && Date.now() - hit.at < PDF_CACHE_TTL) return { ...head, [field]: hit.b64 };
  const [full] = await odoo.searchRead(model, [["id", "=", id]], [field], { limit: 1 });
  const b64 = full && full[field];
  if (b64 && stamp) {
    if (pdfCache.size >= PDF_CACHE_MAX) pdfCache.delete(pdfCache.keys().next().value);
    pdfCache.set(key, { at: Date.now(), b64 });
  }
  return { ...head, [field]: b64 };
}

async function renderCached(model, id, method, fields = ["write_date"]) {
  let stamp = "";
  try {
    const [rec] = await odoo.searchRead(model, [["id", "=", id]], fields, { limit: 1 });
    stamp = String(rec?.write_date || "");
  } catch { /* تعذّرت قراءة الختم: يُرسم كما كان */ }
  const key = model + ":" + id + ":" + stamp;
  const hit = pdfCache.get(key);
  if (hit && Date.now() - hit.at < PDF_CACHE_TTL) return hit.b64;
  const b64 = await odoo.execKw(model, method, [[id]]);
  if (b64 && stamp) {
    if (pdfCache.size >= PDF_CACHE_MAX) pdfCache.delete(pdfCache.keys().next().value);
    pdfCache.set(key, { at: Date.now(), b64 });
  }
  return b64;
}

const nowOdooDate = () => new Date().toISOString().slice(0, 10);
const nowOdooDatetime = () => new Date().toISOString().slice(0, 19).replace("T", " ");

/** جزاء بالشكل الذي يقرؤه التطبيق. */
function mapPenalty(rec) {
  return {
    id: rec.id, ref: rec.name || "",
    employeeName: rec.employee_id?.[1] || "",
    employeeId: rec.employee_id?.[0] || 0,
    violation: rec.violation_id?.[1] || "",
    category: DISC_CATEGORY_AR[rec.category] || rec.category || "",
    occurredOn: rec.occurred_on || "", discoveredOn: rec.discovered_on || "",
    occurrence: rec.occurrence || 1,
    penalty: rec.penalty_label || "", days: Number(rec.deduction_days || 0),
    state: rec.state || "draft",
    stateAr: DISC_STATE_AR[rec.state] || rec.state || "",
    description: rec.description || "",
    statement: rec.employee_statement || "",
    statementTaken: !!rec.statement_taken,
    investigation: rec.investigation_notes || "",
    decision: rec.decision_notes || "",
    grievance: rec.grievance || "",
    grievanceOn: rec.grievance_on || null,
    grievanceDueOn: rec.grievance_due_on || null,
    grievanceReply: rec.grievance_reply || "",
    grievanceDecidedOn: odooDtToIso(rec.grievance_decided_on),
    grievanceAccepted: !!rec.grievance_accepted,
    decidedOn: rec.decided_on || null, appliedOn: rec.applied_on || null,
    reportedBy: rec.reported_by_id?.[1] || "",
    signedByEmployee: !!rec.employee_signed_on,
    employeeSignedOn: rec.employee_signed_on || null,
    signedByHr: !!rec.hr_signed_on,
    hrSignedOn: rec.hr_signed_on || null,
    hrSignedBy: rec.hr_signed_by_id?.[1] || "",
    department: rec.department_id?.[1] || "",
    discoveredAt: odooDtToIso(rec.discovered_at),
    submittedOn: odooDtToIso(rec.submitted_on),
    investigatorId: rec.investigated_by_id?.[0] || 0,
    investigator: rec.investigated_by_id?.[1] || "",
    investigatedOn: rec.investigated_on || null,
    signedByInvestigator: !!rec.investigator_signed_on,
    investigatorSignedOn: odooDtToIso(rec.investigator_signed_on),
    reviewedBy: rec.hr_reviewed_by_id?.[1] || "",
    reviewedOn: odooDtToIso(rec.hr_reviewed_on),
    reviewNotes: rec.hr_review_notes || "",
    summonsAt: odooDtToIso(rec.summons_datetime),
    summonsPlace: rec.summons_place || "",
    summonsMode: rec.summons_mode || "onsite",
    summonsLink: rec.summons_link || "",
    summonsRecorded: !!rec.summons_recorded,
    summonsSentOn: odooDtToIso(rec.summons_sent_on),
    summonsAckOn: odooDtToIso(rec.summons_ack_on),
    summonsAckBy: rec.summons_ack_by || "",
    summonsRefused: !!rec.summons_refused,
    statementOn: odooDtToIso(rec.statement_on),
    statementUpdatedOn: odooDtToIso(rec.statement_updated_on),
    statementRevisions: Number(rec.statement_revisions || 0),
    ladder: rec.penalty_ladder || "",
  };
}

// تصنيف الدورة يُخزَّن مفتاحًا ويُعرَض عربيًّا — والترجمة هنا لا في الواجهة
// حتى لا يتكرّر القاموس في موضعين ويفترقا.
const COURSE_CAT_AR = {
  orientation: "تعريفية", safety: "السلامة", skills: "مهارات",
  systems: "أنظمة وسياسات", service: "خدمة العملاء",
  technical: "تقنية", other: "أخرى",
};
const APPRAISAL_STATE_AR = {
  draft: "مسودة", submitted: "مُعتمَد", acknowledged: "اطّلعت عليه",
};

/** بطاقة تقييم بالشكل الذي يقرؤه التطبيق. */
function mapAppraisal(rec) {
  const pct = Number(rec.percent || 0);
  return {
    id: rec.id, ref: rec.name || "",
    employeeName: rec.employee_id?.[1] || "",
    employeeId: rec.employee_id?.[0] || 0,
    managerName: rec.manager_id?.[1] || "",
    period: rec.period === "weekly" ? "أسبوعي" : "شهري",
    periodKey: rec.period || "monthly",
    from: rec.date_from || "", to: rec.date_to || "",
    percent: Math.round(pct * 10) / 10,
    rating: rec.rating || "—",
    score: Number(rec.score || 0), maxScore: Number(rec.max_score || 0),
    rated: rec.rated_count || 0,
    state: rec.state || "draft",
    stateAr: APPRAISAL_STATE_AR[rec.state] || rec.state || "",
    strengths: rec.strengths || "", improvements: rec.improvements || "",
    managerNote: rec.manager_note || "", employeeNote: rec.employee_note || "",
    submittedAt: rec.submitted_at || null,
    acknowledgedAt: rec.acknowledged_at || null,
  };
}

// دمج نطاقين بـ «أو». نطاق أودو بادئيّ التدوين: قائمةُ n شرطًا تعني ضمنًا
// «و»، فلجمعها بـ «أو» يلزم إظهار الـ n-1 عاملَ «&» أولًا.
const andAll = (leaves) =>
  leaves.length <= 1 ? [...leaves] : [...Array(leaves.length - 1).fill("&"), ...leaves];
/** «أو» بين نطاقاتٍ كلُّ واحدٍ منها قائمةُ شروطٍ صِرفة.
 *
 *  ⚠️ كلُّ نطاق يُحوَّل إلى تعبيرٍ سابقٍ كاملٍ مرّةً واحدة ثم تُدمج التعابير.
 *  وكان الدمج يُعيد andAll على ما صار تعبيرًا فيه «|» و«&»، وهي تعدّ الرموز
 *  شروطًا فتُضيف عطفًا زائدًا — فيخرج نطاقٌ مشوَّه يردّ نتائج غير مقصودة.
 *  ظهر في صندوق الوارد: مهمّةُ المرافق لا تصله وقد جاء بها النطاق.
 */
const orDomains = (...parts) => {
  const live = parts.filter((p) => p?.length).map((p) => andAll(p));
  if (!live.length) return null;
  return live.reduce((acc, cur) => ["|", ...acc, ...cur]);
};

// مسارات الاعتماد — مطابقة لـ FLOW في الأدون (models/portal_request.py)
// وتُستخدم لفرض المرحلة على الخادم قبل تمرير الاعتماد إلى Odoo.
// خدمات تُصدر خطابًا رسميًّا — نفس قائمة الأدون بالضبط.
//   التصنيف وحده لا يكفي: «تعريف راتب» يعيش في «الطلبات المالية» في التطبيق
//   وهو شهادة راتب، فلو اعتُمد بلا توقيع خرجت الورقة بسطر توقيع فارغ.
const LETTER_SERVICE_TOKENS = ["تعريف بالراتب", "تعريف راتب", "تعريف موظف", "شهادة خبرة",
  "خطاب للبنك", "خطاب للسفارة", "خطاب للمرور", "عدم ممانعة"];
export function producesLetter(rec) {
  if (rec?.category === "letters") return true;
  const svc = String(rec?.service || "");
  return LETTER_SERVICE_TOKENS.some((t) => svc.includes(t));
}

// ⚠️ «مدير الموارد البشرية» مرحلةٌ بعد موظفيها لا بدلًا منهم: الموظف يراجع
// ويُدقّق، والمدير يعتمد نهائيًّا. وكانا دورًا واحدًا فيضغط الاعتمادَين من
// يملك الدور — ومراجعةٌ واعتمادٌ بيدٍ واحدة ليسا مرحلتين.
export const FLOW = {
  leave: ["manager", "hr", "hrm", "done"], attend: ["manager", "hr", "hrm", "done"],
  finance: ["manager", "hr", "hrm", "finance", "done"],
  // المالية في مسار العهدة: العهدة أصلٌ له قيمة، وطلبت الإدارة حضورها فيه.
  custody: ["manager", "it", "finance", "done"],
  transfer: ["manager", "hr", "hrm", "done"], personal: ["hr", "hrm", "done"], letters: ["hr", "hrm", "done"],
  training: ["manager", "hr", "hrm", "done"], insurance: ["hr", "hrm", "done"], complaint: ["hr", "hrm", "done"],
  offboard: ["manager", "hr", "hrm", "done"], general: ["manager", "hr", "hrm", "done"],
};

// مسار خاص بخدمة بعينها — يتقدّم على مسار تصنيفها. مطابق لما في الموديول
// (models/portal_request.py) وفي محرّك الاختبار (lib/workflow.js): ثلاثة
// مواضع تصف المسار نفسه، فأي تعديل هنا يلزم أخويه.
export const SERVICE_FLOW = {
  // تبديل التوقيع المحفوظ: تقنية المعلومات وحدها تعتمده، وباعتماده يُمسح
  // القديم فيرسم صاحبه توقيعه الجديد.
  "تعديل التوقيع": ["it", "done"],
  // مهمّة عمل: مدير صاحبها ثم الموارد البشرية
  "مهمة عمل": ["manager", "hr", "done"],
  "تعديل راتب": ["hr", "finance", "done"],
  "زيادة راتب": ["hr", "finance", "done"],
  "مكافأة": ["hr", "finance", "done"],
  // الإجازة السنوية تمرّ بالمالية: رصيدُها التزامٌ ماليّ يُحتسب في مستحقّات
  // نهاية الخدمة، وطلبت الإدارة اعتمادَها.
  "إجازة سنوية": ["manager", "hr", "finance", "done"],
  "استئذان بالساعات": ["manager", "done"],
  "ترقية": ["manager", "done"],
  // شهاداتٌ تُصدرها الموارد البشرية من ملفّ الموظف: لا رأيَ لمديره فيها ولا
  // للمالية. وهي مصنَّفة في التطبيق ضمن «الطلبات المالية» فورثت مسارها
  // (مدير ← موارد ← مالية)، فكانت تصل مدير القسم ولا شأن له بها — وهو ما
  // اشتكى منه المستخدم: شهادةُ راتبٍ لموظفةٍ تذهب إلى مدير قسمها.
  "تعريف راتب": ["hr", "done"],
  "تعريف بالراتب": ["hr", "done"],
  "كشف راتب": ["hr", "done"],
  "مستحقات نهاية الخدمة": ["manager", "hr", "finance", "employee", "hr", "done"],
  "مخالصة": ["manager", "hr", "finance", "employee", "done"],
};

// خدماتٌ يوقّعها العامل بيده عند مرحلته، لا يكتفى منه بضغطة إقرار.
// المخالصة إبراءُ ذمّة: توقيعُها هو ما يُحتجّ به، وضغطةٌ في تطبيق ليست توقيعًا.
export const SIGN_ON_EMPLOYEE_STAGE = new Set(["مخالصة", "مستحقات نهاية الخدمة"]);

// خدماتٌ لا تغادر الموارد البشرية بلا مبلغ — تحسبه هي وتُحرّر به الخطاب.
// وأودو يمنع تحويلها بدونه، فبلا حقلٍ لإدخاله يُحبس الطلب عند الموارد
// البشرية إلى الأبد. وهذا ما كان يقع: الدالّة موجودة في التطبيق ولا تُستدعى.
export const AMOUNT_REQUIRED = new Set(["مخالصة", "مستحقات نهاية الخدمة"]);

// ---------------------------------------------------------------------------
// المسارُ من أودو — وهو المصدرُ الوحيد (sharqia.portal.request.sharqia_flow_map).
//
// ⚠️ والثابتان أعلاه صارا نسخةَ طوارئ لا تعريفًا: يُستعملان حين يتعذّر أودو
//    وحدَه، فلا يتعطّل الاعتمادُ كلُّه عند أوّل ٤٢٩ أو انقطاعِ شبكة.
//
// ⚠️ وflowFor تبقى متزامنةً عمدًا: تُنادى في عشرة مواضع داخل مساراتٍ متزامنة،
//    فجعلُها غيرَ متزامنةٍ يعيد كتابةَ محرّك الطلبات كلِّه. فالخريطةُ تُجلب في
//    الخلفية وتُقرأ من الذاكرة، ويُطلب تجديدُها حين تقدُم بلا انتظار.
// ---------------------------------------------------------------------------
const FLOW_TTL = 60 * 60 * 1000;          // ساعةٌ: المسارُ لا يتغيّر في اليوم مرّتين
let ODOO_FLOW = null;                      // { at, categories, services, labels, stageRoles }
let FLOW_DRIFT = [];                       // اختلافُ أودو عن نسخة الطوارئ
let flowFetching = false;

/** هل اختلف المسارُ بين أودو ونسخة الطوارئ؟ — يُعرض في /api/health/odoo */
export const flowDrift = () => ({
  checked: !!ODOO_FLOW,
  at: ODOO_FLOW?.at ? new Date(ODOO_FLOW.at).toISOString() : null,
  differences: FLOW_DRIFT,
});

function compareFlows(map) {
  const diff = [];
  const same = (a, b) => JSON.stringify(a || []) === JSON.stringify(b || []);
  for (const [cat, v] of Object.entries(map.categories || {}))
    if (!same(v.flow, FLOW[cat])) diff.push(`تصنيف «${cat}»: أودو ${JSON.stringify(v.flow)} · الطوارئ ${JSON.stringify(FLOW[cat] || null)}`);
  for (const cat of Object.keys(FLOW))
    if (!map.categories?.[cat]) diff.push(`تصنيف «${cat}»: في الطوارئ ولا وجود له في أودو`);
  for (const [svc, v] of Object.entries(map.services || {}))
    if (!same(v.flow, SERVICE_FLOW[svc])) diff.push(`خدمة «${svc}»: أودو ${JSON.stringify(v.flow)} · الطوارئ ${JSON.stringify(SERVICE_FLOW[svc] || null)}`);
  for (const svc of Object.keys(SERVICE_FLOW))
    if (!map.services?.[svc]) diff.push(`خدمة «${svc}»: في الطوارئ ولا وجود لها في أودو`);
  return diff;
}

/** يجلب الخريطة من أودو ويُسجّل أيَّ اختلافٍ عن نسخة الطوارئ. */
export async function warmFlowMap() {
  if (flowFetching) return ODOO_FLOW;
  flowFetching = true;
  try {
    // ⚠️ بلا وسائطَ البتّة: الدالّةُ `@api.model` في أودو، فـ`[[]]` تمرّ
    //    قائمةً فارغةً وسيطًا أوّلَ فيردّ أودو «takes 1 positional argument
    //    but 2 were given». وكان الخطأُ يُبتلَع إلى «نسخة الطوارئ» بتحذيرٍ
    //    في السجلّ وحدَه — فالمسارُ يُقرأ من الحزمة لا من أودو، وهو عينُ ما
    //    كُتبت هذه الدالّةُ لمنعه. نائمٌ في main منذ ٣.١٩٠.٠، وظهر أوّلَ
    //    نشرٍ بعده (٢٥ ديسمبر ٢٠٢٦).
    const map = await odoo.execKw("sharqia.portal.request", "sharqia_flow_map", []);
    if (!map || !map.categories || !Object.keys(map.categories).length)
      throw new Error("خريطةُ المسار من أودو فارغة");
    ODOO_FLOW = { at: Date.now(), ...map };
    FLOW_DRIFT = compareFlows(map);
    if (FLOW_DRIFT.length)
      console.warn("⚠️ اختلافُ مسارِ الاعتماد بين أودو ونسخة الطوارئ:\n  - "
        + FLOW_DRIFT.join("\n  - "));
    else console.log("✅ مسارُ الاعتماد: أودو ونسخةُ الطوارئ متطابقتان");
  } catch (e) {
    console.warn("⚠️ تعذّرت قراءةُ مسار الاعتماد من أودو — نسخةُ الطوارئ:", e.message);
  } finally {
    flowFetching = false;
  }
  return ODOO_FLOW;
}

/** مسار الطلب — والمهمّة بمرافقين تبدأ بمرحلتهم كما في أودو تمامًا.
 *
 *  الترتيب: خريطةُ أودو (الخدمةُ ثمّ التصنيف) ← نسخةُ الطوارئ.
 */
export const flowFor = (category, service, withCompanions = false) => {
  const svc = String(service || "").trim();
  // تجديدٌ في الخلفية بلا انتظار: القارئُ لا يدفع ثمنَ تقادُم الخريطة
  if (!ODOO_FLOW || Date.now() - ODOO_FLOW.at > FLOW_TTL) {
    if (!isTestMode()) Promise.resolve().then(warmFlowMap).catch(() => {});
  }
  const base = ODOO_FLOW?.services?.[svc]?.flow
    || (category && ODOO_FLOW?.categories?.[category]?.flow)
    || SERVICE_FLOW[svc] || FLOW[category] || FLOW.general;
  return withCompanions && !base.includes("companions")
    ? ["companions", ...base] : base;
};

/** الخريطةُ كما تُرسَل إلى الواجهة (window.Sq9flow) — أو نسخةُ الطوارئ. */
export const flowMapForClient = () => ({
  source: ODOO_FLOW ? "odoo" : "fallback",
  services: Object.fromEntries(Object.entries(
    ODOO_FLOW?.services || Object.fromEntries(
      Object.entries(SERVICE_FLOW).map(([k, v]) => [k, { flow: v, sla: 3 }])),
  ).map(([k, v]) => [k, { flow: v.flow, sla: v.sla }])),
  categories: Object.fromEntries(Object.entries(
    ODOO_FLOW?.categories || Object.fromEntries(
      Object.entries(FLOW).map(([k, v]) => [k, { flow: v, sla: 3 }])),
  ).map(([k, v]) => [k, { flow: v.flow, sla: v.sla }])),
  labels: ODOO_FLOW?.labels || null,
});

// حالات العهدة (hr.custody من Open HRMS + موديل الأدون) → نص عربي
const CUSTODY_STATE_AR = {
  draft: "مسودة", to_approve: "بانتظار الاعتماد", approved: "مُستلَمة",
  returned: "مُرجَعة", rejected: "مرفوضة",
  // ⚠️ «مفقودة» حالةٌ أضافها الأدون: بلاغُ الفقدان كان يُنشئ عهدةً ثانية
  //   بدل أن يسم الأولى، فتظهر على الموظف عهدتان وهو فقَدَ واحدة.
  lost: "مفقودة",
  assigned: "مُستلَمة", pending: "بانتظار الاعتماد",
};

// نسبة اكتمال الملف: تُحسب من أودو، وتُخبَّأ دقيقةً لكل مستخدم كي لا يكلّف
// كلُّ طلبٍ جديد ثلاث قراءات. تُمسح عند كل تغييرٍ يعرفه الخادم.
export const completionCache = new Map();

function mapCustody(rec) {
  const today = new Date().toISOString().slice(0, 10);
  const ret = rec.return_date || rec.renew_date || "";
  return {
    id: rec.id,
    // ⚠️ الأصلُ أوّلًا ثمّ الصنف: العهدةُ على أصلٍ بعينه تترك «ممتلك
    //   العهدة» فارغًا، فلو قُرئ الصنفُ أوّلًا لرأى الموظفُ رقمَ العهدة
    //   («CUST/0007») مكانَ اسم الحاسوب الذي في يده.
    name: rec.equipment_id?.[1] || rec.custody_property_id?.[1] || rec.name || "عهدة",
    equipmentId: rec.equipment_id?.[0] || 0,
    serial: rec.name || "",                       // رقم العهدة في أودو (Code)
    since: rec.date_request || "",
    returnDate: ret,
    purpose: rec.purpose || "",
    status: CUSTODY_STATE_AR[rec.state] || rec.state || "",
    // maint: قاربت أو تجاوزت تاريخ الإرجاع — تُبرز في الواجهة
    maint: !!(ret && ret <= today && !["returned", "lost"].includes(rec.state)),
    // العهدُ القابلةُ للإرجاع والصيانة: المستلَمةُ وحدَها — لا مُرجَعةٌ ولا مفقودة
    open: rec.state === "approved",
    // إقرار الموظف بالاستلام: مطلوبٌ لكل عهدةٍ مسلَّمة لم يُقرّ بها بعد
    acked: !!rec.sharqia_ack_on,
    ackOn: rec.sharqia_ack_on || "",
    ackRequired: rec.state === "approved" && !rec.sharqia_ack_on,
  };
}

// حالات طلب السلفة في Advanced Loan Management → نص عربي
const LOAN_STATE_AR = {
  draft: "مسودة", confirmed: "مؤكّدة", waiting: "بانتظار الاعتماد",
  approved: "معتمدة", disbursed: "مصروفة", rejected: "مرفوضة", closed: "مسدّدة",
};
function mapLoan(rec) {
  return {
    id: rec.name || String(rec.id), odooId: rec.id,
    type: rec.loan_type_id?.[1] || "سلفة",
    amount: rec.loan_amount || 0, months: rec.tenure || 0,
    interest: rec.interest_rate || 0, date: rec.date || "",
    status: LOAN_STATE_AR[rec.state] || rec.state || "",
  };
}

// ---------------------------------------------------------------------------
// سجل الحضور → شكل الشاشة.
//   أودو يخزّن check_in/check_out بتوقيت UTC، والموظف يقرأ ساعة الحائط عنده.
//   بلا تحويل تظهر بصمة التاسعة صباحًا سادسةً — والشاشة تقرأ in/out/status.
// ---------------------------------------------------------------------------
const WORK_TZ = process.env.PORTAL_TZ || "Asia/Riyadh";
const tzFmt = new Intl.DateTimeFormat("en-GB", {
  timeZone: WORK_TZ, hour12: false,
  year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
});
// ⚠️ وقتُ النصوص التي يقرؤها الموظف: اثنتا عشرةَ ساعةً بـ«ص/م» لا أربعًا
//   وعشرين. كان الإشعارُ يقول «21:00» وشاشةُ الجدول تقول «09:00 م» للوقت
//   نفسِه، فيظنّهما وقتين. والحسابُ الداخليُّ يبقى ٢٤ ساعةً (مفاتيحُ ومقارنات).
const tzShowFmt = new Intl.DateTimeFormat("ar-SA-u-nu-latn", {
  timeZone: WORK_TZ, hour: "2-digit", minute: "2-digit",
});
export function showTime(utc) {
  if (!utc) return "";
  const d = new Date(String(utc).replace(" ", "T") + "Z");
  if (Number.isNaN(d.getTime())) return "";
  return tzShowFmt.format(d);
}

function localParts(utc) {
  if (!utc) return null;
  // "2026-08-17 10:05:50" من أودو = UTC، وJS يحتاج صيغة ISO ليقرأها كذلك
  const d = new Date(String(utc).replace(" ", "T") + "Z");
  if (Number.isNaN(d.getTime())) return null;
  const p = Object.fromEntries(tzFmt.formatToParts(d).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, hhmm: `${p.hour}:${p.minute}` };
}

// تاريخ اليوم بتوقيت العمل لا بتوقيت UTC — الفارق ثلاث ساعات، وبه تُنسب
// بصمةُ أول الليل إلى اليوم السابق.
function todayLocal() {
  const p = Object.fromEntries(tzFmt.formatToParts(new Date()).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
}

// حدّ التأخير: بعده تُعدّ البصمة متأخرة (ساعة الحائط في مقر العمل)
const LATE_AFTER = "08:15";
const SHIFT_END = "16:00";
const toMin = (s) => { const [h, m] = String(s).split(":").map(Number); return h * 60 + m; };

function mapAttendance(rec) {
  const i = localParts(rec.check_in);
  const o = localParts(rec.check_out);
  let status = "منتظم";
  if (!o) status = "لم يسجل انصراف";
  else if (i && toMin(i.hhmm) > toMin(LATE_AFTER)) status = "تأخّر";
  return {
    id: rec.id,
    date: i?.date || "",
    in: i?.hhmm || "—",
    out: o?.hhmm || "—",
    hours: typeof rec.worked_hours === "number" ? Math.round(rec.worked_hours * 100) / 100 : null,
    status,
    manual: !!rec.x_manual,
    branch: rec.x_location_id?.[1] || "",
    within: !!rec.x_in_range,
    accuracy: rec.x_accuracy_m || 0,
    dist: rec.x_distance_m || 0,
    // الشاشة تحسب التأخير من 08:00 والخروج المبكّر من 16:00 — نمرّرهما معًا
    shiftStart: "08:00", shiftEnd: SHIFT_END,
  };
}

// حالة الإجازة في Odoo → نص عربي متوافق مع الواجهة
// «في انتظار المدير» كانت تُقال لكل حالة confirm، وهي في أودو تعني
// «بانتظار الاعتماد» أيًّا كان المعتمِد — قد يكون الموارد البشرية لا المدير.
const LEAVE_STATE_AR = {
  draft: "مسودة", confirm: "بانتظار الاعتماد", validate1: "بانتظار الموارد البشرية",
  validate: "معتمدة", refuse: "مرفوضة", cancel: "ملغاة",
};
// الحالات الثلاث التي تعني «لم يُبتّ فيها بعد» — الواجهة تعدّها في «قيد الانتظار»
const LEAVE_PENDING = ["draft", "confirm", "validate1"];
// طلبات الإجازة التي لم تكتمل موافقتها بعد — تُعرض في «سجل إجازاتي» بصفة
// «قيد الاعتماد» حتى لا يختفي طلبُ الموظف من سجله بين إرساله واعتماده.
async function pendingLeaveRequests(empId) {
  if (!empId) return [];
  const recs = await odoo.searchRead("sharqia.portal.request",
    [["employee_id", "=", empId], ["category", "=", "leave"],
      ["state", "not in", CLOSED_STATES]],
    await availableFields("sharqia.portal.request",
      ["name", "service", "sub_type", "date_from", "date_to", "days",
        "create_date", "current_stage", "description", "odoo_ref_id"]),
    { limit: 100, order: "create_date desc" });
  return recs
    // ما صار له سجل إجازة فعليّ يُقرأ من hr.leave لا من هنا (وإلا ظهر مرتين)
    .filter((r) => !r.odoo_ref_id)
    .map((r) => {
      const from = r.date_from || "";
      const to = r.date_to || from;
      const today = new Date().toISOString().slice(0, 10);
      return {
        id: r.name, odooId: null, requestId: r.name,
        type: r.sub_type || r.service || "إجازة",
        from, to,
        days: r.days || (from && to ? Math.round((new Date(to) - new Date(from)) / 864e5) + 1 : 0),
        status: r.current_stage ? `قيد الاعتماد · ${r.current_stage}` : "قيد الاعتماد",
        approver: "", started: !!(from && from <= today),
        ongoing: !!(from && to && from <= today && to >= today),
        submitted: (r.create_date || "").slice(0, 10) || from,
        reason: "", note: r.description || "",
        pending: true, closed: false, approved: false,
        fromRequest: true,          // الواجهة تفتح تفاصيل الطلب لا الإجازة
        lastActor: "", balanceAfter: null,
      };
    });
}

function mapLeave(rec) {
  const from = rec.request_date_from || rec.date_from;
  const to = rec.request_date_to || rec.date_to;
  const today = new Date().toISOString().slice(0, 10);
  return {
    id: "LV-" + String(rec.id).padStart(5, "0"), odooId: rec.id,
    type: rec.holiday_status_id?.[1] || "", from, to,
    days: rec.number_of_days,
    status: LEAVE_STATE_AR[rec.state] || rec.state,
    approver: rec.first_approver_id?.[1] || rec.second_approver_id?.[1] || "",
    // started: هل بدأت الإجازة فعلًا؟ كانت false دائمًا، فشاشة «قطع الإجازة
    // والعودة للعمل» ترفض كل إجازة برسالة «لم تبدأ بعد» — تعطيل كامل للخدمة.
    started: !!(from && from <= today),
    ongoing: !!(from && to && from <= today && to >= today),
    // شاشة سجل الإجازات تقرأ هذه الأربعة. غياب submitted كان يجعلها تنادي
    // Gt(undefined).split("-") فيسقط التطبيق كله إلى «حدث خطأ مؤقت».
    submitted: (rec.create_date || "").slice(0, 10) || from || "",
    // ⚠️ reason تعرضه الشاشة تحت عنوان «سبب الرفض» بخلفية حمراء، وكان يحمل
    // وصف الإجازة — فتقرأ «سبب الرفض: طلب إجازة اضطرارية»، وهو عنوان الطلب
    // لا سببَ رفضه. السبب الحقيقي في أودو حقلٌ اسمه notes («Reasons»)،
    // ولا يُملأ إلا حين يكتبه من رفض أو ألغى.
    reason: ["refuse", "cancel"].includes(rec.state) ? String(rec.notes || "").trim() : "",
    note: rec.private_name || rec.name || "",
    // decided/pending: الشاشة كانت تستنتج الحالة من النص العربي، فيكفي
    // تغيير كلمة ليختلّ العدّ. الحقل صريح ولا يعتمد على صياغة.
    pending: LEAVE_PENDING.includes(rec.state),
    closed: ["refuse", "cancel"].includes(rec.state),
    approved: rec.state === "validate",
    lastActor: rec.first_approver_id?.[1] || rec.second_approver_id?.[1] || "",
    balanceAfter: null,
  };
}

// ---------------------------------------------------------------------------
// مرحلة «المدير المباشر» بلا صاحب.
//   موظفٌ بلا مدير في أودو، أو مديرُه هو نفسه، أو مديره بلا حساب فعّال في
//   التطبيق بدورٍ يعتمد — في كلٍّ منها لا أحد يستطيع اعتماد هذه المرحلة أبدًا:
//   صاحب الطلب لا يعتمد لنفسه، والموارد البشرية تُمنع لأن المرحلة ليست
//   مرحلتها. فيعلق الطلب في «بانتظار المدير المباشر» إلى الأبد.
// ---------------------------------------------------------------------------
// ⚠️ و«hrm» معها: مديرُ الموارد البشرية يعتمد لفريقه كغيره، وغيابُه عن
//   القائمة كان يجعل مرحلةَ المدير لمرؤوسيه تُقرأ «شاغرة» فتُفتح لغيره.
const APPROVING_ROLES = ["manager", "hr", "hrm", "finance", "it", "admin"];

async function managerVacancy(empIds) {
  const ids = [...new Set(empIds.filter(Boolean))];
  const out = new Map();
  if (!ids.length) return out;
  // ⚠️ والمديرُ هنا بالتعريف الواحد: مديرُه المباشر **أو مديرُ قسمه** —
  //    وهو نفسُ ما تُبنى عليه شاشةُ «فريقي» ووارِدُ الطلبات وفحصُ
  //    `isLineManagerOf`. وكان يُقرأ `parent_id` وحدَه هنا، فمن لا أبَ له
  //    في الشجرة يُحكَم بأنّ مرحلةَ مديره **شاغرة** — فتُتخطّى تلقائيًّا
  //    (انظر التخطّي في request.get) وتعتمدها الموارد البشرية، **ومديرُ
  //    قسمه يرى الطلبَ في وارده ولا يُسأل عنه**. وهو نقضُ المرحلة التي
  //    وُجدت لرأيه. (٣٢٩ موظفًا في القاعدة، ولستّةٍ فقط مرؤوسون مباشرون.)
  const emps = await odoo.searchRead("hr.employee", [["id", "in", ids]],
    ["parent_id", "department_id"], { limit: 500 });
  const deptIds = [...new Set(emps.map((e) => e.department_id?.[0]).filter(Boolean))];
  const deptBoss = new Map();
  if (deptIds.length) {
    const ds = await odoo.searchRead("hr.department", [["id", "in", deptIds]],
      ["manager_id"], { limit: 200 });
    for (const d of ds) deptBoss.set(d.id, d.manager_id?.[0] || null);
  }
  // لكلِّ موظّفٍ من يصحّ أن يعتمد مرحلتَه: أبوه في الشجرة، ثمّ مديرُ قسمه.
  // ولا يُعَدُّ المرءُ مديرَ نفسِه — فلا اعتمادَ ذاتيّ.
  const bossOf = new Map(emps.map((e) => {
    const chain = [e.parent_id?.[0] || null, deptBoss.get(e.department_id?.[0]) || null];
    return [e.id, chain.filter((b) => b && b !== e.id)];
  }));
  const bosses = [...new Set([].concat(...bossOf.values()))];
  const able = new Set();
  if (bosses.length) {
    const accts = await odoo.searchRead("sharqia.portal.user",
      [["employee_id", "in", bosses], ["status", "=", "active"]],
      ["employee_id", "role"], { limit: 500 });
    for (const a of accts)
      if (APPROVING_ROLES.includes(a.role)) able.add(a.employee_id?.[0]);
  }
  for (const id of ids)
    out.set(id, !(bossOf.get(id) || []).some((b) => able.has(b)));
  return out;
}

// مرحلةٌ لا يحمل دورَها أحدٌ فعّال في التطبيق (مالية أو تقنية معلومات بلا
// مستخدم) تحبس الطلب كما تحبسه مرحلة المدير الشاغرة. الموارد البشرية
// والإدارة يفكّان الاحتباس، وهما البديل تنظيميًّا.
export async function stageRoleIsVacant(role) {
  if (!["finance", "it", "hr"].includes(role)) return false;
  try {
    const users = await odoo.searchRead("sharqia.portal.user",
      [["role", "=", role], ["status", "=", "active"]], ["id"], { limit: 1 });
    return users.length === 0;
  } catch (e) {
    console.warn("⚠️ تعذّر فحص مستخدمي المرحلة:", e.message);
    return false;
  }
}

// ---------------------------------------------------------------------------
// نطاقُ الاعتماد: أبوابُ الطلبات التي يعتمدها هذا المستخدم وحدَها.
//   الدورُ يعطيه المرحلة، والنطاقُ يعطيه البابَ. وثلاثةٌ يحملون دور
//   «موارد بشرية» يعتمد كلُّ واحدٍ منهم كلَّ شيء ما لم تُقسَّم الأبوابُ
//   بينهم في بطاقته في أودو.
//   وفارغٌ = بلا قصر، وهو الأصل: فلا ينقلب الصمتُ منعًا.
//   ويُخبَّأ دقيقتين — قسمةٌ تتغيّر مرّةً في الشهر لا تُقرأ مع كلّ ضغطة.
// ---------------------------------------------------------------------------
const apCatCache = new Map();

export async function approveCategoriesFor(login) {
  const key = String(login || "").trim().toLowerCase();
  if (!key) return [];
  const hit = apCatCache.get(key);
  if (hit && Date.now() - hit.at < 120 * 1000) return hit.cats;
  try {
    const cats = (await odoo.execKw("sharqia.portal.user",
      "sharqia_approve_cats_for_login", [key])) || [];
    apCatCache.set(key, { at: Date.now(), cats });
    return cats;
  } catch (e) {
    // موديولٌ أقدم لا يعرف الدالة: لا يُغلق بابُ الاعتماد بسبب غيابها
    console.warn("⚠️ تعذّرت قراءة نطاق الاعتماد:", e.message);
    return [];
  }
}

// هل الفاعلُ مديرٌ لصاحب الطلب — مباشرًا أو فوقه في السلسلة؟
//   سلسلةُ الإدارة لا المباشرُ وحده: مديرُ الإدارة يعتمد لموظفٍ تحت رئيس
//   قسمٍ يتبعه، وهو ما يقع فعلًا حين يغيب رئيسُ القسم.
export async function isLineManagerOf(actorEmpId, empId) {
  const actor = toEmpId(actorEmpId);
  const target = toEmpId(empId);
  if (!actor || !target || actor === target) return false;
  try {
    let node = target;
    const seen = new Set([target]);
    let dept = 0;
    for (let hop = 0; hop < 12; hop++) {
      const [e] = await odoo.searchRead("hr.employee", [["id", "=", node]],
        ["parent_id", "department_id"], { limit: 1 });
      if (hop === 0) dept = e?.department_id?.[0] || 0;
      const boss = e?.parent_id?.[0];
      if (!boss || seen.has(boss)) break;
      if (boss === actor) return true;
      seen.add(boss);
      node = boss;
    }
    // ⚠️ ومديرُ القسم مديرٌ لمن فيه وإن لم يكن أباه في شجرة الإدارة:
    //    شاشةُ «فريقي» ووارِدُ الطلبات يعرضان له موظفي قسمه، فلو وقف
    //    الاعتمادُ على سلسلة `parent_id` وحدَها لرأى الطلبَ على مكتبه
    //    ولا زرَّ له — وهو من يُسأل عن الرجل. فالتعريفُ واحدٌ في
    //    الشاشة والوارد والاعتماد (hr.department.manager_id)،
    //    ومطابقٌ لما في الأدون (_actor_is_line_manager).
    // ⚠️ والقسمُ بفروعه: إدارةٌ تحتها أقسامٌ يملكها مديرُها كلَّها، وهو ما
    //    تعرضه له شاشةُ «فريقي» (child_of). فلولا هذا رأى الرجلَ في فريقه
    //    ولا زرَّ اعتمادٍ له.
    if (dept) {
      const mine = await managedDepartmentIds(actor);
      if (mine.includes(dept)) return true;
      if (mine.length && await odoo.execKw("hr.department", "search_count",
        [[["id", "=", dept], ["id", "child_of", mine]]])) return true;
    }
    return false;
  } catch (e) {
    // تعذّرت القراءة: لا يُفتح الاعتماد بناءً على مجهول
    console.warn("⚠️ تعذّر فحص سلسلة الإدارة:", e.message);
    return false;
  }
}
// ---------------------------------------------------------------------------
// من يُؤذن له بقراءة طلبٍ بعينه.
//
// ⚠️ الرقمُ في الرابط ليس إذنًا. كان بابُ القراءة يُفتح بالدور وحده (كلُّ من
// يعتمد شيئًا يقرأ كلَّ شيء)، فمديرُ قسمٍ لا طلبَ له قرأ تسعةً وعشرين طلبًا
// لموظفين لا يعرفهم بتبديل الرقم من ١ إلى ٣٠ — وفيها بلاغٌ سريٌّ وتسعةٌ
// بمرفقات. والمنعُ في الشاشة ليس منعًا: الرقمُ يُرسل بغيرها.
//
// فالإذنُ أربعة أبوابٍ لا غير:
//   ١) صاحبُ الطلب.
//   ٢) مرافقٌ مرشَّحٌ فيه (مهمّةُ عملٍ باسمه تُبنى عليها غيبتُه).
//   ٣) الموارد البشرية وإدارةُ النظام — وهم أصحابُ الملفّ كلِّه.
//   ٤) معتمِدٌ في مرحلةٍ جاريةٍ أو مرحلةٍ مضت من مسار هذا الطلب بعينه:
//      بدورِه، أو بإدارته قسمًا تُعتمد عنده المرحلة، أو بكونه المديرَ
//      المباشرَ لصاحبه حين تكون مرحلةُ المدير في مساره.
//
// وما لم يأتِ من أحدها فالجوابُ «غير موجود» لا «ممنوع»: الرمزُ ٤٠٣ يُثبت
// للمجرِّب أنّ الرقمَ صحيحٌ فيَعُدّ، و٤٠٤ لا يقول شيئًا.
//
// ومراحلٌ لم تبلغه بعد لا تفتح له الطلب: المالية في مسار العهدة آخرُها،
// فلا تقرأ عهدةً ما زالت عند المدير. ومن مضت مرحلتُه يبقى قارئًا — اعتمده
// فله أن يرجع إليه.
// ---------------------------------------------------------------------------
const READ_ALL_ROLES = ["hr", "hrm", "admin"];
const READ_STAGE_ROLES = ["manager", "hr", "hrm", "finance", "it", "admin"];

export async function canReadRequest(user, rec) {
  const empId = toEmpId(user?.odooEmployeeId);
  const role = String(user?.role || "employee");
  const owner = Array.isArray(rec?.employee_id)
    ? rec.employee_id[0] : toEmpId(rec?.employee_id);

  if (empId && owner && owner === empId) return true;                 // ١
  // ⚠️ والبلاغُ السريُّ لا يقرؤه إلّا صاحبُه ومُستقبِلُه — ولو كان
  //   القارئُ من الموارد البشرية. وهذا **قبل** READ_ALL_ROLES عمدًا:
  //   ذلك البابُ هو الذي كان يفتحه لكلِّ من يحمل الدور.
  if (rec?.confidential) return await isConfidentialReader(user);
  const comp = Array.isArray(rec?.companion_ids) ? rec.companion_ids : [];
  if (empId && comp.includes(empId)) return true;                     // ٢
  if (READ_ALL_ROLES.includes(role)) return true;                     // ٣
  // ومديرُ المرافق ينتظر اعتمادَ انتدابِ موظفه، فالطلبُ في صندوقه وليس هو
  // مديرَ صاحبِ الطلب — قراءةٌ واحدةٌ للمهمّات وحدَها، لا لكلِّ طلب.
  if (empId && comp.length && rec?.id) {
    const [ln] = await odoo.searchRead("sharqia.portal.mission.companion",
      [["request_id", "=", rec.id], ["manager_id", "=", empId]], ["id"], { limit: 1 });
    if (ln) return true;
  }
  if (!READ_STAGE_ROLES.includes(role) || !empId) return false;

  // بابُ الاعتماد المقصور يقصر القراءةَ معه: من لا يعتمد بابَ «الإجازات»
  // لا يقرأ طلباتها. وفارغٌ = بلا قصر، وهو الأصل.
  const cats = await approveCategoriesFor(user?.login);
  if (cats.length && rec?.category && !cats.includes(rec.category)) return false;

  const flow = flowFor(rec?.category, rec?.service, comp.length > 0);
  const state = String(rec?.state || "");
  const here = state === "submitted" ? 0 : flow.indexOf(state);
  // مغلقٌ: مسارُه كلُّه مضى. ومرحلةٌ لا نعرفها: أضيقُ الاحتمالين — الأولى.
  const seen = CLOSED_STATES.includes(state) ? flow
    : flow.slice(0, (here < 0 ? 0 : here) + 1);
  const stages = new Set(seen.filter((s) => s !== "done" && s !== "employee"));

  if (role !== "manager" && stages.has(role)) return true;
  if (stages.has("manager") && await isLineManagerOf(empId, owner)) return true;
  // قراءةٌ واحدةٌ للمراحل التي يملكها بإدارته، لا قراءةٌ لكلِّ مرحلة
  const dept = await ownedStagesByDepartment(empId);
  for (const s of stages) if (dept.has(s)) return true;
  return false;
}

/** يقرأ الطلبَ من أودو ويفحص الإذن — أو يرمي «غير موجود». */
export async function readRequestIfAllowed(user, id, extraFields = []) {
  const num = /^\d+$/.test(String(id || "")) ? Number(id) : null;
  const domain = num ? [["id", "=", num]] : [["name", "=", String(id || "")]];
  const fields = [...new Set(["employee_id", "category", "service", "state",
    "name", "confidential", "companion_ids", ...extraFields])];
  const [rec] = await odoo.searchRead("sharqia.portal.request", domain, fields,
    { limit: 1 });
  if (!rec) return null;
  return (await canReadRequest(user, rec)) ? rec : null;
}


// شركةُ الموظف — تُقرأ مرّةً وتبقى. وهي لا تتبدّل في عمر الجلسة، ونداءُ
// أنواع الإجازات يجري في كلِّ إقلاعٍ للشاشة فلا يُحمَّل قراءةً زائدة.
const empCompany = new Map();
export async function employeeCompany(empId) {
  const id = toEmpId(empId);
  if (!id) return 0;
  if (empCompany.has(id)) return empCompany.get(id);
  let company = 0;
  try {
    const [e] = await odoo.searchRead("hr.employee", [["id", "=", id]],
      ["company_id"], { limit: 1 });
    company = e?.company_id?.[0] || 0;
  } catch (e) {
    console.warn("⚠️ تعذّرت قراءة شركة الموظف:", e.message);
    return 0;                       // بلا شركةٍ = بلا قصرٍ، لا قائمةٌ فارغة
  }
  empCompany.set(id, company);
  return company;
}

export async function managerStageIsVacant(empId) {
  const id = toEmpId(empId);
  if (!id) return true;
  try {
    return (await managerVacancy([id])).get(id) !== false;
  } catch (e) {
    // تعذّرت القراءة: لا نفتح الاعتماد على مصراعيه بناءً على مجهول
    console.warn("⚠️ تعذّر فحص وجود مدير مباشر:", e.message);
    return false;
  }
}

// ---------------------------------------------------------------------------
// إجازةٌ فوق إجازة: يُمنع الطلب قبل إنشائه لا بعد اعتماده.
//   أودو يرفض إجازةً تتداخل مع أخرى قائمة، لكن الرفض كان يقع متأخرًا — عند
//   الاعتماد — فيمرّ الطلب في المسار كله ثم تفشل المزامنة، ويبقى في أودو
//   سجلٌّ بمدة صفر لا يُعتمد أبدًا ولا يفهم الموظف سببه.
// ---------------------------------------------------------------------------
const LEAVE_BLOCKING = ["draft", "confirm", "validate1", "validate"];

async function assertNoLeaveOverlap(params, empId) {
  if (String(params?.category || "") !== "leave" || !empId) return;
  // خدمة «تعديل إجازة معتمدة» تُغيّر إجازةً قائمة، فتداخلها معها متوقَّع
  if (/تعديل\s*إجازة/.test(String(params?.service || ""))) return;
  const ex = params?.extra || {};
  const from = String(params?.from || ex.from || "").slice(0, 10);
  const to = String(params?.to || ex.to || from).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) return;

  const clash = await odoo.searchRead("hr.leave",
    [["employee_id", "=", empId], ["state", "in", LEAVE_BLOCKING],
      ["request_date_from", "<=", to], ["request_date_to", ">=", from]],
    ["holiday_status_id", "request_date_from", "request_date_to", "state"], { limit: 1 });
  if (clash.length) {
    const c = clash[0];
    const how = c.state === "validate" ? "معتمدة" : "قيد الانتظار";
    throw new Error(
      `لديك ${c.holiday_status_id?.[1] || "إجازة"} ${how} من ${c.request_date_from} إلى ${c.request_date_to} ` +
      "تتداخل مع هذه الفترة. اختر تواريخ أخرى، أو عدّل الإجازة القائمة من «تعديل إجازة معتمدة».");
  }
  // ⚠️ والطلبات المفتوحة أيضًا: قيد hr.leave لا يُنشأ إلا عند إغلاق الطلب
  // منفَّذًا، فطلبان بالتواريخ نفسها يمرّان معًا ما دام أوّلهما لم يُعتمد
  // بعد — ثم يُرفض أحدهما عند التنفيذ وقد قطع مسار الاعتماد كلَّه.
  const pend = await odoo.searchRead("sharqia.portal.request",
    [["employee_id", "=", empId], ["category", "=", "leave"],
      ["state", "not in", CLOSED_STATES],
      ["date_from", "<=", to], ["date_to", ">=", from]],
    ["name", "service", "date_from", "date_to"], { limit: 1 });
  if (pend.length) {
    const p = pend[0];
    throw new Error(
      `لديك طلب ${p.service || "إجازة"} (${p.name}) قيد الاعتماد من ${p.date_from} إلى ${p.date_to} ` +
      "يتداخل مع هذه الفترة. انتظر البتّ فيه أو ألغِه قبل رفع طلبٍ جديد.");
  }
}

// إجازةُ الحج مرّةً واحدةً في مدّة الخدمة — نظامُ العمل يمنحها مرّة، وكان
// الشرط تنبيهًا مكتوبًا في الشاشة لا قيدًا يُفحص، فيُقبل طلبها كلَّ عام.
// فتراتُ إيقاف طلبات الإجازة تُعرَّف في أودو (sharqia.leave.blackout)، وتُقرأ
// هنا قبل إنشاء الطلب. والمنعُ من أصله خيرٌ من رفضٍ بعد الرفع: الرفضُ يبقى
// أثرًا في سجلّ الموظف وكأنّه أخطأ، وإنّما أُغلق البابُ في وجهه.
async function assertLeaveWindowOpen(params, empId) {
  if (String(params?.category || "") !== "leave" || !empId) return;
  const ex = params?.extra || {};
  const from = String(params?.from || ex.from || "").slice(0, 10);
  const to = String(params?.to || ex.to || from).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from)) return;
  let msg = "";
  try {
    msg = await odoo.execKw("sharqia.leave.blackout", "sharqia_check",
      [empId, from, to || from, ex.leaveTypeId || params?.leaveTypeId || false]);
  } catch (e) {
    // الموديول لم يُحدَّث بعد — لا يُمنع الموظف بسبب نقصٍ عندنا
    console.warn("⚠️ تعذّرت قراءة فترات الإيقاف:", e.message);
    return;
  }
  if (msg) throw new Error(msg);
}

// ===========================================================================
// التعرّف على الوجه في البصمة
//
// ⚠️ المقارنةُ في أودو لا هنا ولا في الجهاز: الجهازُ يصوّر ويستخرج المتّجه،
//    والخادمُ يمرّره إلى `sharqia_face_match` فيحكم. ولو حكم الجهازُ لأرسل
//    «تطابق: نعم» بنداءٍ مباشرٍ بلا كاميرا.
//
// ⚠️ وتحدّي الحيوية (رمشة أو لفّةُ رأس) لا يُصدَّق بعلَمٍ من الجهاز: العَلَمُ
//    يُرسَل بيدٍ كما يُرسَل بالكاميرا. فالخادمُ يُصدِر تحدّيًا موقَّعًا قصيرَ
//    الأجل، والجهازُ يردّه معه، ويُفحَص التوقيعُ والأجلُ ويُستهلَك مرّةً
//    واحدة. وهذا لا يمنع كلَّ تحايلٍ — صورةٌ متحرّكةٌ أمام الكاميرا تمرّ —
//    لكنّه يمنع أرخصَه وأشيعَه: نداءٌ مكتوبٌ بلا كاميرا أصلًا.
// ===========================================================================
const FACE_CHALLENGE_TTL = 120;              // ثانيةً: وقتُ رمشةٍ لا وقتُ رحلة
const faceUsedChallenges = new Map();        // jti ⇒ انتهاءُ صلاحيته

function faceSweepUsed() {
  const now = Date.now();
  for (const [k, exp] of faceUsedChallenges) if (exp < now) faceUsedChallenges.delete(k);
}

/** تحدٍّ موقَّعٌ قصيرُ الأجل — يُصدره الخادم ويردّه الجهاز مع البصمة. */
export function issueFaceChallenge(user) {
  const kinds = ["blink", "turn"];
  const kind = kinds[Math.floor(Math.random() * kinds.length)];
  const jti = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
  const token = signToken({
    sub: String(user?.id || user?.login || "?"), face: kind, jti,
    exp: Math.floor(Date.now() / 1000) + FACE_CHALLENGE_TTL,
  });
  return { kind, token, ttl: FACE_CHALLENGE_TTL };
}

/** يُثبت أنّ التحدّي من عندنا، ولم ينتهِ، ولم يُستعمل من قبل. */
function faceChallengeOk(user, token) {
  if (!token) return false;
  const p = verifyToken(String(token));
  if (!p || !p.face || !p.jti) return false;
  if (String(p.sub) !== String(user?.id || user?.login || "?")) return false;
  faceSweepUsed();
  if (faceUsedChallenges.has(p.jti)) return false;      // لا يُستعمل مرّتين
  faceUsedChallenges.set(p.jti, Date.now() + FACE_CHALLENGE_TTL * 1000);
  return true;
}

/**
 * يتحقّق من وجه صاحب البصمة. لا يرمي أبدًا — البصمةُ تُسجَّل على كلّ حال،
 * وإنّما تُوسَم. ورميُها كان يعني موظفًا واقفًا في بابه لا يستطيع البصم
 * لأنّ إضاءةَ الممرّ ضعيفة.
 *
 * يردّ `{ vals, out }`: `vals` حقولُ أودو التي تُكتب على السجلّ، و`out` ما
 * يُقال لصاحب الجهاز.
 */
async function verifyFace(empId, params, ctx) {
  const none = { vals: {}, out: null };
  try {
    const [emp] = await odoo.searchRead("hr.employee", [["id", "=", empId]],
      await availableFields("hr.employee",
        ["sharqia_smart_att", "sharqia_face_enrolled", "sharqia_face_consent_on"]),
      { limit: 1 });
    if (!emp) return none;

    // ⚠️ الغلافُ العامّ لا الدالّةُ الخاصّة: أودو يمنع نداءَ ما يبدأ بشرطةٍ
    //    سفليةٍ عن بُعد، فنداؤها يُردّ بخطأٍ لا يفهمه صاحبُ الجهاز.
    //    وبلا وسائطَ البتّة: `@api.model` — انظر `warmFlowMap` أعلاه.
    const conf = await odoo.execKw("hr.employee", "sharqia_face_conf", []);
    // الميزةُ مطفأةٌ، أو الموظفُ ليس من أهل «الحضور الذكي» → لا تحقُّقَ ولا وسم
    if (!conf?.enabled || !emp.sharqia_smart_att) return none;

    const mark = (state, note, score = 0, photo = null) => ({
      vals: {
        sharqia_face_state: state,
        sharqia_face_score: score,
        ...(note ? { sharqia_face_note: String(note).slice(0, 120) } : {}),
        ...(photo ? { sharqia_face_photo: photo,
          sharqia_face_photo_on: isoToOdooDt(new Date().toISOString()) } : {}),
      },
      out: { state, score, note: note || "" },
    });

    // ⚠️ من لم يوافق أو لم يُسجَّل وجهُه بعدُ لا يُمنع من البصم: الميزةُ
    //    تُفعَّل على المنشأة كلِّها في يومٍ واحد، والتسجيلُ يتدرّج. فيُوسَم
    //    «بدون تحقّق وجه» ويُدعى إلى التسجيل في ردّ النداء.
    if (!emp.sharqia_face_consent_on) return mark("skipped", "بلا موافقة");
    if (!emp.sharqia_face_enrolled) return mark("skipped", "لم يُسجَّل وجهُه بعد");

    // الجهازُ القديم: لا كاميرا، أو لم تُحمَّل المكتبة
    if (params?.faceUnavailable) {
      return mark("skipped", String(params.faceReason || "تعذّر التحقّق على الجهاز"));
    }

    const vec = Array.isArray(params?.faceEmbedding) ? params.faceEmbedding : null;
    if (!vec) return mark("skipped", "لم تصل بصمةُ وجه");

    if (!faceChallengeOk(ctx?.user, params?.faceChallenge)) {
      // ⚠️ تحدٍّ مفقودٌ أو منتهٍ أو مُعادٌ استعمالُه: لا يُقبل بوصفه تطابقًا،
      //    ولا يُسقِط البصمة. يُراجَع بشرٌ ما لا يُثبته الجهاز.
      return mark("review", "تحدّي الحيوية غير صالح", 0,
        params?.facePhoto || null);
    }

    const res = await odoo.execKw("hr.employee", "sharqia_face_match",
      [[empId], vec]);
    const matched = Array.isArray(res) ? !!res[0] : false;
    const score = Array.isArray(res) ? Number(res[1]) || 0 : 0;
    const why = Array.isArray(res) ? String(res[2] || "") : "";
    if (matched) return mark("ok", "", score);
    return mark("review", why === "ok" ? "درجةُ التطابق دون العتبة" : why,
      score, params?.facePhoto || null);
  } catch (e) {
    // ⚠️ عطلٌ عندنا لا يمنع موظفًا من البصم، ولا يُسجَّل تطابقًا كاذبًا.
    console.warn("⚠️ تعذّر التحقّق من الوجه:", e.message);
    return { vals: { sharqia_face_state: "skipped",
      sharqia_face_note: "تعذّر التحقّق على الخادم" },
    out: { state: "skipped", score: 0, note: "تعذّر التحقّق على الخادم" } };
  }
}

// ⚠️ قيدُ المكان للبصمة وحدَها.
//
//   كان الاعتمادُ يُمنع من خارج موقع العمل: ثلاثُ دوالٍّ تقرأ مفتاحًا من
//   الإعدادات وقائمةَ مستثنَين من بطاقات المستخدمين، ثمّ تُطابق الموقعَ
//   بالنطاقات. وقرَّرت الإدارةُ أنّ المعتمِدين يعتمدون من أيِّ مكان:
//   المديرُ في اجتماعٍ خارج المصنع، والماليةُ في البنك، ومديرُ الموارد
//   في جولة — وتعليقُ طلبِ موظفٍ حتى يعود أحدُهم إلى مكتبه ليس قيدًا
//   على المعتمِد بل على صاحب الطلب.
//
//   فحُذف القيدُ من مسار الاعتماد كلِّه، وبقي حيث يعني شيئًا: البصمةُ
//   (attendance.punch) — فهي وحدَها ما يُثبت الحضورَ في مكانه.
//
// ⚠️ وتقديمُ الطلبات لم يكن مقيَّدًا أصلًا، ولا يُقيَّد.

// ---------------------------------------------------------------------------
// مواعيدُ كلِّ إجازةٍ بحسب طبيعتها
//
// ⚠️ ثلاثةُ أنواعٍ لا يصحّ فيها أيُّ تاريخ، وكانت تُقبل بأيّ تاريخ:
//   • الحجُّ موسمٌ معلوم، وطلبُه في رمضان ليس حجًّا.
//   • الاضطراريةُ سببُها طارئٌ وقع اليوم — والطارئُ لا يُجدوَل بعد أسبوع،
//     ومن جدوله فإجازتُه سنوية.
//   • المرضيةُ من التطبيق يومان بحدّ أقصى؛ وما زاد يحتاج تقريرًا وقرارًا من
//     الموارد البشرية لا ضغطةً في شاشة.
// والفحصُ هنا على الخادم لا في الشاشة: الواجهةُ تُتجاوَز بنداءٍ مباشر.
// ---------------------------------------------------------------------------
const ymd = (d) => {
  const t = new Date(d.getTime() - d.getTimezoneOffset() * 60000);
  return t.toISOString().slice(0, 10);
};
// «اليوم» بتوقيت الرياض لا بتوقيت الخادم: الخادم يعمل على UTC، فمن يطلب
// إجازةً اضطراريةً بعد الثالثة فجرًا بتوقيت الرياض كان تاريخُه عند الخادم
// يومَ أمس — فيُردّ طلبُه لأنّ «اليوم» عندنا غيرُ «اليوم» عنده.
const riyadhToday = () => ymd(new Date(Date.now() + 3 * 3600 * 1000));

function leaveDates(params) {
  const ex = params?.extra || {};
  const from = String(params?.from || ex.from || "").slice(0, 10);
  const to = String(params?.to || ex.to || from).slice(0, 10);
  const ok = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s);
  return ok(from) ? { from, to: ok(to) ? to : from } : null;
}

function leaveKind(params) {
  return String(params?.service || "") + " " + String(params?.extra?.leaveType || "");
}

let HAJJ_WIN = { at: 0, val: null };
async function hajjWindow() {
  if (Date.now() - HAJJ_WIN.at < 60000 && HAJJ_WIN.val) return HAJJ_WIN.val;
  let val = { from: "", to: "" };
  try {
    const [f, t] = await Promise.all([
      odoo.execKw("ir.config_parameter", "get_param", ["sharqia_portal.hajj_from"]),
      odoo.execKw("ir.config_parameter", "get_param", ["sharqia_portal.hajj_to"]),
    ]);
    val = { from: isoDate(f), to: isoDate(t) };
    // ⚠️ قيمةٌ مكتوبةٌ لا تُقرأ تُقال ولا تُبتلع: سقوطُ القيد في صمتٍ هو
    // ما مرّر طلبَ حجٍّ خارج موسمه، وصاحبُ الإعداد يظنّه قائمًا.
    for (const [k, raw] of [["من", f], ["إلى", t]]) {
      if (String(raw || "").trim() && !isoDate(raw)) {
        console.warn(`⚠️ موسم الحج «${k}» مكتوبٌ بصيغةٍ لا تُقرأ: ${raw} — القيد معطّل.`);
      }
    }
  } catch (e) {
    console.warn("⚠️ تعذّرت قراءة موسم الحج:", e.message);
  }
  HAJJ_WIN = { at: Date.now(), val };
  return val;
}

/** إجازةُ الحج لا تُطلب إلا داخل موسمه — وموسمُه تضبطه الموارد البشرية. */
async function assertHajjSeason(params, empId) {
  if (String(params?.category || "") !== "leave" || !empId) return;
  if (!leaveKind(params).includes("حج")) return;
  const d = leaveDates(params);
  if (!d) return;
  const w = await hajjWindow();
  // بلا فترةٍ مضبوطة لا قيد: موسمُ الحجّ يُعلَن سنويًّا، ومنعُ الجميع لأنّ
  // أحدًا لم يكتب تاريخًا بعدُ يوقف حقًّا لا يملك النظامُ إيقافه.
  if (!w.from || !w.to) return;
  if (d.from < w.from || d.to > w.to) {
    throw new Error(
      `إجازة الحج تُطلب داخل موسم الحج وحده: من ${w.from} إلى ${w.to}. ` +
      `وتواريخُك من ${d.from} إلى ${d.to}. عدّلها، أو اطلب إجازةً سنوية.`);
  }
}

/** الاضطرارية: يومُها هو اليوم — لا قبله ولا بعده. */
function assertUrgentSameDay(params, empId) {
  if (String(params?.category || "") !== "leave" || !empId) return;
  if (!/اضطرار/.test(leaveKind(params))) return;
  const d = leaveDates(params);
  if (!d) return;
  const today = riyadhToday();
  if (d.from !== today || d.to !== today) {
    throw new Error(
      `الإجازة الاضطرارية ليومها وحده (${today}). ` +
      "لِما بعده اطلب إجازةً سنوية، ولِما مضى راجع الموارد البشرية.");
  }
}

/** المرضية من التطبيق: اليوم وغدٌ لا أكثر. */
function assertSickWindow(params, empId) {
  if (String(params?.category || "") !== "leave" || !empId) return;
  const kind = leaveKind(params);
  if (!/مرضي/.test(kind) || /تعديل\s*إجازة/.test(String(params?.service || ""))) return;
  const d = leaveDates(params);
  if (!d) return;
  const today = riyadhToday();
  const tomorrow = ymd(new Date(Date.now() + 3 * 3600 * 1000 + 86400000));
  if (d.from < today) {
    throw new Error(
      `الإجازة المرضية لا تُطلب بأثرٍ رجعيّ (${d.from} مضى). ` +
      "راجع الموارد البشرية بتقريرك.");
  }
  if (d.from > tomorrow || d.to > tomorrow) {
    throw new Error(
      `الإجازة المرضية من التطبيق ليومين: ${today} و${tomorrow}. ` +
      "ولِما زاد راجع الموارد البشرية بالتقرير الطبي.");
  }
}

// ---------------------------------------------------------------------------
// الطلبُ العامّ: عنوانٌ وتفاصيلُ مكتوبة
//
// ⚠️ عنوانُ الطلب يُبنى آليًّا من اسم الخدمة حين لا يُكتب، فلا يخرج فارغًا
// أبدًا — ولذلك لم يُكتشف العيب: تصل الموارد البشرية «طلب موارد بشرية عام»
// وجسمُه خالٍ، فلا يعرف من يقرؤه ما المطلوب ولا من يسأل. والطلبُ العامّ
// بابٌ لما لا بابَ له، فهو أحقُّ الأبواب بأن يُشترط فيه الكلام.
// ---------------------------------------------------------------------------
const DESC_MIN = 10;

// ⚠️ والعنوانُ لم يَعُد يُكتب: صار يُبنى من اسم الخدمة ويُعرَض للقراءة لا
//    للتعديل (بطلب المالك)، فسقط شرطُه. وبقي شرطُ الجسم وحدَه، وهو الذي
//    يحمل المعنى: «طلب موارد بشرية عام» بجسمٍ خالٍ لا يقول شيئًا.
function assertGeneralHasBody(params) {
  if (String(params?.category || "") !== "general") return;
  const desc = String(params?.desc || params?.description || "").trim();
  if (desc.length < DESC_MIN)
    throw new Error(`اكتب تفاصيلَ طلبك (${DESC_MIN} أحرفٍ على الأقل) — `
      + "من يقرؤه لا يعرف المطلوب بلا بيان.");
}

// ⚠️ وكان العنوانُ يُشترط أن يخالف اسمَ الخدمة — والشاشةُ نفسُها هي التي
// تملؤه باسم الخدمة! فيملأ الموظفُ النموذجَ كلَّه ثمّ يُردّ بـ«لا يكفي اسمُ
// الخدمة» على نصٍّ لم يكتبه. والقاعدةُ لم تكن موحَّدةً أيضًا: شاشةُ الإجازة
// تقبل العنوانَ المعبَّأ نفسَه وشاشةُ الطلب العامّ تردّه.
//
// فصار العنوانُ اختياريًّا في الشاشتين، والشرطُ على **الجسم** لا على العنوان
// (وهو الذي يُعرف منه المطلوبُ أصلًا). وإذا لم يُكتب عنوانٌ يُبنى من أوّل
// سطرٍ من التفاصيل — فتصل الموارد البشرية بعنوانٍ يقول شيئًا لا بـ«طلب عام».
const TITLE_MAX = 200;
export function smartTitle(params) {
  const svc = String(params?.service || "").trim();
  const title = String(params?.title || "").trim();
  const meaningful = title && title !== svc && title !== `طلب ${svc}`;
  if (meaningful) return title.slice(0, TITLE_MAX);
  const desc = String(params?.desc || params?.description || "").trim();
  const head = desc.split(/[\n\r.؟!]/)[0].trim();
  if (head.length >= DESC_MIN) {
    const cut = head.slice(0, 80);
    return (cut.length < head.length ? cut.replace(/\s+\S*$/, "") + "…" : cut)
      + (svc ? ` — ${svc}` : "");
  }
  return title || svc;
}

// ---------------------------------------------------------------------------
// حدودُ الطول — في الخادم لا في الشاشة وحدَها.
//
// ⚠️ «سبب الإجازة» قبِل ٦٤١٢ حرفًا في الاختبار، فيُكتب في وصف الطلب ويُطبع
// في نموذجٍ ورقيٍّ لا يحمله، ويُرسَل في إشعارٍ لا يحتمله. والحدُّ في الشاشة
// حدٌّ للمهذَّب وحدَه: من يرسل بغيرها يتجاوزه.
// ---------------------------------------------------------------------------
const DESC_MAX = 1000;
function assertTextLimits(params) {
  const title = String(params?.title || "");
  if (title.length > TITLE_MAX)
    throw new Error(`العنوان طويل — الحدّ ${TITLE_MAX} حرفًا (كتبتَ ${title.length}).`);
  const desc = String(params?.desc || params?.description || "");
  if (desc.length > DESC_MAX)
    throw new Error(`النصّ طويل — الحدّ ${DESC_MAX} حرفًا (كتبتَ ${desc.length}). `
      + "اختصر، وأرفق ما يطول في مرفق.");
  // وتفاصيلُ النموذج: كلُّ حقلٍ نصيٍّ بالحدّ نفسِه، ويُسمّى في الرسالة
  walkDetails(params?.extra ?? {}, "", (label, val) => {
    if (typeof val === "string" && val.length > DESC_MAX)
      throw new Error(`«${label || "حقل"}» طويل — الحدّ ${DESC_MAX} حرفًا `
        + `(كتبتَ ${val.length}).`);
  });
}

// ---------------------------------------------------------------------------
// شكلُ الجوّال والبريد — في الخادم لا في الشاشة وحدَها
//
// ⚠️ الشاشةُ تُنقّي ما يُكتب في حقل الأرقام وتحدّ طولَه، ولا تفحص شيئًا عند
// الإرسال: جوّالٌ من خمسة أرقامٍ يمرّ، والبريدُ حقلُ نصٍّ حرٍّ بلا نمط. ثمّ
// يُكتب الرقمُ الناقص في بطاقة الموظف فلا يُبلَّغ صاحبُه بشيء.
//
// ولا يُفتَّش عن مفتاحٍ بعينه: الشاشاتُ ترسل الحقلَ باسمٍ (new) أو بسطرٍ له
// label، فيُمشى على التفاصيل كلِّها ويُحكم بما يقوله الاسمُ عن محتواه.
// ---------------------------------------------------------------------------
// ⚠️ والجوّالُ يُفرَّق عن «رقم الاتصال»: الأوّلُ صيغةٌ واحدةٌ معروفة
// (05 وثمانيةُ أرقام)، والثاني قد يكون هاتفَ بيتٍ أو مكتبٍ أو رقمًا
// دوليًّا — فإلزامُه بصيغة الجوّال يردّ رقمًا صحيحًا. وهو حقلُ «رقم
// التواصل أثناء الإجازة»: من سافر تركَ رقمَ فندقٍ أو أهلٍ لا جوّالَه.
const MOBILE_KEY = /جوّ?ال|موبايل|mobile|cell/i;
// ⚠️ والمفاتيحُ تأتي بالإنجليزيّة أيضًا: شاشةُ الإجازة ترسل `contact`
//    لا «رقم التواصل» — فحصٌ على العربيّة وحدَها كان يمرّ عليه.
const PHONE_KEY = /هاتف|تواصل|اتصال|phone|contact|tel\b/i;
const EMAIL_KEY = /بريد|ايميل|إيميل|e-?mail/i;
const SA_MOBILE = /^05\d{8}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[A-Za-z]{2,}$/;
// ⚠️ اسمُ البنك اسمٌ لا رقم: الخانةُ تحت الآيبان مباشرةً، فيُلصَق فيها
//    رقمُ الحساب سهوًا. وأودو ينشئ عندها سجلَّ بنكٍ اسمُه «124567890»
//    (`_apply_bank_update` → `res.bank.create`) يبقى في قائمة البنوك
//    للأبد، ويُختار لغير صاحبه. فيُردّ هنا قبل أن يُخلق.
const BANK_NAME_KEY = /اسم البنك|bankName|bank_name/i;
const HAS_LETTER = /[A-Za-z\u0621-\u064A]/;

function walkDetails(node, label, visit, depth = 0) {
  if (depth > 4 || node == null) return;
  if (Array.isArray(node)) {
    for (const it of node) walkDetails(it, label, visit, depth + 1);
    return;
  }
  if (typeof node === "object") {
    const own = String(node.label || node.name || label || "");
    for (const [k, v] of Object.entries(node)) {
      if (k === "label" || k === "name") continue;
      walkDetails(v, /^(new|value|val|confirm)$/.test(k) ? own : k, visit,
        depth + 1);
    }
    return;
  }
  visit(String(label || ""), String(node));
}


// ---------------------------------------------------------------------------
// نموذجُ الإجازة: الفحصُ نفسُه في الخادم
//
// ⚠️ لماذا يُعاد هنا وقد فُحص في الشاشة: الشاشةُ تُحسِّن التجربة، ولا
//   تحرس شيئًا. من فتح أدوات المتصفّح — أو تطبيقًا قديمًا لم يُحدَّث —
//   يُرسل ما شاء. فكلُّ قاعدةٍ تُعرَض للموظف تُطبَّق هنا ثانيةً، وبالنصِّ
//   نفسِه ليعرف أنّهما قاعدةٌ واحدة لا قاعدتان.
//
// ⚠️ ورقمُ الاتصال: عشرةُ أرقامٍ تبدأ بـ05، **أو** رقمٌ دوليٌّ يبدأ بـ+.
//   الحقلُ «رقم الاتصال أثناء الإجازة»، ومن يسافر يترك رقمَ بلدٍ آخر —
//   ومنعُه يمنع إجازةً لا رقمًا خاطئًا. والفارغُ مقبول: الحقلُ اختياريّ.
// ---------------------------------------------------------------------------
const LEAVE_TEL_LOCAL = /^05[0-9]{8}$/;
const LEAVE_TEL_INTL = /^\+[0-9]{9,}$/;

function assertLeaveShape(params) {
  if (String(params?.category || "") !== "leave") return;
  const src = (params?.extra && typeof params.extra === "object") ? params.extra : params;
  const bad = [];

  const type = String(src.leaveType || params?.leaveType || "").trim();
  if (!type) bad.push("لم يُحدَّد نوعُ الإجازة.");

  const from = String(src.from || params?.from || "").trim();
  const to = String(src.to || params?.to || "").trim();
  if (!from || !to) bad.push("حدّد تاريخَي بداية الإجازة ونهايتها.");
  // ⚠️ المقارنةُ نصّيّةٌ لا بـDate: الصيغةُ YYYY-MM-DD تترتّب كما تترتّب
  //   التواريخ، وبناءُ Date من نصٍّ ناقصٍ يُخرج Invalid Date فيمرّ الشرط.
  else if (/^\d{4}-\d{2}-\d{2}$/.test(from) && /^\d{4}-\d{2}-\d{2}$/.test(to)
    && to < from) bad.push("تاريخُ النهاية يسبق تاريخَ البداية.");

  const desc = String(params?.desc || params?.description || "").trim();
  if (!desc) bad.push("اكتب سببَ الإجازة.");

  const tel = String(src.contact || "").trim();
  if (tel && !LEAVE_TEL_LOCAL.test(tel) && !LEAVE_TEL_INTL.test(tel))
    bad.push("رقمُ الاتصال أثناء الإجازة: عشرةُ أرقامٍ تبدأ بـ05، أو رقمٌ دوليٌّ يبدأ بـ+.");

  if (bad.length) throw new Error(bad.join(" · "));
}
function assertContactShapes(params) {
  const bad = [];
  walkDetails(params?.extra ?? {}, "", (key, val) => {
    const v = val.trim();
    if (!v) return;
    if (EMAIL_KEY.test(key)) {
      if (!EMAIL_RE.test(v)) bad.push(`البريد «${v}» غير صالح`);
      return;
    }
    if (BANK_NAME_KEY.test(key)) {
      if (!HAS_LETTER.test(v))
        bad.push(`اسم البنك «${v}» أرقامٌ لا اسم — اكتب اسم البنك `
          + `(مثل: الراجحي، الأهلي، الرياض)، ورقمُ الحساب في خانة الآيبان.`);
      else if (/\d/.test(v))
        bad.push(`اسم البنك «${v}» فيه أرقام — اكتب الاسم وحدَه.`);
      return;
    }
    const isMobile = MOBILE_KEY.test(key);
    if (!isMobile && !PHONE_KEY.test(key)) return;
    const d = v.replace(/[^0-9]/g, "");
    if (isMobile) {
      // رقمٌ دوليٌّ مكتوبٌ بمفتاح السعودية يُقبل بصورته المحلّيّة
      let local = d.replace(/^00966|^966/, "0");
      if (local.length === 9 && local[0] === "5") local = "0" + local;
      if (!SA_MOBILE.test(local))
        bad.push(`رقم «${key}»: ${v} — عشرةُ أرقامٍ تبدأ بـ05`);
      return;
    }
    // هاتفٌ عامّ: من تسعةٍ إلى خمسةَ عشرَ رقمًا (أرضيٌّ أو دوليّ)
    if (d.length < 9 || d.length > 15)
      bad.push(`رقم «${key}»: ${v} — رقمٌ غير مكتمل`);
  });
  if (bad.length) throw new Error(bad.join(" · "));
}

// ---------------------------------------------------------------------------
// توقيعُ نموذج الإجازة
//
// ⚠️ كان الشرطُ معكوسًا في الشاشة: التوقيعُ يُرفَق **إن** أُشِّر المربّع،
// وإلّا مضى الطلبُ بلا توقيع — فيخرج نموذجٌ معتمَدٌ بخانةٍ فارغة. والحارسُ
// هنا على من له توقيعٌ مسجَّل: من لم يُسجّله بعد لا يُحجَب عن إجازته، بل
// يُدَلّ على موضع تسجيله.
// ---------------------------------------------------------------------------
// ⚠️ ولم يبقَ منه شيءٌ يُفحَص (٢٥ ديسمبر ٢٠٢٦): أُلغي التوقيعُ المرسوم،
//    والاسمُ الكاملُ هو التوقيع — والأدونُ يختمه في `emp_signed_by` لحظةَ
//    رفع الطلب (`_stamp_requester_signature`)، ونموذجُ الإجازة يطبعه من
//    هناك. فالدالّةُ باقيةٌ بلا منعٍ كي لا يُنسى موضعُها إن عاد شرطٌ،
//    وتُستدعى كما كانت.
async function assertLeaveSigned() {
  return;
}

// ---------------------------------------------------------------------------
// ضغطتان على «إرسال» لا تُنشئان طلبين
//
// ⚠️ الواجهةُ ترسل idempotencyKey لكنّ قيمتَه UUID جديدٌ في كلِّ نداء، فالضغطتان
// مفتاحان مختلفان — والخادمُ كان يرميه أصلًا. والبصمةُ هي الحلُّ الذي لا يعتمد
// على أمانة المتصفّح: من أرسل الطلبَ نفسَه لصاحبه نفسِه في دقيقةٍ ونصف فهو
// ضغطةٌ مكرّرةٌ لا طلبٌ ثانٍ، فيُردّ عليه رقمُ الأوّل.
//
// ووقع فعلًا ثلاثَ مرّاتٍ في القاعدة الحيّة (HR-REQ-00436/437 وغيرُها).
// ---------------------------------------------------------------------------
const TWIN_WINDOW_MS = 90000;

async function findRecentTwin(owner, service, title) {
  const since = new Date(Date.now() - TWIN_WINDOW_MS)
    .toISOString().slice(0, 19).replace("T", " ");
  try {
    const recs = await odoo.searchRead("sharqia.portal.request",
      [["employee_id", "=", owner], ["service", "=", service],
        ["create_date", ">=", since]],
      ["name", "state", "category", "service", "title"],
      { limit: 5, order: "id desc" });
    const want = String(title || "").trim();
    return recs.find((r) => String(r.title || "").trim() === want) || null;
  } catch (e) {
    // فحصُ التكرار لا يمنع طلبًا: إن تعذّر، يمضي الإنشاءُ كما كان
    console.warn("⚠️ تعذّر فحصُ تكرار الطلب:", e.message);
    return null;
  }
}

// ---------------------------------------------------------------------------
// صلاحيّةُ الخدمة — استثناءُ المستخدم المكتوب في أودو
//
// ⚠️ والفحصُ على الخادم لا في الشاشة: إخفاءُ زرٍّ ليس منعًا — يُنادى المسارُ
// مباشرةً فيمرّ. ومن مُنع من خدمةٍ بقرارٍ إداريّ يجب أن يُردّ هنا.
//
// ولا يُنظر إلا فيما خالف حكمَ دوره: الجدولُ في أودو مولَّدٌ لكلّ خدمةٍ على
// حكم الدور، فما ساواه ليس قرارًا — والمنطقُ المعروف في التطبيق هو صاحبُه.
// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// تصحيحُ البصمة: ثلاثٌ في الشهر، والثالثةُ معها إنذار
//
// ⚠️ البصمةُ أصلُ احتساب الدوام، وتصحيحُها استثناءٌ لا بابٌ مفتوح: من
// يصحّحها كلَّ أسبوع لم يعد يبصم — يعمل بالورق ويُسجَّل حضورُه بكلامه.
// فثلاثٌ في الشهر تكفي النسيانَ والعطلَ، والثالثةُ تُنذر صاحبَها أنّه بلغ
// الحدّ، والرابعةُ تُردّ إلى الموارد البشرية لتنظر في سببها.
//
// والعدُّ بالشهر الميلاديّ لا بالثلاثين يومًا الماضية: الموظفُ يفهم «ثلاثٌ
// في الشهر» ويعرف متى يبدأ شهرُه، ولا يفهم نافذةً متحرّكةً تفتح وتغلق.
// ---------------------------------------------------------------------------
const ATT_FIX_RE = /تصحيح\s*(حضور|انصراف|بصمة)/;
const ATT_FIX_MAX = 3;

async function assertAttendanceFixQuota(params, empId, ctx) {
  const svc = String(params?.service || "");
  if (!ATT_FIX_RE.test(svc) || !empId) return;
  const now = new Date(Date.now() + 3 * 3600 * 1000);          // بتوقيت الرياض
  const from = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}-01`;
  let used = [];
  try {
    used = await odoo.searchRead("sharqia.portal.request",
      [["employee_id", "=", empId], ["create_date", ">=", `${from} 00:00:00`],
        ["state", "not in", ["rejected", "cancelled"]]],
      ["service", "name", "create_date"], { limit: 100 });
  } catch (e) {
    // تعذّرُ العدّ لا يمنع الموظف من تصحيح بصمته: الخطأ هنا في جانب
    // التيسير — والحدُّ يُحسب في المرّة القادمة.
    console.warn("⚠️ تعذّر عدّ تصحيحات البصمة:", e.message);
    return;
  }
  const fixes = used.filter((r) => ATT_FIX_RE.test(String(r.service || "")));
  const n = fixes.length + 1;                                   // مع هذا الطلب
  if (n > ATT_FIX_MAX) {
    throw new Error(
      `بلغتَ حدَّ تصحيح البصمة هذا الشهر (${ATT_FIX_MAX} مرّات). ` +
      "راجع الموارد البشرية — التصحيحُ استثناءٌ لا يتكرّر.");
  }
  if (n === ATT_FIX_MAX) {
    // الإنذارُ يُسجَّل في أودو ويصل الموظفَ والموارد البشرية إشعارًا —
    // ولا يمنع الطلب: الثالثةُ مسموحةٌ بنصّ القرار.
    try {
      await odoo.execKw("sharqia.portal.request", "sharqia_attendance_fix_warning", [], {
        employee_id: Number(empId), used: ATT_FIX_MAX, month: from.slice(0, 7),
      });
    } catch (e) {
      console.warn("⚠️ تعذّر تسجيل إنذار تصحيح البصمة:", e.message);
    }
  }
}

async function assertServiceAllowed(params, ctx) {
  const svc = String(params?.service || "").trim();
  const login = ctx?.user?.login;
  if (!svc || !login) return;
  let perms = {};
  try {
    perms = await userPerms(login, (m, meth, a) => odoo.execKw(m, meth, a));
  } catch (e) {
    // تعذّرُ أودو لا يُغلق الباب: الموظفُ لا يُحرم بسبب عطلٍ عندنا
    console.warn("⚠️ تعذّرت قراءة الصلاحيات:", e.message);
    return;
  }
  const lvl = perms[svc];
  if (!lvl) return;                       // لا استثناء — حكمُ الدور كما كان
  const rank = rankOf(lvl);
  if (rank === 0) {
    throw new Error(`خدمة «${svc}» غير متاحة لك. راجع الموارد البشرية.`);
  }
  if (rank === 1) {
    throw new Error(`صلاحيتك على «${svc}» اطّلاعٌ فقط، فلا تُرفع منها طلبات.`);
  }
  // الطلبُ نيابةً عن غيره يحتاج مستوى الفريق صراحةً
  if (params?.onBehalf && rank < 3) {
    throw new Error(`صلاحيتك على «${svc}» لنفسك وحدك، فلا تُرفع نيابةً عن غيرك.`);
  }
}

async function assertHajjOnce(params, empId) {
  if (String(params?.category || "") !== "leave" || !empId) return;
  const kind = String(params?.service || "") + " " + String(params?.extra?.leaveType || "");
  if (!kind.includes("حج")) return;

  const had = await odoo.searchRead("hr.leave",
    [["employee_id", "=", empId], ["state", "in", LEAVE_BLOCKING],
      ["holiday_status_id.name", "like", "حج"]],
    ["request_date_from", "request_date_to", "state"], { limit: 1 });
  if (had.length) {
    const h = had[0];
    const how = h.state === "validate" ? "معتمدة" : "قيد الاعتماد";
    throw new Error(
      `إجازة الحج تُمنح مرّةً واحدة، ولك إجازةُ حجٍّ ${how} من ${h.request_date_from} ` +
      `إلى ${h.request_date_to}. راجع الموارد البشرية إن كان لديك استثناء.`);
  }
  const open = await odoo.searchRead("sharqia.portal.request",
    [["employee_id", "=", empId], ["category", "=", "leave"],
      ["state", "not in", CLOSED_STATES], ["service", "like", "حج"]],
    ["name", "date_from", "date_to"], { limit: 1 });
  if (open.length) {
    const o = open[0];
    throw new Error(
      `لك طلبُ إجازة حجٍّ (${o.name}) قيد الاعتماد من ${o.date_from} إلى ${o.date_to}. ` +
      "انتظر البتّ فيه أو ألغِه.");
  }
}

// صاحب الطلب الفعلي: الموظف المستفيد لا مَن ضغط الزر.
//   المدير يقدّم نيابةً عن مرؤوسيه المباشرين فقط، والموارد البشرية/الأدمن عن
//   أي موظف. الصلاحية تُفحص هنا على الخادم لأن الواجهة قابلة للتزوير.
async function resolveBeneficiary(params, ctx) {
  const me = ctx?.user?.odooEmployeeId;
  // onBehalf هو إعلان الواجهة الصريح «هذا الطلب لغيري». بدونه لا يُنظر في
  // beneficiaryId إطلاقًا: شاشات الطلب ترسله دائمًا، وقد يحمل معرّفًا لا
  // يطابق الجلسة (كان يحمل ثابتًا تجريبيًّا للمدير)، فيُرفض طلب الموظف
  // لنفسه برسالة «ليس ضمن فريقك» — وهو يطلب لنفسه.
  if (!params?.onBehalf) return me;
  const want = toEmpId(params?.beneficiaryId);
  if (!want || want === me) return me;

  const role = ctx?.user?.role || "employee";
  if (["hr", "hrm", "admin"].includes(role)) {
    const ok = await odoo.searchRead("hr.employee", [["id", "=", want]], ["name"], { limit: 1 });
    if (!ok.length) throw new Error(`لا يوجد موظف بالرقم ${want} في أودو`);
    return want;
  }
  // ⚠️ ومديرُه فعلًا لا حاملُ دور «مدير»: التعريفُ الواحد — سلسلةُ الإدارة
  //   أو إدارةُ القسم — هو نفسُه في شاشة «فريقي» ووارِد الطلبات والاعتماد.
  if (!(await isLineManagerOf(me, want)))
    throw new Error("لا يمكنك تقديم طلب نيابةً عن موظف ليس ضمن فريقك.");
  // ⚠️ ولا كلُّ طلبٍ يُرفع عن الرجل: بقرار صاحب النظام (٢٥ ديسمبر ٢٠٢٦)
  //   المديرُ يطلب لنفسه، ولا يرفع لفريقه إلّا ما يبدأ منه هو — مهمّةُ عملٍ
  //   يُكلّف بها، وترقيةٌ أو مكافأةٌ يوصي بها، وعهدةٌ يطلبها لجهازٍ، وتصحيحُ
  //   بصمةٍ يشهد عليه.
  //
  //   وما عداه شأنُ صاحبه وحدَه: إجازتُه، وسلفتُه، وشكواه، وبياناتُه
  //   وحسابُه البنكيُّ، ومخالصتُه واستقالتُه. وطلبُ غيرِه عنه يُلزمه بما لم
  //   يطلب — وبعضُه يُنقص رصيدَه أو راتبَه.
  const svc = String(params?.service || "").trim();
  const allowed = await managerOnBehalfServices();
  if (svc && !allowed.includes(svc))
    throw new Error(
      `«${svc}» يطلبها الموظفُ لنفسه. وما تَرفعه لفريقك: `
      + `${allowed.join("، ")}.`);
  return want;
}

// ---------------------------------------------------------------------------
// ما يرفعه المديرُ نيابةً عن موظفي فريقه
//
// ⚠️ والقائمةُ في الإعدادات لا في الكود: تقسيمُ ما يُرفع عن الرجل وما لا
//    يُرفع قرارٌ إداريٌّ يتبدّل، وتبديلُه لا يصحُّ أن ينتظر نشرَ إصدار.
//    وفارغٌ = لا شيء: صمتُ الإعداد لا يُفتح به البابُ كلُّه.
// ---------------------------------------------------------------------------
const MANAGER_ONBEHALF_DEFAULT = [
  "مهمة عمل", "ترقية", "زيادة راتب", "تعديل راتب", "مكافأة",
  "عهدة جديدة", "تصحيح حضور", "تصحيح بصمة", "تصحيح انصراف",
];
let onBehalfCache = { at: 0, list: null };

export async function managerOnBehalfServices() {
  if (onBehalfCache.list && Date.now() - onBehalfCache.at < 120 * 1000)
    return onBehalfCache.list;
  let list = MANAGER_ONBEHALF_DEFAULT;
  try {
    const raw = await odoo.execKw("ir.config_parameter", "get_param",
      ["sharqia_portal.manager_onbehalf_services", ""]);
    const text = String(raw || "").trim();
    if (text) {
      const parts = text.replace(/[،؛;\n\r]/g, ",").split(",")
        .map((s) => s.trim()).filter(Boolean);
      if (parts.length) list = parts;
    }
  } catch (e) {
    console.warn("⚠️ تعذّرت قراءةُ خدمات النيابة — المفترضةُ هي:", e.message);
  }
  onBehalfCache = { at: Date.now(), list };
  return list;
}

// ---- تعريف الـ actions ----

// ══════════════════════════════════════════════════════════════════════
//  جدولي — أدواتٌ مشتركة بين إجراءات المهامّ والاجتماعات
// ══════════════════════════════════════════════════════════════════════

// ⚠️ المراحلُ تُقرأ بمعرّفها الخارجيّ لا باسمها: الاسمُ يُترجَم ويُعاد
//    تسميتُه من شاشة أودو، والمعرّفُ لا يتبدّل. ويُحفظ الجوابُ لأنّ
//    أرقامَها ثابتةٌ ما دامت القاعدةُ قائمة.
let schedStagesCache = null;
const SCHED_STAGE_KEYS = ["inbox", "new", "received", "doing", "review", "done"];

async function schedStages() {
  if (schedStagesCache) return schedStagesCache;
  const rows = await odoo.searchRead("ir.model.data",
    [["module", "=", "sharqia_portal"], ["model", "=", "project.task.type"],
      ["name", "in", SCHED_STAGE_KEYS.map((k) => `task_stage_${k}`)]],
    ["name", "res_id"], { limit: 10 });
  const out = { byId: new Map() };
  for (const r of rows) {
    const key = r.name.replace("task_stage_", "");
    out[key] = r.res_id;
    out.byId.set(r.res_id, key);
  }
  if (!out.done) throw new Error("مراحلُ المهامّ غير منصَّبة في أودو");
  schedStagesCache = out;
  return out;
}
/** وقتُ أودو (UTC) نصًّا بتوقيت الرياض — للرسائل التي يقرؤها الناس.
 *  ⚠️ أودو يخزّن بـUTC، فلو عُرض كما هو لقرأ المستخدمُ وقتًا يسبق
 *     وقتَه بثلاث ساعات، فيظنّ التعارضَ خطأً من النظام. */
function fmtOdooRiyadh(s, timeOnly = false) {
  if (!s) return "";
  const d = new Date(String(s).replace(" ", "T") + "Z");
  if (Number.isNaN(d.getTime())) return String(s);
  const opts = timeOnly
    ? { hour: "2-digit", minute: "2-digit" }
    : { year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit" };
  return new Intl.DateTimeFormat("ar-SA-u-nu-latn-ca-gregory",
    { ...opts, timeZone: "Asia/Riyadh" }).format(d);
}

/** يومُ وقتٍ بتوقيت الرياض (YYYY-MM-DD) — للمقارنة بالماضي. */
function riyadhDay(utc) {
  const d = utc ? new Date(String(utc).replace(" ", "T") + "Z") : new Date();
  if (Number.isNaN(d.getTime())) return "";
  return new Date(d.getTime() + 3 * 3600e3).toISOString().slice(0, 10);
}
/** محجوزاتُ موظّفين في مدًى — لكلِّ تعارضٍ اسمُ صاحبه واجتماعُه ووقتُه. */

/** أسماءُ الموظفين مقابلَ بطاقاتِ تواصلهم — لا اسمَ البطاقة نفسِه.
 *  ⚠️ بطاقةُ التواصل اسمُها بريدٌ أو جوّالٌ عند كثيرين، فيُقرأ في قائمة
 *     الحضور رقمُ هاتفٍ بدل اسم صاحبه. */
async function schedEmpNames(partnerIds) {
  const ids = [...new Set((partnerIds || []).map(Number).filter(Boolean))];
  const out = new Map();
  if (!ids.length) return out;
  const es = await odoo.searchRead("hr.employee",
    [["work_contact_id", "in", ids]], ["name", "work_contact_id"],
    { limit: 300 });
  for (const e of es) {
    if (e.work_contact_id?.[0]) out.set(e.work_contact_id[0], e.name);
  }
  return out;
}

/** يُسقط أحداثَ التقويم التي وُلّدت من إجازات.
 *  ⚠️ أودو يُنشئ لكلِّ إجازةٍ حدثًا في التقويم، فكانت إجازاتُ الزملاء
 *     تُعرض في «اجتماعاتي» و«جدولي» كأنّها مواعيدُ تخصُّني. */
async function schedNotLeaves(events) {
  const ids = (events || []).map((e) => e.id);
  if (!ids.length) return [];
  let bad = new Set();
  try {
    const lv = await odoo.searchRead("hr.leave",
      [["meeting_id", "in", ids]], ["meeting_id"], { limit: 300 });
    bad = new Set(lv.map((l) => l.meeting_id?.[0]).filter(Boolean));
  } catch (e) {
    console.warn("⚠️ تعذّر استبعادُ الإجازات:", e.message);
  }
  return events.filter((e) => !bad.has(e.id));
}
async function schedBusy(empIds, from, to) {
  const emps = await odoo.searchRead("hr.employee",
    [["id", "in", empIds.map(Number)]], ["name", "work_contact_id"],
    { limit: 100 });
  const byPartner = new Map();
  for (const e of emps) {
    if (e.work_contact_id?.[0]) byPartner.set(e.work_contact_id[0], e.name);
  }
  if (!byPartner.size) return [];
  // التقاطعُ: يبدأ قبل نهايتنا وينتهي بعد بدايتنا
  const evs = await odoo.searchRead("calendar.event",
    [["partner_ids", "in", [...byPartner.keys()]],
      ["start", "<", to], ["stop", ">", from]],
    ["name", "start", "stop", "partner_ids", "sharqia_mode", "location"],
    { limit: 200, order: "start" });
  const out = [];
  // ⚠️ والإجازاتُ ليست حجزًا: أودو يُنشئ لكلِّ إجازةٍ حدثَ تقويم، فكانت
  //    تظهر في «المحجوز» باسمها الإنجليزيّ عند من يحجز اجتماعًا.
  const real = await schedNotLeaves(evs);
  for (const ev of real) {
    for (const pid of ev.partner_ids || []) {
      if (!byPartner.has(pid)) continue;
      out.push({
        eventId: ev.id, title: ev.name || "",
        start: ev.start, stop: ev.stop,
        who: byPartner.get(pid),
        place: ev.location || "",
      });
    }
  }
  return out;
}
/** بطاقةُ تواصل الموظّف — بها يُعرف في التقويم. */
async function schedPartnerOf(empId) {
  if (!empId) return 0;
  const [e] = await odoo.searchRead("hr.employee", [["id", "=", Number(empId)]],
    ["work_contact_id", "user_id"], { limit: 1 });
  if (e?.work_contact_id?.[0]) return e.work_contact_id[0];
  if (!e?.user_id?.[0]) return 0;
  const [u] = await odoo.searchRead("res.users", [["id", "=", e.user_id[0]]],
    ["partner_id"], { limit: 1 });
  return u?.partner_id?.[0] || 0;
}

/** الأقسامُ التي يديرها — من بطاقة القسم لا من دور البوابة.
 *
 *  ⚠️ «مدير قسم» في البوابة صفةٌ لا تقول أيَّ قسم. ومن لم يُسنَد إلى
 *     manager_id في بطاقة قسمٍ لا قسمَ له يوزّع فيه — ولو حمل الدور.
 *  ⚠️ ومديرُ النظام يرى الأقسامَ كلَّها: هو من يُصلح ما يعلَق. */
async function schedManagedDepts(empId, role) {
  if (role === "admin") {
    const all = await odoo.searchRead("hr.department", [], ["name"],
      { limit: 100, order: "name" });
    return all.map((d) => ({ id: d.id, name: d.name }));
  }
  if (!empId) return [];
  const mine = await odoo.searchRead("hr.department",
    [["manager_id", "=", Number(empId)]], ["name"], { limit: 50 });
  return mine.map((d) => ({ id: d.id, name: d.name }));
}


/** قسمُ الموظّف — تُكتب فيه مهمّتُه التي يكتبها لنفسه. */
async function schedEmpDept(empId) {
  if (!empId) return 0;
  const [e] = await odoo.searchRead("hr.employee", [["id", "=", Number(empId)]],
    ["department_id"], { limit: 1 });
  return e?.department_id?.[0] || 0;
}
/** مشروعُ مهامِّ القسم — يُنشئه أودو عند أوّل حاجة. */
async function schedProjectOf(deptId) {
  return odoo.execKw("hr.department", "sharqia_ensure_project_id",
    [Number(deptId)]);
}


/** مهمّةٌ يراها هذا المستخدم: صاحبُها، أو مديرُ قسمها.
 *
 *  ⚠️ والتمييزُ بينهما يُعاد مع الجواب (mine): الصلاحياتُ تختلف —
 *     النسبةُ لصاحبها، والاعتمادُ لمديره.
 */
/** سياقُ الصمت لفحوص القاعدة الحيّة — لا يضعه أيُّ مسارٍ من الهاتف.
 *
 *  ⚠️ كلُّ فعلٍ يكتب في مهمّةٍ قد يُشعر: الإسنادُ والاعتمادُ والإرجاع.
 *     وكان الحارسُ على الإنشاء وحدَه، ففحصٌ واحدٌ دفع إلى جهاز موظّفٍ
 *     إشعارَ «اعتُمدت مهمّتُك» عن مهمّةٍ لا وجودَ لها. وما خرج إلى الجهاز
 *     لا يُستعاد، فالحارسُ يعمُّ كلَّ كاتبٍ لا بعضَه.
 */
// ⚠️ ويحمل **الفاعلَ** معه، لا الصمتَ وحدَه: أودو يُنادى بحسابٍ خدميٍّ
//    واحد، وقواعدُ الموديل تسأل «من يفعل؟» — الاعتمادُ لمن أنشأ،
//    والاستلامُ لمن أُسندت إليه، والتقريرُ بقلم كاتبه. فلولا هذا السياقُ
//    لصار كلُّ فعلٍ باسم الحساب الخدميّ ولانهارت القواعدُ من أصلها.
const hush = (ctx) => ({
  context: {
    lang: "ar_001",
    tz: "Asia/Riyadh",
    sharqia_actor_employee_id: Number(ctx?.user?.odooEmployeeId || 0) || false,
    ...(ctx?.silent ? { sharqia_silent: true } : {}),
  },
});
async function schedTaskVisible(id, empId, role) {
  const tid = Number(id);
  if (!tid) throw new Error("مهمّةٌ غير محدَّدة");
  const [t] = await odoo.searchRead("project.task",
    [["id", "=", tid]],
    ["name", "description", "stage_id", "date_deadline", "priority",
      "sharqia_department_id", "sharqia_assignee_id", "sharqia_progress",
      "sharqia_requester_id",
      "sharqia_return_note", "sharqia_assigned_on", "sharqia_priority",
      "sharqia_plan_start", "sharqia_plan_stop", "sharqia_is_late"], { limit: 1 });
  // ⚠️ ولا شرطَ قسمٍ في القراءة. كان الشرطُ يُقصد به استبعادُ مهامِّ
  //    المشاريع العاديّة، فاستبعد معها **مهمّةً أُسندت إلى موظّفٍ بلا
  //    قسم**: تُنشأ بلا sharqia_department_id، فتُقرأ «غير موجودة» —
  //    فتختفي عن المسنَد إليه وعن منشئها معًا، ولا يعرف أحدٌ أنها هناك.
  //    (ظهر في فحصٍ حيّ: موظّفٌ من التسعةِ والعشرين بلا قسم.) والهويّةُ
  //    تُعرف بحقولنا نفسِها لا بالقسم.
  if (!t || !(t.sharqia_assignee_id || t.sharqia_requester_id
    || t.sharqia_department_id)) throw new Error("المهمّة غير موجودة");
  const mine = (t.sharqia_assignee_id || [0])[0] === Number(empId);
  if (mine) return { task: t, mine: true, manages: false };
  // ⚠️ ومن أرسلها يراها وإن لم تُسنَد إليه: هو صاحبُ الطلب، يتابع أين
  //    وصل ويقرأ تعليقاتِه — ولا يكتب نسبتَه، فالنسبةُ لمن ينفّذ.
  // ⚠️ و manages ليس «ليست مهمّتي»: زرُّ الاعتماد والإرجاع كان مشروطًا
  //    بـ!mine وحدَها، فلمّا صار صاحبُ الطلب يفتحها ظهر له زرُّ اعتمادِ
  //    عملٍ في قسمٍ لا يُديره — يضغطه فيردُّه الخادمُ برفض.
  if ((t.sharqia_requester_id || [0])[0] === Number(empId))
    return { task: t, mine: false, manages: false };
  const depts = await schedManagedDepts(empId, role);
  const ok = depts.some((d) => d.id === (t.sharqia_department_id || [0])[0]);
  if (!ok) throw new Error("ليست من مهامّك ولا من مهامّ قسمك");
  return { task: t, mine: false, manages: true };
}
/** مهمّةٌ يملك هذا المديرُ أمرَها — وإلّا رُفض الطلب. */
async function schedTaskForManager(id, empId, role) {
  const depts = await schedManagedDepts(empId, role);
  if (!depts.length) throw new Error("لستَ مديرَ قسم");
  const [t] = await odoo.searchRead("project.task",
    [["id", "=", Number(id)],
      ["sharqia_department_id", "in", depts.map((d) => d.id)]],
    ["id", "name"], { limit: 1 });
  if (!t) throw new Error("ليست من مهامّ قسمك");
  return t;
}

/** نصُّ تعليقٍ من جسمِ رسالةٍ في أودو: تُنزع الوسومُ وتُفكُّ الكُنى.
 *
 *  ⚠️ وتُفكُّ «amp» آخرًا: لو فُكّت أوّلًا لعاد «&amp;lt;» وسمًا من جديد.
 *  ⚠️ والبرُّ والفاصلةُ مسافةً قبل النزع: «سطرٌ<br>سطر» بلا ذلك يلتصق.
 */
function schedMsgText(body) {
  return String(body || "")
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<\/(p|div|li|h[1-6])>/gi, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"").replace(/&#0?39;/g, "'").replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

/** وصفُ الاجتماع نصًّا بلا ذيل أودو.
 *  ⚠️ أودو يُلحق بالوصف «تم تنظيمه من قِبَل <المستخدم> <بريد> <جوّال>»،
 *     والمستخدمُ هنا حسابُ الخدمة — فيقرأ المدعوُّ بريدًا ورقمًا لا
 *     يعنيانه. والمنظِّمُ الحقيقيُّ يُعرض من حقله المستقلّ. */
function schedMeetNote(html) {
  const s = schedMsgText(html);
  const cut = s.search(/تم تنظيمه من ق[ِب]?بَ?ل|Organizer\s*:/i);
  return (cut > -1 ? s.slice(0, cut) : s).trim();
}
/** شكلُ المهمّة كما يقرؤها التطبيق. */
function schedTaskOut(r, stages) {
  const key = stages.byId.get(r.stage_id?.[0]) || "";
  const due = r.date_deadline || null;
  return {
    id: r.id,
    name: r.name,
    description: r.description || "",
    stage: key,
    stageName: r.stage_id?.[1] || "",
    deadline: due,
    priority: r.sharqia_priority || "0",
    planStart: r.sharqia_plan_start || null,
    planStop: r.sharqia_plan_stop || null,
    dept: r.sharqia_department_id?.[1] || "",
    deptId: r.sharqia_department_id?.[0] || 0,
    returnNote: r.sharqia_return_note || "",
    assignedOn: r.sharqia_assigned_on || null,
    requester: r.sharqia_requester_id?.[1] || "",
    progress: Number(r.sharqia_progress || 0),
    // ⚠️ التأخّرُ من الخادم: كان يُحسب هنا «موعدٌ مضى ولم تنتهِ» فيُوسَم
    //    به ما رُفع للاعتماد — وصاحبُه سلّم — ويظهر في أسابيعَ قادمة.
    isLate: !!r.sharqia_is_late,
    late: !!r.sharqia_is_late,
  };
}
const actions = {
  // فحص الاتصال بأودو (يُستخدم في شاشة الإعدادات)
  async "connection.test"() {
    if (isTestMode()) return { ok: true, odooVersion: FX.FX_VERSION, mode: "test" };
    const r = await odoo.testConnection();
    return { ok: true, odooVersion: r.odooVersion, mode: "odoo" };
  },

  // بيانات الموظف الحالي (يُشتق من ربط المستخدم بموظف Odoo)
  //   ⚠️ الهوية لا تُزوَّر أبدًا: عند تعذّر القراءة من Odoo نرجع اسم صاحب الجلسة
  //   نفسه (المخزّن محليًا) لا موظفًا تجريبيًا باسم شخص آخر — إظهار اسم غريب
  //   على شاشة «حسابي» أسوأ بكثير من إظهار بيانات ناقصة.
  async "employee.me"(params, ctx) {
    const empId = ctx?.user?.odooEmployeeId;
    const u = ctx?.user || {};
    const fromSession = (reason) => ({
      id: empId ? "E" + empId : (u.login ? "U" + u.login : ""),
      odooId: empId || null,
      name: u.name || u.login || "",
      jobTitle: "", dept: "", branch: "", empNo: "", shortName: shortName(u.name || u.login || ""),
      manager: "", email: u.email || "", phone: "", contract: "",
      company: "", leaveBalance: null,
      unavailable: true, reason,
    });
    if (isTestMode()) return { source: "test", data: FX.FX_EMPLOYEE };
    try {
      if (!empId) throw new Error("المستخدم غير مربوط بموظف في Odoo (odooEmployeeId فارغ) — اعمل «مزامنة» للمستخدم من Odoo");
      // availableFields: حقل واحد غير موجود في نسخة أودو الحالية كان يُفشل
      // قراءة بطاقة الموظف كلها فتظهر الشاشة فارغة بلا سبب ظاهر
      const recs = await odoo.searchRead("hr.employee", [["id", "=", empId]],
        await availableFields("hr.employee", EMP_ME_FIELDS), { limit: 1 });
      if (!recs.length) throw new Error(`لا يوجد موظف بالرقم ${empId} في قاعدة بيانات Odoo الحالية — تحقّق من ربط المستخدم`);
      return { source: "odoo", data: mapEmployee(recs[0]) };
    } catch (e) {
      return { source: "session-fallback", warning: e.message, data: fromSession(e.message) };
    }
  },

  // نسبة اكتمال ملف الموظف — شرطٌ لفتح الطلبات (عدا «تحديث البيانات»).
  //   ثلاثة أقسام: أساسية (من الملف الوظيفي)، شخصية (هوية وبنك وتوقيع)،
  //   وعهد (الإقرار باستلام كل عهدةٍ مسلَّمة). النسبة = ما اكتمل من البنود
  //   كلّها. تُحسب من أودو مباشرةً لا من بيانات الجهاز.
  async "employee.completion"(params, ctx) {
    const empId = ctx?.user?.odooEmployeeId;
    const login = ctx?.user?.login;
    if (isTestMode()) return { source: "test", data: { percent: 100, complete: true, sections: [] } };
    if (!empId) {
      return { source: "odoo", data: { percent: 0, complete: false, unlinked: true, sections: [{
        key: "basic", label: "البيانات الأساسية", done: 0, total: 1,
        missing: ["ربط حسابك بملفك الوظيفي — راجع الموارد البشرية"] }] } };
    }
    const hit = completionCache.get(login);
    if (hit && !params?.fresh && Date.now() - hit.at < 60 * 1000) return { source: "odoo", data: hit.data };
    const [emp] = await odoo.searchRead("hr.employee", [["id", "=", empId]],
      await availableFields("hr.employee", EMP_ME_FIELDS.filter((f) => f !== "image_128" && f !== "image_256")), { limit: 1 });
    if (!emp) throw new Error("تعذّر قراءة ملفك الوظيفي من أودو.");
    const e = mapEmployee(emp);
    const has = (v) => v != null && String(v).trim() !== "" && String(v).trim() !== "—";
    const [pu] = login ? await odoo.searchRead("sharqia.portal.user", [["login", "=ilike", login]],
      await availableFields("sharqia.portal.user", ["has_signature"]), { limit: 1 }) : [];
    const custody = (await modelFieldNames("hr.custody"))
      ? await odoo.searchRead("hr.custody", [["employee_id", "=", empId], ["state", "=", "approved"]],
          await availableFields("hr.custody", ["name", "custody_property_id", "sharqia_ack_on"]), { limit: 100 })
      : [];
    const section = (key, label, items) => {
      const missing = items.filter(([, ok]) => !ok).map(([name]) => name);
      return { key, label, done: items.length - missing.length, total: items.length, missing };
    };
    const sections = [
      // ⚠️ الرقم الوظيفي والمسمّى الوظيفي خارج الشرط بقرار الإدارة: لا
      //   يمنعان صرفًا ولا يحتاجهما مستند، وغيابُهما شأنُ الموارد البشرية
      //   لا الموظف — فحبسُ طلباته بهما حبسٌ بما لا يملك إصلاحه.
      section("basic", "البيانات الأساسية", [
        ["القسم", has(e.dept)],
        ["المدير المباشر", has(e.manager)],
        ["رقم الجوال", has(e.phone)],
        ["البريد الإلكتروني", has(e.email)],
        ["تاريخ التعيين", has(e.hireDate)],
      ]),
      section("personal", "البيانات الشخصية", [
        [e.idLabel || "رقم الهوية", has(emp.identification_id) || has(emp.permit_no)],
        ["تاريخ الميلاد", has(emp.birthday)],
        ["الحالة الاجتماعية", has(emp.marital)],
        ["الحساب البنكي (الآيبان)", !!emp.primary_bank_account_id],
        // ⚠️ و«التوقيع المعتمد» خرج من الشرط (٢٥ ديسمبر ٢٠٢٦): ألغاه صاحبُ
        //   النظام، والاسمُ الكاملُ هو التوقيع. وكان يحبس ملفًّا مكتملًا
        //   ٨١٪ عن تقديم أيِّ طلب — بصورةٍ لم تعد تُطبع ولا تُطلب.
      ]),
      section("custody", "العهد", custody.length
        ? custody.map((c) => [
            "الإقرار باستلام: " + (c.custody_property_id?.[1] || c.name || "عهدة"),
            !!c.sharqia_ack_on])
        : [["لا عهد بانتظار الإقرار", true]]),
    ];
    const total = sections.reduce((s, x) => s + x.total, 0);
    const done = sections.reduce((s, x) => s + x.done, 0);
    const percent = total ? Math.floor((done / total) * 100) : 100;
    const data = {
      percent, complete: done === total, sections,
      enforced: profileGateMode() === "block",
      // الشاشةُ تمنع الإرسالَ قبل الخادم، فتحتاج أن تعرف البابَ المفتوح
      generalOpen: generalGateOpen(),
    };
    completionCache.set(login, { at: Date.now(), data });
    return { source: "odoo", data };
  },

  /** «بلِّغ الموارد البشرية» — ما لا يملك الموظفُ إكمالَه يُرفع إلى من يملكه.
   *
   *  ⚠️ أكثرُ ما ينقص الملفّات ليس بيدِ صاحبه: المديرُ المباشر والقسمُ
   *  ورصيدُ الإجازات. فكان الموظفُ يُمنع من الطلبات بما لا يستطيع إصلاحه،
   *  ولا سبيلَ له إلا أن يسأل شفاهًا. فصار الزرُّ يُنشئ إشعارًا باسمه عند
   *  الموارد البشرية يسمّي الناقصَ بعينه.
   *
   *  ومرّةً كلَّ يوم: زرٌّ يُضغط عشرًا يُنشئ عشرةَ إشعاراتٍ فيُهمَل الكلُّ.
   */
  async "profile.notifyHr"(params, ctx) {
    const login = String(ctx?.user?.login || "");
    const empId = toEmpId(ctx?.user?.odooEmployeeId);
    if (!login || !empId) throw new Error("حسابك غير مربوط بملفٍّ وظيفي");
    const { data: comp } = await actions["employee.completion"]({ fresh: true }, ctx);
    if (comp?.complete) return { sent: false, reason: "ملفك مكتمل" };

    // التقسيمُ نفسُه الذي تعرضه الشاشة: ما لا يُكمله الموظف ولا يُطلب تحديثُه
    const SELF = /توقيع|الإقرار باستلام/;
    const ASK = /جوال|بريد|آيبان|بنك|هوية|إقامة|ميلاد|اجتماعية|جنسية/;
    const items = (comp?.sections || []).flatMap((s) => s.missing || [])
      .filter((m) => !SELF.test(m) && !ASK.test(m));
    if (!items.length) return { sent: false, reason: "لا شيءَ عند الموارد البشرية" };

    const PINGS = "hrPings";
    const all = readAll(PINGS);
    const DAY = 86400000;
    const prev = all.find((p) => p.login === login);
    if (prev && Date.now() - new Date(prev.at).getTime() < DAY)
      return { sent: false, reason: "أُبلِغت اليوم", items };

    return withOdoo(
      async () => {
        const PU = "sharqia.portal.user";
        const hrs = await odoo.searchRead(PU,
          [["role", "in", ["hr", "hrm", "admin"]], ["status", "=", "active"]],
          ["id"], { limit: 20 });
        if (!hrs.length) throw new Error("لا حسابَ موارد بشرية نشطًا لتبليغه");
        const [emp] = await odoo.searchRead("hr.employee", [["id", "=", empId]],
          ["name", "department_id"], { limit: 1 });
        const who = emp?.name || ctx?.user?.name || login;
        const dept = emp?.department_id?.[1] ? ` (${emp.department_id[1]})` : "";
        const body = `${who}${dept}: ملفُّه مكتملٌ بنسبة ${comp.percent || 0}% — `
          + `والناقصُ عندكم: ${items.join("، ")}.`;
        for (const h of hrs) {
          await odoo.create("sharqia.portal.notification", {
            portal_user_id: h.id, ntype: "system",
            title: "ملفُّ موظّفٍ ناقصٌ — بطلبه", body,
          }).catch(() => {});
        }
        writeAll(PINGS, [{ login, at: new Date().toISOString(), items },
          ...all.filter((p) => p.login !== login)].slice(0, 300));
        return { sent: true, to: hrs.length, items };
      },
      async () => ({ sent: false, reason: "غير متاح في وضع الاختبار" }),
      { forceLiveErrors: true }
    );
  },

  // إقرار الموظف باستلام عهدته — مرةً واحدة، ولصاحبها فقط.
  async "custody.ack"(params, ctx) {
    const empId = ctx?.user?.odooEmployeeId;
    const id = Number(params?.id);
    if (!empId || !Number.isInteger(id)) throw new Error("طلب غير صالح");
    const [cu] = await odoo.searchRead("hr.custody", [["id", "=", id]], ["employee_id", "state"], { limit: 1 });
    if (!cu || cu.employee_id?.[0] !== empId) throw new Error("هذه العهدة ليست باسمك.");
    await odoo.execKw("hr.custody", "sharqia_acknowledge", [[id]], { actor_name: ctx?.user?.name || "" });
    completionCache.delete(ctx?.user?.login);
    return { source: "odoo", data: { ok: true } };
  },

  // تسجيل قراءة التعميم في Odoo (sharqia.portal.announcement.ack)
  //   بدونه يبقى «عدد القراءات» صفرًا مهما فتحه الموظفون: لم يكن أحد
  //   ينشئ سجل قراءة إطلاقًا — لا التطبيق ولا الباك إند.
  async "announcement.markRead"(params, ctx) {
    const login = ctx?.user?.login;
    const id = toEmpId(params?.id);
    if (!login || !id) throw new Error("بيانات ناقصة لتسجيل القراءة");
    return withOdoo(
      async () => {
        const ack = await odoo.execKw("sharqia.portal.announcement", "mark_read", [], {
          login, announcement_id: id, acknowledged: !!params?.ack,
        });
        return { ok: true, ack: ack || null };
      },
      async () => ({ ok: true, ack: null }),
      { emptyOnError: () => ({ ok: false, ack: null }) }
    );
  },

  // تعليم الإشعار مقروءًا في Odoo — يعرف مُرسِل التعميم من قرأه ومتى
  async "notification.markRead"(params, ctx) {
    const login = ctx?.user?.login;
    if (!login) throw new Error("جلسة بلا اسم دخول");
    return withOdoo(
      async () => {
        const id = await odoo.execKw("sharqia.portal.notification", "mark_read", [], {
          login,
          title: String(params?.title || "") || null,
          request_name: String(params?.reqId || "") || null,
        });
        return { ok: true, matched: id || null };
      },
      async () => ({ ok: true, matched: null }),
      { emptyOnError: () => ({ ok: false, matched: null }) }
    );
  },

  // تعليق الموظف على طلبه → محادثة الطلب في Odoo (mail.message)
  //   كان زر «إرسال» في التطبيق يضيف التعليق لحالة المتصفح فقط بلا أي نداء
  //   شبكة، فلا يراه أحد في أودو ولا يصل متابعي الطلب إطلاقًا.
  async "request.comment"(params, ctx) {
    const id = toEmpId(params?.id);
    const text = String(params?.text || "").trim();
    if (!id) throw new Error("معرّف الطلب مطلوب");
    const cmtAtts = (Array.isArray(params?.attachmentIds) ? params.attachmentIds : [])
      .map(Number).filter(Boolean);
    // نصٌّ فارغ مقبول إن صحبه مرفق
    if (!text && !cmtAtts.length) throw new Error("نص التعليق أو مرفق مطلوب");
    if (text.length > 4000) throw new Error("التعليق طويل — الحد 4000 حرف");
    const empId = ctx?.user?.odooEmployeeId;
    return withOdoo(
      async () => {
        // الطلب يجب أن يكون للموظف نفسه أو ضمن ما يحق له الاطلاع عليه؛
        // بدون هذا يعلّق أي موظف على طلب أي زميل بمجرد تخمين الرقم.
        // ⚠️ وبالإذن لا بالدور: «مديرٌ» كان يكفي للتعليق على طلب أيِّ موظّف،
        //    والتعليقُ يصل متابعي الطلب ويبقى في محادثته.
        const rec = await readRequestIfAllowed(ctx?.user, id);
        if (!rec) throw new Error("الطلب غير موجود في أودو");

        const author = ctx?.user?.name || ctx?.user?.login || "موظف";
        // post_app_comment في الأدون يبني الجسم كـ Markup. لا نرسل HTML من هنا:
        // message_post يهرّب أي body نصيًّا، وJSON-RPC لا يمرّر Markup — فتظهر
        // الوسوم خامًّا في المحادثة («&lt;p&gt;&lt;b&gt;…»).
        let msgId;
        try {
          // معرّف الموظف الكاتب يُمرَّر ليُستبعد من إشعار التعليق: كل التعليقات
          // تصل أودو من حساب خدمة واحد، فلا يميّزها env.user.
          msgId = await odoo.execKw("sharqia.portal.request", "post_app_comment",
            [[id], author, text, empId || false],
            ctx?.silent ? { context: { sharqia_silent: true } } : {});
        } catch (e) {
          // أدون أقدم من 19.0.1.11.0 — نصٌّ صِرف أسلم من HTML مهرَّب
          if (!/post_app_comment/i.test(e.message || "")) throw e;
          msgId = await odoo.execKw("sharqia.portal.request", "message_post", [[id]], {
            body: `${author} (عبر التطبيق):\n${text}`,
            message_type: "comment",
            subtype_xmlid: "mail.mt_comment",
          });
        }
        // المرفق يُرفع أوّلًا ثم يُنسب إلى الرسالة هنا فيظهر تحتها.
        // وفشل النسبة لا يُسقط التعليق: النصّ وصل، وردُّه كلّه لأجل
        // مرفقٍ أسوأ من مرفقٍ غير منسوب.
        if (cmtAtts.length && msgId) {
          try {
            await odoo.execKw("mail.message", "write", [[msgId], {
              attachment_ids: cmtAtts.map((a) => [4, a]) }]);
            await odoo.execKw("ir.attachment", "write", [cmtAtts, {
              res_model: "sharqia.portal.request", res_id: id }]);
          } catch (e) { console.warn("⚠️ تعذّر ربط مرفق التعليق:", e.message); }
        }
        return { ok: true, messageId: msgId, request: rec.name };
      },
      async () => { throw new Error("التعليق غير متاح في وضع الاختبار"); },
      { forceLiveErrors: true }
    );
  },

  // تغيير صورة الموظف من التطبيق — لم تكن هناك أي طريقة لتغييرها إطلاقًا
  //   image_1920 هو الحقل القابل للكتابة؛ بقية المقاسات محسوبة منه في أودو.
  async "employee.photo"(params, ctx) {
    const empId = ctx?.user?.odooEmployeeId;
    if (!empId) throw new Error("المستخدم غير مربوط بموظف في Odoo");
    const raw = String(params?.image || "");
    const m = raw.match(/^data:image\/(png|jpe?g|webp|gif);base64,(.+)$/i);
    if (!m) throw new Error("الملف ليس صورة صالحة (المسموح: PNG أو JPG أو WEBP)");
    const b64 = m[2];
    // 4 ميجابايت بعد فك الترميز — base64 يتمدّد ~4/3
    if (b64.length > 4 * 1024 * 1024 * 1.37)
      throw new Error("حجم الصورة كبير — الحد الأقصى 4 ميجابايت");
    return withOdoo(
      async () => {
        await odoo.write("hr.employee", [empId], { image_1920: b64 });
        // أعد قراءة المصغّرة التي ولّدها أودو لتُعرض فورًا بلا إعادة تحميل
        const recs = await odoo.searchRead("hr.employee", [["id", "=", empId]],
          ["image_256", "image_128"], { limit: 1 });
        const img = recs[0]?.image_256 || recs[0]?.image_128;
        return { ok: true, photo: imgDataUri(img) };
      },
      async () => { throw new Error("تغيير الصورة غير متاح في وضع الاختبار"); },
      { forceLiveErrors: true }
    );
  },

  // رصيد الإجازات (allocation - taken) — مبسّط: مجموع الأيام المتبقية من hr.leave.allocation
  async "leave.balance"(params, ctx) {
    const empId = ctx?.user?.odooEmployeeId;
    return withOdoo(
      async () => {
        if (!empId) throw new Error("المستخدم غير مربوط بموظف في Odoo");
        // ⚠️ كان يُقرأ allocation_remaining_display من بطاقة الموظف ويُصدَّق.
        // وأودو لا يحسب ذلك إلا لأنواعٍ requires_allocation=True — ونوع
        // «إجازة سنوية» عندنا False (أودو يمنع تغييرها بعد تسجيل إجازات
        // عليها). فكان المستهلك يخرج صفرًا والمتبقّي = المخصَّص كلّه:
        // الرئيسية تقول «21 يوم» وشاشة الرصيد تقول «8 متبقٍ» للشيء نفسه.
        //
        // فصار الحساب واحدًا في الشاشتين: من المخصَّصات المعتمدة، ناقصَ
        // المستهلك والمعلّق، ولكل نوعٍ على حدة.

        // نداءان مستقلان → بالتوازي (كانا متتابعين فيتضاعف زمن الانتظار)
        const [allocs, taken] = await Promise.all([
          odoo.searchRead("hr.leave.allocation",
            [["employee_id", "=", empId], ["state", "=", "validate"]],
            ["number_of_days", "holiday_status_id"]),
          odoo.searchRead("hr.leave",
            [["employee_id", "=", empId], ["state", "in", ["validate", ...LEAVE_PENDING]]],
            ["number_of_days", "holiday_status_id", "state"]),
        ]);
        // ⚠️ كان يطرح مجموع كل الإجازات من مجموع كل المخصَّصات بلا نظرٍ للنوع،
        // فإجازةٌ بدون راتب (نوعٌ بلا رصيد مخصَّص أصلًا) تُنقص الرصيد السنوي.
        // الرصيد يُحسب لكل نوع على حدة، ولا يُخصم من نوعٍ إلا ما أُخذ منه.
        const byType = new Map();
        const slot = (r) => {
          const id = r.holiday_status_id?.[0] || 0;
          if (!byType.has(id))
            byType.set(id, { id, name: r.holiday_status_id?.[1] || "غير محدّد", allocated: 0, used: 0, pending: 0 });
          return byType.get(id);
        };
        for (const a of allocs) slot(a).allocated += a.number_of_days || 0;
        for (const t of taken) {
          const s = slot(t);
          if (t.state === "validate") s.used += t.number_of_days || 0;
          else s.pending += t.number_of_days || 0;   // أيامٌ حُجزت بطلبٍ لم يُبتّ فيه
        }

        let balance = 0, allocated = 0, used = 0, usedUnallocated = 0;
        for (const t of byType.values()) {
          allocated += t.allocated;
          if (t.allocated > 0) {
            balance += Math.max(0, t.allocated - t.used - t.pending);
            used += t.used;
          } else {
            // نوعٌ بلا رصيد مخصَّص: أيامه تُحصى وتُعرض، ولا تُخصم من غيره
            usedUnallocated += t.used;
          }
        }
        // allocated/used يُعرضان في «ملفي الوظيفي» — كانا رقمين ثابتين في الواجهة
        return { balance, allocated, used, usedUnallocated };
      },
      async () => ({ balance: FX.FX_LEAVE_BALANCE }),
      { emptyOnError: () => ({ balance: null, allocated: null, used: null, unavailable: true }) }
    );
  },

  // رصيد كل نوع إجازة على حدة — شاشة «رصيد الإجازات»
  //   كانت الشاشة تعرض ثلاثة أنواع بأرقام مكتوبة في الحزمة (21/9، 30/3، 5/1)
  //   لا علاقة لها بأودو ولا تتغيّر بين موظف وآخر.
  async "leave.balanceByType"(params, ctx) {
    const empId = ctx?.user?.odooEmployeeId;
    return withOdoo(
      async () => {
        if (!empId) return { records: [] };
        // ⚠️ كانت تقرأ الإجازات المعتمدة وحدها، فتقول «25 متبقٍ» بينما زر
        // Time Off في أودو يقول 13: أودو يخصم المعتمدة **والمعلّقة** معًا،
        // لأن أيامًا حُجزت بطلبٍ لم يُبتّ فيه ليست متاحة للحجز مرة أخرى.
        // الشاشتان كانتا تقولان رقمين مختلفين للشيء نفسه.
        const [allocs, leaves] = await Promise.all([
          odoo.searchRead("hr.leave.allocation",
            [["employee_id", "=", empId], ["state", "=", "validate"]],
            ["holiday_status_id", "number_of_days"]),
          odoo.searchRead("hr.leave",
            [["employee_id", "=", empId], ["state", "in", ["validate", ...LEAVE_PENDING]]],
            ["holiday_status_id", "number_of_days", "state"], { limit: 300 }),
        ]);
        const by = new Map();
        const slot = (r) => {
          const id = r.holiday_status_id?.[0] || 0;
          if (!by.has(id))
            by.set(id, { id, name: r.holiday_status_id?.[1] || "غير محدّد", allocated: 0, used: 0, pending: 0 });
          return by.get(id);
        };
        for (const a of allocs) slot(a).allocated += a.number_of_days || 0;
        for (const t of leaves) {
          const s = slot(t);
          if (t.state === "validate") s.used += t.number_of_days || 0;
          else s.pending += t.number_of_days || 0;
        }
        // نوعٌ أُرشِف في أودو (سُحب من الخدمة) يبقى مذكورًا في إجازات قديمة،
        // فيظلّ له سطر في شاشة الرصيد إلى الأبد. الشاشة تعرض ما هو معمولٌ به،
        // والسجل التاريخي يبقى في «سجل إجازاتي».
        let retired = new Set();
        try {
          const ids = [...by.keys()].filter(Boolean);
          if (ids.length) {
            const types = await odoo.searchRead("hr.leave.type",
              [["id", "in", ids]], ["active"], { context: { active_test: false } });
            retired = new Set(types.filter((t) => t.active === false).map((t) => t.id));
          }
        } catch (e) { console.warn("⚠️ تعذّر فحص أنواع الإجازات المؤرشفة:", e.message); }

        const records = [...by.values()].filter((x) => !retired.has(x.id)).map((x) => ({
          ...x,
          // النوع بلا رصيد مخصّص ليس رصيده صفرًا بل «بلا سقف» — وهو حال
          // كل الأنواع التي ينشئها الأدون (requires_allocation=False)
          unlimited: x.allocated <= 0,
          remaining: x.allocated > 0 ? Math.max(0, x.allocated - x.used - x.pending) : null,
        })).sort((a, b) => b.allocated - a.allocated);
        return { records };
      },
      async () => ({ records: [] }),
      { emptyOnError: () => ({ records: [], unavailable: true }) }
    );
  },

  // إجازات الموظف — كل الحالات أو المعتمدة فقط (onlyApproved)
  async "leave.list"(params, ctx) {
    const asked = toEmpId(params?.employeeId);
    const self = toEmpId(ctx?.user?.odooEmployeeId);
    const role = String(ctx?.user?.role || "employee");
    const empId = asked || ctx?.user?.odooEmployeeId;
    // ⚠️ سجلُّ إجازات غيرِك بسلسلة الإدارة لا بالدور: كان `employeeId=42`
    // يُقبل من كلِّ من يحمل «مدير»، فيقرأ مديرُ قسمٍ إجازاتِ موظفٍ في قسمٍ
    // آخر — وفيها الإجازاتُ المرضية وأسبابُها.
    //   والفحصُ خارج withOdoo: ما يُرمى داخلَه يُبتلع ويُردُّ «قائمةٌ فارغة»،
    //   فلا تُفرَّق سياسةُ منعٍ من انقطاعِ أودو — ولا يعرف الطالبُ لِمَ مُنع.
    if (asked && self && asked !== self) {
      const allow = ["hr", "hrm", "admin"].includes(role)
        || (role === "manager" && await isLineManagerOf(self, asked));
      if (!allow) throw new Error("سجلُّ إجازات هذا الموظف ليس لك");
    }
    return withOdoo(
      async () => {
        if (!empId) throw new Error("المستخدم غير مربوط بموظف في Odoo");
        const domain = [["employee_id", "=", empId]];
        if (params?.onlyApproved) domain.push(["state", "=", "validate"]);
        // أسماء حقول المعتمِد تختلف بين نسخ أودو (manager_id في 17 →
        // first_approver_id في 19). نطلب الموجود فعلًا فقط، فحقل واحد خاطئ
        // كان يُفشل القراءة كلها ويترك سجل الإجازات فارغًا بلا سبب ظاهر.
        const recs = await odoo.searchRead("hr.leave", domain,
          await availableFields("hr.leave", ["holiday_status_id", "request_date_from", "request_date_to",
            "number_of_days", "state", "first_approver_id", "second_approver_id",
            // شاشة «سجل إجازاتي» تعرض تاريخ التقديم والسبب — وغيابهما كان
            // يُسقط التطبيق كله لا الشاشة وحدها (Gt(undefined).split)
            // notes هو حقل «Reasons» في أودو: سبب الرفض أو الإلغاء الحقيقي
            "create_date", "name", "private_name", "notes"]),
          { order: "request_date_from desc" });
        const out = recs.map(mapLeave);

        // طلبُ إجازةٍ ما زال في مسار الاعتماد لا يوجد له hr.leave بعدُ —
        // الأدون لا ينشئها إلا عند اكتمال الاعتماد. فكان الموظف يرسل طلبه
        // ثم لا يجد له أثرًا في «سجل إجازاتي»، و«قيد الانتظار» صفرٌ عنده.
        if (!params?.onlyApproved) {
          try { out.push(...await pendingLeaveRequests(empId)); }
          catch (e) { console.warn("⚠️ تعذّرت قراءة طلبات الإجازة المعلّقة:", e.message); }
        }
        return { records: out };
      },
      async () => ({ records: params?.onlyApproved ? FX.FX_LEAVES.filter((l) => l.status === "معتمدة") : FX.FX_LEAVES }),
      { emptyOnError: () => ({ records: [], unavailable: true }) }
    );
  },

  // هل الموظف في إجازة معتمدة اليوم؟ → { onLeave, type, from, to, daysLeft, returnOn }
  async "leave.current"(params, ctx) {
    const empId = ctx?.user?.odooEmployeeId;
    const today = new Date().toISOString().slice(0, 10);
    return withOdoo(
      async () => {
        if (!empId) return { onLeave: false };
        const recs = await odoo.searchRead("hr.leave",
          [["employee_id", "=", empId], ["state", "=", "validate"],
            ["request_date_from", "<=", today], ["request_date_to", ">=", today]],
          ["holiday_status_id", "request_date_from", "request_date_to", "number_of_days"],
          { limit: 1, order: "request_date_from desc" });
        if (!recs.length) return { onLeave: false };
        const r = recs[0];
        const to = r.request_date_to;
        const daysLeft = Math.max(0, Math.round((new Date(to) - new Date(today)) / 86400000));
        // أول يوم عمل بعد الإجازة
        const back = new Date(to);
        back.setDate(back.getDate() + 1);
        return {
          onLeave: true,
          type: r.holiday_status_id?.[1] || "إجازة",
          from: r.request_date_from, to,
          days: r.number_of_days, daysLeft,
          returnOn: back.toISOString().slice(0, 10),
        };
      },
      async () => ({ onLeave: false }),
      { emptyOnError: () => ({ onLeave: false, unavailable: true }) }
    );
  },

  // بيانات مستخدم التطبيق من Odoo (الدور والموظف المرتبط والحالة)
  //   Odoo هو مصدر الحقيقة للدور؛ users.json نسخة تُحدَّث عند «المزامنة» اليدوية
  //   فقط — فتغيير الدور في Odoo كان لا يصل الباك إند إطلاقًا حتى يضغط أحدهم زرًا.
  async "portalUser.get"(params) {
    const login = String(params?.login || "").trim();
    return withOdoo(
      async () => {
        if (!login) return null;
        const recs = await odoo.searchRead("sharqia.portal.user",
          [["login", "=ilike", login]], ["login", "name", "role", "status", "employee_id"], { limit: 1 });
        if (!recs.length) return null;
        const r = recs[0];
        // ⚠️ الاسمُ من بطاقة الموظف لا من حساب البوابة: الحسابُ يحمل اسمًا
        //   يُكتب يدويًّا ويبقى كما كُتب، والبطاقةُ هي السجلُّ الرسميّ. فكان
        //   الموظفُ يرى اسمًا قديمًا لحظةَ الدخول ثمّ يُستبدَل باسمه الصحيح
        //   حين تصل بياناتُ الرئيسية — فيظنّ النظامَ يتذبذب.
        return {
          login: r.login,
          name: r.employee_id?.[1] || r.name || "",
          role: r.role || "employee",
          status: r.status === "suspended" ? "suspended" : "active",
          odooEmployeeId: r.employee_id?.[0] || null,
        };
      },
      async () => null,
      { emptyOnError: () => null }
    );
  },

  // قائمة مستخدمي التطبيق كما هي في أودو (شاشة «إدارة المستخدمين»).
  //   كانت الشاشة تعرض أربعة مستخدمين وهميين مثبّتين في حزمة الواجهة، وإضافة
  //   مستخدم فيها لا تغادر ذاكرة المتصفح — تختفي مع أول تحديث للصفحة.
  async "portalUser.list"() {
    return withOdoo(
      async () => {
        const recs = await odoo.searchRead("sharqia.portal.user", [],
          ["name", "login", "role", "status", "employee_id", "department_id",
           "last_login", "backend_id"],
          { limit: 500, order: "name asc" });
        return { records: recs.map(mapPortalUser) };
      },
      async () => ({ records: [] }),
      { emptyOnError: () => ({ records: [] }) }
    );
  },

  // إنشاء مستخدم تطبيق في أودو — أودو مصدر الحقيقة للدور والحالة
  async "portalUser.create"(params) {
    const login = String(params?.login || "").trim();
    const name = String(params?.name || "").trim();
    if (!login || !name) throw new Error("الاسم واسم الدخول مطلوبان");
    if (!PORTAL_ROLES.includes(params?.role)) throw new Error(`دور غير معروف: ${params?.role}`);
    return withOdoo(
      async () => {
        const dup = await odoo.searchRead("sharqia.portal.user",
          [["login", "=ilike", login]], ["id"], { limit: 1 });
        if (dup.length) throw new Error("اسم الدخول مستخدم مسبقًا في أودو");
        const vals = { name, login, role: params.role, status: "active" };
        const empId = toEmpId(params?.odooEmployeeId ?? params?.employeeId);
        if (empId) vals.employee_id = empId;
        const id = await odoo.create("sharqia.portal.user", vals);
        const recs = await odoo.searchRead("sharqia.portal.user", [["id", "=", id]],
          ["name", "login", "role", "status", "employee_id", "department_id",
           "last_login", "backend_id"], { limit: 1 });
        return mapPortalUser(recs[0]);
      },
      async () => { throw new Error("إنشاء المستخدمين غير متاح في وضع الاختبار"); },
      { forceLiveErrors: true }
    );
  },

  // تعديل مستخدم: الدور أو الحالة (تفعيل/إيقاف) أو الموظف المرتبط
  async "portalUser.update"(params) {
    const id = toEmpId(params?.id);
    if (!id) throw new Error("معرّف المستخدم مطلوب");
    const vals = {};
    if (params?.role !== undefined) {
      if (!PORTAL_ROLES.includes(params.role)) throw new Error(`دور غير معروف: ${params.role}`);
      vals.role = params.role;
    }
    if (params?.status !== undefined)
      vals.status = params.status === "suspended" ? "suspended" : "active";
    if (params?.odooEmployeeId !== undefined)
      vals.employee_id = toEmpId(params.odooEmployeeId) || false;
    if (!Object.keys(vals).length) throw new Error("لا يوجد ما يُحدَّث");
    return withOdoo(
      async () => {
        await odoo.write("sharqia.portal.user", [id], vals);
        const recs = await odoo.searchRead("sharqia.portal.user", [["id", "=", id]],
          ["name", "login", "role", "status", "employee_id", "department_id",
           "last_login", "backend_id"], { limit: 1 });
        if (!recs.length) throw new Error("لم يُعثر على المستخدم في أودو");
        return mapPortalUser(recs[0]);
      },
      async () => { throw new Error("تعديل المستخدمين غير متاح في وضع الاختبار"); },
      { forceLiveErrors: true }
    );
  },

  // فريق المدير المباشر: hr.employee حيث parent_id = موظف صاحب الجلسة.
  //   شاشات المدير (لوحة المدير، فريق القسم، طلبات الفريق) كانت كلها تقرأ
  //   مصفوفة موظفين تجريبية مثبّتة في الحزمة — هذا يجعلها بيانات أودو الحقيقية.
  async "team.list"(params, ctx) {
    const empId = ctx?.user?.odooEmployeeId;
    // ⚠️ والرقمُ الوظيفيُّ منها: `mapEmployee` تقرؤه من `registration_number`
    //    وهو ليس في `EMP_FIELDS`، فكان كلُّ صفٍّ في شاشة الفريق يعرض «#»
    //    فارغةً والرقمُ موجودٌ في أودو (D1025 مثلًا). والبحثُ في الشاشة
    //    «بالاسم أو الرقم» يبحث في فراغ.
    // ⚠️ ويمرّ بـ`availableFields`: `registration_number` حقلٌ يأتي من
    //    موديولٍ قد لا يكون مثبَّتًا، وطلبُ حقلٍ غيرِ موجودٍ يُسقط القراءةَ
    //    كلَّها فتخرج الشاشةُ فارغة.
    const wanted = [...EMP_FIELDS, "registration_number", "barcode"]
      .filter((f) => !f.startsWith("image_"));      // الصور تُثقل الرد
    return withOdoo(
      async () => {
        if (!empId) return { records: [] };
        // ⚠️ وقراءةُ الحقول داخل الغلاف لا قبله: ما يسقط خارجَه يخرج خطأً
        //    عاريًا بدل شاشةٍ فارغةٍ مهذّبة.
        const TEAM_FIELDS = await availableFields("hr.employee", wanted);
        // الفريقُ بالتعريف الواحد — انظر teamDomain أعلى الملفّ.
        const recs = await odoo.searchRead("hr.employee",
          await teamDomain(empId, ctx?.user?.role), TEAM_FIELDS, { limit: 500 });
        if (!recs.length) return { records: [] };
        const ids = recs.map((r) => r.id);
        const today = new Date().toISOString().slice(0, 10);
        const open = {};
        // المصادر الثلاثة بالتوازي، وكلٌّ يفشل وحده دون إسقاط شاشة الفريق
        const safe = (p) => p.catch(() => []);
        const [att, lv, rq] = await Promise.all([
          // ⚠️ والساعةُ تُقرأ لا وجودُ البصمة وحدَه: المديرُ يريد «حضر
          //   ٨:٠٥» لا «حاضر». وبصماتُ اليوم تُرتَّب تصاعديًّا فيكون
          //   أوّلُها حضورَه وآخرُها انصرافَه.
          safe(odoo.searchRead("hr.attendance",
            [["employee_id", "in", ids], ["check_in", ">=", `${today} 00:00:00`]],
            ["employee_id", "check_in", "check_out"],
            { limit: 1500, order: "check_in asc" })),
          safe(odoo.searchRead("hr.leave",
            [["employee_id", "in", ids], ["state", "=", "validate"],
              ["request_date_from", "<=", today], ["request_date_to", ">=", today]],
            ["employee_id", "holiday_status_id"], { limit: 1500 })),
          safe(odoo.searchRead("sharqia.portal.request",
            [["employee_id", "in", ids], ["state", "not in", CLOSED_STATES]],
            ["employee_id"], { limit: 1500 })),
        ]);
        // الساعةُ بتوقيت الرياض: أودو يخزّن عالميًّا، والمديرُ يقرأ بساعته
        const hhmm = (v) => (v ? odooDtToRiyadhTime(v) : "");
        const inAt = {}, outAt = {};
        for (const a of att) {
          const k = a.employee_id?.[0];
          if (!k) continue;
          if (!inAt[k]) inAt[k] = hhmm(a.check_in);     // أوّلُ بصمةٍ حضورُه
          if (a.check_out) outAt[k] = hhmm(a.check_out); // وآخرُ انصرافٍ هو
        }
        const leaveKind = {};
        for (const l of lv) {
          const k = l.employee_id?.[0];
          if (k) leaveKind[k] = l.holiday_status_id?.[1] || "في إجازة";
        }
        const present = new Set(Object.keys(inAt).map(Number));
        const onLeave = new Set(Object.keys(leaveKind).map(Number));
        for (const r of rq) { const k = r.employee_id?.[0]; if (k) open[k] = (open[k] || 0) + 1; }
        const records = recs.map((r) => ({
          ...mapEmployee(r),
          att: onLeave.has(r.id) ? "on_leave" : present.has(r.id) ? "present" : "no_checkin",
          leave: leaveKind[r.id] || "-",
          checkIn: inAt[r.id] || "",
          checkOut: outAt[r.id] || "",
          openReq: open[r.id] || 0,
          shift: "",
        }));
        // ⚠️ ومرتَّبةٌ بالقسم ثمّ بالاسم: الموارد البشرية ترى المنشأةَ
        //   كلَّها في شاشةٍ واحدة، فبلا ترتيبٍ تكون قائمةً مبعثرةً لا
        //   تُقرأ. والترتيبُ هنا لا في الجهاز: المصدرُ واحد.
        records.sort((a, b) =>
          String(a.dept || "ـ").localeCompare(String(b.dept || "ـ"), "ar")
          || String(a.name || "").localeCompare(String(b.name || ""), "ar"));
        return { records };
      },
      async () => ({ records: [] }),
      { emptyOnError: () => ({ records: [] }) }
    );
  },

  // ---- العهد: من Open HRMS Custody (hr.custody) وإلا من موديل الأدون ----
  //   الشركة تستخدم hr_custody المثبّت فعلًا، فالعهد تُقرأ منه مباشرة ولا
  //   تُدخَل مرتين. sharqia.portal.custody يبقى احتياطًا لمن لا يملك الموديول.
  async "custody.list"(params, ctx) {
    const empId = ctx?.user?.odooEmployeeId;
    return withOdoo(
      async () => {
        if (!empId) return { records: [] };
        const models = await modelFieldNames("hr.custody");
        if (models) {
          const recs = await odoo.searchRead("hr.custody",
            [["employee_id", "=", empId]],
            await availableFields("hr.custody", ["name", "custody_property_id", "equipment_id",
              "date_request", "return_date", "renew_date", "purpose", "state", "notes",
              "sharqia_ack_on"]),
            { order: "date_request desc", limit: 100 });
          return { records: recs.map(mapCustody), source: "hr.custody" };
        }
        const recs = await odoo.searchRead("sharqia.portal.custody",
          [["employee_id", "=", empId]], ["asset_name", "assigned_date", "state"], { limit: 100 });
        return {
          records: recs.map((r) => ({
            id: r.id, name: r.asset_name || "عهدة", serial: "",
            since: r.assigned_date || "", status: CUSTODY_STATE_AR[r.state] || r.state || "",
            maint: false,
          })),
          source: "sharqia.portal.custody",
        };
      },
      async () => ({ records: [] }),
      { emptyOnError: () => ({ records: [], unavailable: true }) }
    );
  },

  /** الأصولُ التي يصحُّ فتحُ عهدةٍ عليها الآن — لمنتقي «عهدة جديدة».
   *
   * ⚠️ الترشيحُ في أودو لا هنا: الدالّةُ هناك تستبعد خارجَ الخدمة والمفقودَ
   *    وما هو في عهدةٍ مفتوحة. ولو رُشِّح هنا لوصلت قائمةُ أصولِ الشركة
   *    كلِّها إلى جهاز كلِّ موظّف.
   *
   * ⚠️ وقائمةٌ فارغةٌ لا خطأ إن لم يكن جسرُ الأصول مثبَّتًا: النموذجُ
   *    يُخفي المنتقي حينئذٍ ويمشي بالسلوك القديم (عهدةٌ على صنف).
   */
  async "custody.assets"(params, ctx) {
    const query = String(params?.q || "").trim().slice(0, 60);
    return withOdoo(
      async () => {
        if (!(await modelFieldNames("maintenance.equipment"))) {
          return { records: [], unavailable: true };
        }
        const rows = await odoo.execKw(
          "maintenance.equipment", "sharqia_assignable_equipment",
          [], { query: query || null, limit: 60 });
        return { records: Array.isArray(rows) ? rows : [] };
      },
      async () => ({ records: [], unavailable: true }),
      { emptyOnError: () => ({ records: [], unavailable: true }) }
    );
  },

  // أنواع الإجازات
  //   requiresAllocation: هل يستهلك هذا النوع رصيدًا مخصَّصًا؟ بدونه كانت
  //   شاشة الطلب تقارن أيام أي إجازة برصيد الإجازة السنوية، فتُحذّر «الرصيد
  //   غير كافٍ» على إجازة دراسية أو مرضية — وهي لا تُخصم من رصيد أصلًا.
  async "leaveType.list"(params, ctx) {
    const empId = toEmpId(ctx?.user?.odooEmployeeId);
    return withOdoo(
      async () => {
        const fields = await availableFields("hr.leave.type",
          ["name", "requires_allocation", "leave_validation_type",
            "sharqia_max_days", "company_id"]);
        // ⚠️ النشطُ المعتمدُ لشركة الموظف وحدَه. كانت القائمةُ تُقرأ بلا نطاقٍ
        // فتردّ خمسةً وثمانين نوعًا — فيها أنواعُ توطينٍ لبلادٍ أخرى (HK وID
        // وPL وIMSS) و«Strike»، وثلاثةُ «Maternity Leave» واثنا «Hajj Leave».
        // فيختار الموظفُ من قائمةٍ أكثرُها لا يخصّه، وتسعةُ أسماءٍ منها مكرَّرة
        // لا يُفرَّق بينها. (والأرشفةُ تُنقّي القاعدةَ، وهذا يحرس الشاشةَ ولو
        // عاد أحدٌ فأعاد تنشيط نوعٍ أجنبيّ.)
        const domain = [["active", "=", true]];
        const company = empId ? await employeeCompany(empId) : 0;
        if (company && fields.includes("company_id"))
          domain.push("|", ["company_id", "=", false], ["company_id", "=", company]);
        const recs = await odoo.searchRead("hr.leave.type", domain, fields, { limit: 100 });
        return {
          records: recs.map((r) => ({
            id: r.id, name: r.name,
            requiresAllocation: r.requires_allocation === true,
            validation: r.leave_validation_type || "",
            // سقفُ أيام النوع يصل الشاشةَ لتمنع الطلبَ قبل إرساله. والحدُ
            // نفسُه مفروضٌ في أودو — فالشاشةُ تُحسِن التجربة ولا تحرس وحدَها.
            maxDays: Number(r.sharqia_max_days || 0),
          })),
        };
      },
      async () => ({ records: FX.FX_LEAVE_TYPES })
    );
  },

  // إنشاء إجازة في Odoo (يُستدعى عند اعتماد طلب إجازة — الكتابة حسّاسة)
  async "leave.create"(params, ctx) {
    const empId = ctx?.user?.odooEmployeeId;
    return withOdoo(
      async () => {
        const id = await odoo.create("hr.leave", {
          employee_id: empId,
          holiday_status_id: params.leaveTypeId,
          request_date_from: params.from,
          request_date_to: params.to,
          name: params.reason || "طلب إجازة عبر البوابة",
        });
        return { odooId: id };
      },
      async () => ({ odooId: Math.floor(Math.random() * 9000) + 1000 }),
      { forceLiveErrors: true }
    );
  },

  // سجل الحضور
  //   ⚠️ كان يرجع سجلات أودو خامًّا (check_in/check_out بتوقيت UTC)، والشاشة
  //   تقرأ in/out/status/manual — فتظهر كل الأيام «—» والعدّادات أصفارًا.
  async "attendance.log"(params, ctx) {
    const empId = toEmpId(params?.employeeId) || ctx?.user?.odooEmployeeId;
    return withOdoo(
      async () => {
        if (!empId) throw new Error("المستخدم غير مربوط بموظف في Odoo");
        const fields = await availableFields("hr.attendance",
          ["check_in", "check_out", "worked_hours", "x_manual", "x_location_id",
           "x_in_range", "x_accuracy_m", "x_distance_m"]);
        const recs = await odoo.searchRead("hr.attendance",
          [["employee_id", "=", empId]], fields, { limit: 60, order: "check_in desc" });
        return { records: recs.map(mapAttendance) };
      },
      async () => ({ records: FX.FX_ATTENDANCE }),
      { emptyOnError: () => ({ records: [], unavailable: true }) }
    );
  },

  // حالة اليوم: هل سجّل حضوره؟ هل أغلقه؟ — تُقرأ من أودو لا من ذاكرة المتصفح.
  //   بدونها كانت شاشة البصمة تبدأ دائمًا بـ«لم يسجّل بعد»، فزر «انصراف»
  //   يردّ «لا يمكن تسجيل الانصراف قبل تسجيل الحضور» ولا يصل الخادم أصلًا.
  async "attendance.today"(params, ctx) {
    const empId = ctx?.user?.odooEmployeeId;
    const empty = { checkedIn: false, checkedOut: false, open: null, last: null, closedStale: 0 };
    return withOdoo(
      async () => {
        if (!empId) throw new Error("المستخدم غير مربوط بموظف في Odoo");
        const fields = await availableFields("hr.attendance",
          ["check_in", "check_out", "worked_hours", "x_location_id", "x_in_range", "x_manual"]);
        const known = await modelFieldNames("hr.attendance");
        const only = (o) => (known ? Object.fromEntries(Object.entries(o).filter(([k]) => known.has(k))) : {});
        const today = todayLocal();

        // ⚠️ كل يوم يقف بنفسه: بصمةٌ من أمسِ نُسي إغلاقها كانت تُحسب حضورًا
        // لليوم، فيجد الموظف زر «انصراف» صباحًا قبل أن يحضر. تُغلق هنا
        // بساعات دوامها وتُعلَّم يدوية ليصحّحها المسؤول، ولا تخصّ يومه.
        let closedStale = 0;
        try {
          const stale = (await odoo.searchRead("hr.attendance",
            [["employee_id", "=", empId], ["check_out", "=", false]],
            ["id", "check_in"], { limit: 20, order: "check_in desc" }))
            .filter((r) => localParts(r.check_in)?.date !== today);
          // ⚠️ لا يُغلقها النظام أبدًا.
          //   ساعاتُ يومٍ تدخل الراتب، وانصرافٌ يقدّره النظام رقمٌ لم يسجّله
          //   أحد. فتبقى الوردية مفتوحةً كما تركها صاحبها، ويُبلَّغ هو
          //   والموارد البشرية لتُغلق بطلب «تصحيح انصراف» بيد إنسان.
          for (const r of stale) {
            try {
              await flagOpenShift(empId, r.id, r.check_in);
              closedStale++;
            } catch (e) { console.warn("⚠️ تعذّر التنبيه على بصمة معلّقة", r.id, e.message); }
          }
        } catch (e) { console.warn("⚠️ تعذّر فحص البصمات المعلّقة:", e.message); }

        // نافذة أوسع من اليوم ثم تصفية بالتوقيت المحلّي: حدود اليوم بتوقيت
        // العمل لا بتوقيت UTC، وإلا زاحت بثلاث ساعات فاختلط آخر الليل بأمس.
        const since = new Date(Date.now() - 36 * 3600 * 1000).toISOString().slice(0, 19).replace("T", " ");
        const recs = (await odoo.searchRead("hr.attendance",
          [["employee_id", "=", empId], ["check_in", ">=", since]],
          fields, { limit: 20, order: "check_in desc" }))
          .filter((r) => localParts(r.check_in)?.date === today);

        const open = recs.find((r) => !r.check_out) || null;
        const last = recs[0] || null;
        return {
          checkedIn: !!last,
          checkedOut: !!(last && last.check_out && !open),
          open: open ? mapAttendance(open) : null,
          last: last ? mapAttendance(last) : null,
          closedStale,
        };
      },
      async () => ({ ...empty }),
      { emptyOnError: () => ({ ...empty, unavailable: true }) }
    );
  },

  // سلف الموظف من نظام القروض (loan.request) — يُربط بالموظف عبر جهة اتصاله
  async "loan.list"(params, ctx) {
    const empId = ctx?.user?.odooEmployeeId;
    return withOdoo(
      async () => {
        if (!empId) return { records: [] };
        if (!(await modelFieldNames("loan.request"))) return { records: [] };
        const emp = await odoo.searchRead("hr.employee", [["id", "=", empId]],
          ["work_contact_id", "user_partner_id"], { limit: 1 });
        const partner = emp[0]?.work_contact_id?.[0] || emp[0]?.user_partner_id?.[0];
        if (!partner) return { records: [] };
        const recs = await odoo.searchRead("loan.request", [["partner_id", "=", partner]],
          await availableFields("loan.request",
            ["name", "date", "loan_amount", "tenure", "interest_rate", "state", "loan_type_id"]),
          { order: "date desc", limit: 50 });
        return { records: recs.map(mapLoan) };
      },
      async () => ({ records: [] }),
      { emptyOnError: () => ({ records: [], unavailable: true }) }
    );
  },

  // نطاقات الحضور المعتمدة (sharqia.portal.location)
  async "location.list"() {
    return withOdoo(
      async () => ({
        records: await odoo.searchRead("sharqia.portal.location", [["active", "=", true]],
          await availableFields("sharqia.portal.location",
            ["name", "latitude", "longitude", "radius_m", "max_accuracy_m"]),
          { limit: 100 }),
      }),
      async () => ({ records: [] }),
      { emptyOnError: () => ({ records: [] }) }
    );
  },

  // مراقبة مواقع الحضور اليوم (لشاشة الموارد البشرية) — بيانات أودو لا عيّنات
  async "attendance.monitor"(params, ctx) {
    return withOdoo(
      async () => {
        const today = new Date().toISOString().slice(0, 10);
        const fields = await availableFields("hr.attendance",
          ["employee_id", "check_in", "check_out", "x_geo_lat", "x_geo_lng",
            "x_in_range", "x_accuracy_m", "x_distance_m", "x_location_id", "x_device"]);
        const recs = await odoo.searchRead("hr.attendance",
          [["check_in", ">=", `${today} 00:00:00`]], fields,
          { limit: 300, order: "check_in desc" });
        const hhmm = (v) => (v ? String(v).slice(11, 16) : "—");
        return {
          records: recs.map((r) => ({
            emp: r.employee_id?.[1] || "", empNo: String(r.employee_id?.[0] || ""),
            dept: "", branch: r.x_location_id?.[1] || "",
            in: hhmm(r.check_in), out: hhmm(r.check_out),
            lat: r.x_geo_lat || null, lng: r.x_geo_lng || null,
            accuracy: r.x_accuracy_m || 0, dist: r.x_distance_m || 0,
            radius: 0, within: !!r.x_in_range,
            method: "التطبيق", device: r.x_device || "",
            capturedAt: hhmm(r.check_in), suspicious: !r.x_in_range,
          })),
        };
      },
      async () => ({ records: [] }),
      { emptyOnError: () => ({ records: [] }) }
    );
  },

  // تسجيل حضور/انصراف — مع فرض النطاق الجغرافي على الخادم
  //   ⚠️ كان يكتب employee_id + check_in فقط، بوقت يحدّده العميل وبلا أي
  //   إحداثيات ولا تحقق نطاق — أي بصمة قابلة للتزوير بطلب HTTP واحد من أي مكان.
  async "attendance.punch"(params, ctx) {
    const empId = ctx?.user?.odooEmployeeId;
    return withOdoo(
      async () => {
        if (!empId) throw new Error("المستخدم غير مربوط بموظف في Odoo");
        const lat = Number(params.lat), lng = Number(params.lng);
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
          throw new Error("تعذّر تحديد موقعك. فعّل خدمة الموقع وحاول مرة أخرى.");
        }
        if (params.mock === true) throw new Error("تم رصد موقع مزيّف — لا يمكن تسجيل الحضور.");

        // النطاقات من أودو (لا إحداثيات مثبّتة في التطبيق)
        const { data: locData } = await runAction("location.list", {}, ctx);
        const locs = locData.records || [];
        if (!locs.length) throw new Error("لم تُضبط أي نطاقات حضور في Odoo (الإعدادات ← نطاقات الحضور).");

        const near = nearestLocation(lat, lng, locs);
        if (!near) throw new Error("تعذّر مطابقة موقعك بأي نطاق عمل.");
        // 150م هو ما يعطيه جهاز حقيقي داخل مبنى أو على شبكة الجوال. الحد
        // القديم (50) كان يرفض معظم البصمات الصادقة برسالة «دقة الموقع ضعيفة».
        const maxAcc = near.location.max_accuracy_m || 150;
        const acc = Number(params.accuracy);
        if (Number.isFinite(acc) && acc > maxAcc) {
          throw new Error(
            `دقة تحديد موقعك ${Math.round(acc)}م والحد المسموح ${maxAcc}م. ` +
            "اخرج قرب نافذة أو مكان مكشوف، وفعّل «الموقع الدقيق» في إعدادات التطبيق، ثم أعد المحاولة.");
        }
        // هامش عدم اليقين: من يقف على حدّ النطاق وجهازه يخطئ ±40م يُرفض ظلمًا.
        // المسافة المؤكَّدة = المسافة المقيسة ناقص خطأ القياس.
        //   ⚠️ والهامش مسقوف بخمسين مترًا: كان مسقوفًا بحدّ الدقة (150م)،
        //   فمن يقف على 400م من نطاقٍ نصفُ قطره 300 يُحسب داخله لأن جهازه
        //   يخطئ 150 — وهو خارجه يقينًا.
        const SLACK_MAX = 50;
        const slack = Number.isFinite(acc) ? Math.min(Math.round(acc), SLACK_MAX) : 0;
        const inRange = near.within || near.distance - slack <= (near.location.radius_m || 0);
        if (!inRange) {
          throw new Error(
            `أنت خارج نطاق «${near.location.name}» بمسافة ${near.distance} متر ` +
            `(النطاق ${near.location.radius_m || 0}م).`);
        }

        // وقت الخادم دائمًا — لا نثق بوقت الجهاز
        const now = new Date().toISOString().slice(0, 19).replace("T", " ");
        const geo = {
          x_in_range: true, x_location_id: near.location.id,
          ...(params.device ? { x_device: String(params.device).slice(0, 80) } : {}),
          ...(params.verify ? { x_verify: String(params.verify).slice(0, 60) } : {}),
        };
        const known = await modelFieldNames("hr.attendance");
        const only = (o) => (known ? Object.fromEntries(Object.entries(o).filter(([k]) => known.has(k))) : {});

        // صورة لحظة البصمة (اختيارية): دليلٌ على حضور الشخص لا جهازه وحده
        const photo = (() => {
          const m = String(params.photo || "").match(/^data:image\/(png|jpe?g|webp);base64,(.+)$/i);
          if (!m) return null;
          if (m[2].length > 3 * 1024 * 1024) return null;   // ~2.2 ميجابايت
          return m[2];
        })();

        // أودو 19 يحمل حقول موقع قياسية تعرضها شاشة الحضور نفسها. كانت
        // البوابة تتجاهلها وتكتب حقولها الخاصة فقط — فلا يظهر مكان البصمة
        // في موديول الحضور إطلاقًا مهما سُجّل.
        const native = (dir) => ({
          [`${dir}_latitude`]: lat,
          [`${dir}_longitude`]: lng,
          [`${dir}_location`]: near.location.name || "",
          [`${dir}_mode`]: "systray",
          ...(params.device ? { [`${dir}_browser`]: String(params.device).slice(0, 120) } : {}),
        });

        // ⚠️ الوجهُ بعد النطاق لا قبله: من كان خارج موقعه لا يُسأل عن وجهه
        //    أصلًا — فالسؤالُ الأوّل «أين أنت؟» لا «من أنت؟». وترتيبُ
        //    الرسائل هو ما يفهمه صاحبُ الجهاز: رسالةُ موقعٍ ثمّ رسالةُ وجه.
        const face = await verifyFace(empId, params, ctx);

        if (params.op === "in") {
          const openNow = await odoo.searchRead("hr.attendance",
            [["employee_id", "=", empId], ["check_out", "=", false]],
            ["id", "check_in"], { limit: 1, order: "check_in desc" });
          if (openNow.length) {
            // ⚠️ اليومُ يومُ الرياض لا يومُ غرينتش: المقارنة كانت على UTC،
            //   ويومُه ينقلب الساعة الثالثة فجرًا — فالوردية المفتوحة مساءً
            //   تصير «من أمس» عند الثالثة فتُغلق تلقائيًّا. وبقيةُ الملف
            //   تحسب بتوقيت العمل، فانفردت هذه بالخطأ.
            const openDay = localParts(openNow[0].check_in)?.date;
            if (openDay === todayLocal()) {
              throw new Error("لديك حضور مفتوح اليوم — سجّل الانصراف أولًا.");
            }
            // ⚠️ وردية يومٍ سابق بلا انصراف: لا يُغلقها النظام بوقتٍ يخترعه.
            //   يُبلَّغ صاحبها والموارد البشرية، ويُقال له صراحةً ما يفعل —
            //   فتُغلق بطلب «تصحيح انصراف» بوقتٍ يعرفه إنسان لا بتقدير آلة.
            const inL = localParts(openNow[0].check_in);
            await flagOpenShift(empId, openNow[0].id, openNow[0].check_in);
            throw new Error(
              `لديك وردية مفتوحة من ${inL ? inL.date + " الساعة " + inL.hhmm : "يوم سابق"} `
              + "لم تُسجَّل لها بصمة انصراف. ارفع طلب «تصحيح انصراف» ليُغلقها المسؤول "
              + "بالوقت الصحيح، ثم سجّل حضور اليوم.");
          }
          const id = await odoo.create("hr.attendance", {
            employee_id: empId, check_in: now,
            ...only({
              ...geo, ...native("in"),
              x_geo_lat: lat, x_geo_lng: lng,
              x_accuracy_m: Number.isFinite(acc) ? Math.round(acc) : 0,
              x_distance_m: near.distance,
              ...(photo ? { x_photo: photo } : {}),
              ...face.vals,
            }),
          });
          return { odooId: id, op: "in", at: now, location: near.location.name,
            distance: near.distance, face: face.out };
        }

        const open = await odoo.searchRead("hr.attendance",
          [["employee_id", "=", empId], ["check_out", "=", false]], ["id"], { limit: 1, order: "check_in desc" });
        if (!open.length) throw new Error("لا يوجد سجل حضور مفتوح لتسجيل الانصراف.");
        await odoo.write("hr.attendance", open[0].id, {
          check_out: now,
          ...only({
            ...geo, ...native("out"),
            x_out_lat: lat, x_out_lng: lng,
            // ⚠️ دقة/مسافة الانصراف كانت تُكتب فوق قيم الحضور فتضيع بيانات الدخول
            x_out_accuracy_m: Number.isFinite(acc) ? Math.round(acc) : 0,
            x_out_distance_m: near.distance,
            ...(photo ? { x_out_photo: photo } : {}),
            ...face.vals,
          }),
        });
        return { odooId: open[0].id, op: "out", at: now, location: near.location.name,
          distance: near.distance, face: face.out };
      },
      async () => ({ odooId: Math.floor(Math.random() * 9000) + 1000, op: params.op }),
      { forceLiveErrors: true }
    );
  },

  // ---- الحضور الذكي بالوجه: الحالة والتسجيل والسحب ----
  //
  // ⚠️ كلُّها على صاحب الجلسة وحدَه: رقمُ الموظف يُقرأ من الجلسة لا من
  //    الحمولة، فلا يُسجَّل وجهٌ باسم غيره ولا يُمحى وجهُ أحد.
  async "face.status"(params, ctx) {
    const empId = ctx?.user?.odooEmployeeId;
    return withOdoo(
      async () => {
        if (!empId) return { eligible: false, enabled: false, reason: "unlinked" };
        return await odoo.execKw("hr.employee", "sharqia_face_status", [[empId]]);
      },
      async () => ({ eligible: false, enabled: false }),
      { emptyOnError: () => ({ eligible: false, enabled: false, unavailable: true }) }
    );
  },

  async "face.consent"(params, ctx) {
    const empId = ctx?.user?.odooEmployeeId;
    if (!empId) throw new Error("حسابك غير مربوط بملفك الوظيفي.");
    return withOdoo(
      async () => {
        await odoo.execKw("hr.employee", "sharqia_face_consent",
          [[empId], ctx?.user?.name || ""]);
        return { ok: true };
      },
      async () => ({ ok: true }),
      { forceLiveErrors: true }
    );
  },

  async "face.enroll"(params, ctx) {
    const empId = ctx?.user?.odooEmployeeId;
    if (!empId) throw new Error("حسابك غير مربوط بملفك الوظيفي.");
    const samples = Array.isArray(params?.samples) ? params.samples : [];
    if (samples.length < 3)
      throw new Error("يلزم ثلاثُ لقطاتٍ لوجهك — صوّر مرّةً أخرى.");
    return withOdoo(
      async () => {
        await odoo.execKw("hr.employee", "sharqia_face_enroll",
          [[empId], samples, ctx?.user?.name || ""]);
        return { ok: true };
      },
      async () => ({ ok: true }),
      { forceLiveErrors: true }
    );
  },

  async "face.withdraw"(params, ctx) {
    const empId = ctx?.user?.odooEmployeeId;
    if (!empId) throw new Error("حسابك غير مربوط بملفك الوظيفي.");
    return withOdoo(
      async () => {
        await odoo.execKw("hr.employee", "sharqia_face_forget",
          [[empId], ctx?.user?.name || "", true]);
        return { ok: true };
      },
      async () => ({ ok: true }),
      { forceLiveErrors: true }
    );
  },

  // إنشاء مصروف/سلفة في Odoo (hr.expense) — يُستدعى عند اعتماد طلب مالي
  async "expense.create"(params, ctx) {
    const empId = ctx?.user?.odooEmployeeId;
    return withOdoo(
      async () => {
        const id = await odoo.create("hr.expense", {
          name: params.title || "مصروف عبر البوابة",
          employee_id: empId,
          total_amount: Number(params.amount) || 0,
          // product_id قد يكون مطلوبًا حسب إعداد Odoo — يُضبط لصنف عام إن لزم
          ...(params.productId ? { product_id: params.productId } : {}),
        });
        return { odooId: id, model: "hr.expense" };
      },
      async () => ({ odooId: Math.floor(Math.random() * 9000) + 1000, model: "hr.expense" }),
      { forceLiveErrors: true }
    );
  },

  // إنشاء طلب موافقة عام (approval.request) — للطلبات البسيطة إن رغبت باستخدام تطبيق Approvals
  async "approval.create"(params, ctx) {
    const empId = ctx?.user?.odooEmployeeId;
    return withOdoo(
      async () => {
        // يتطلب وجود approval.category مناسبة؛ params.categoryId يحدّدها
        const id = await odoo.create("approval.request", {
          name: params.title || "طلب موافقة",
          category_id: params.categoryId,
          request_owner_id: ctx?.user?.odooUserId || false,
          reason: params.desc || "",
          ...(empId ? { employee_id: empId } : {}),
        });
        return { odooId: id, model: "approval.request" };
      },
      async () => ({ odooId: Math.floor(Math.random() * 9000) + 1000, model: "approval.request" }),
      { forceLiveErrors: true }
    );
  },

  // فحص توفّر تطبيق Approvals في نسخة Odoo لديك
  async "approval.available"() {
    return withOdoo(
      async () => {
        const m = await odoo.searchRead("ir.model", [["model", "=", "approval.request"]], ["id"], { limit: 1 });
        return { available: m.length > 0 };
      },
      async () => ({ available: false })
    );
  },

  // ---- محرّك الطلبات في Odoo (sharqia.portal.request) — Odoo مصدر الحقيقة ----
  async "request.create"(params, ctx) {
    const empId = ctx?.user?.odooEmployeeId;
    const details = collectDetails(params);            // كل ما أرسله التطبيق
    const detailVals = mapDetailFields(details);       // ما يُعيَّن منه على أعمدة
    return withOdoo(
      async () => {
        // ⚠️ كان employee_id = صاحب الجلسة دائمًا، فطلبُ المدير نيابةً عن
        // موظفه يظهر في أودو باسم المدير: الإجازة تُخصم من رصيد المدير،
        // والخطاب يصدر باسمه، والموظف المستفيد لا أثر له إطلاقًا.
        await assertServiceAllowed(params, ctx);
        const owner = await resolveBeneficiary(params, ctx);
        assertGeneralHasBody(params);
        assertTextLimits(params);
        assertContactShapes(params);
        assertLeaveShape(params);
        await assertLeaveSigned(params, ctx);
        await assertAttendanceFixQuota(params, owner, ctx);
        await assertNoLeaveOverlap(params, owner);
        await assertHajjOnce(params, owner);
        await assertHajjSeason(params, owner);
        assertUrgentSameDay(params, owner);
        assertSickWindow(params, owner);
        await assertLeaveWindowOpen(params, owner);

        const vals = {
          employee_id: owner,
          category: params.category || "general",
          service: params.service,
          title: smartTitle(params),
          description: params.desc || params.description || "",
          priority: { "عادية": "0", "متوسطة": "1", "عاجلة": "2" }[params.priority] || "0",
          confidential: !!params.confidential,
          extra_json: JSON.stringify(details),         // التفاصيل كاملة دائمًا
          // مقدّم الطلب الفعلي: صاحب الجلسة. حين يُقدَّم الطلب نيابةً عن موظف
          // آخر يبقى employee_id هو المستفيد، فبدون هذا الحقل لا يظهر في أودو
          // من قدّمه إطلاقًا.
          requested_by: [ctx?.user?.name, ctx?.user?.login].filter(Boolean).join(" · ") || "",
          ...detailVals,
        };

        // أرسل فقط الحقول الموجودة فعلًا في الموديل (أدون قديم لا يُفشل الطلب)
        const known = await requestFieldNames();
        const dropped = [];
        let payload;
        if (known) {
          payload = {};
          for (const [k, v] of Object.entries(vals)) {
            if (known.has(k)) payload[k] = v;
            else dropped.push(k);
          }
        } else {
          payload = {};
          for (const [k, v] of Object.entries(vals)) {
            if (REQUEST_BASE_FIELDS.includes(k)) payload[k] = v;
            else dropped.push(k);
          }
        }
        // لو تعذّر تخزين التفاصيل في أعمدتها، ألحِقها بالوصف حتى تبقى مرئية
        if (dropped.length && Object.keys(details).length) {
          const summary = detailsSummary(details);
          if (summary) payload.description = `${payload.description || ""}\n\n— تفاصيل الطلب —\n${summary}`.trim();
        }

        // توأمٌ أُنشئ قبل ثوانٍ بالخدمة والعنوان نفسِهما لصاحبه نفسِه = ضغطةٌ
        // مكرّرة: يُردّ رقمُه ولا يُنشأ ثانٍ. ويُرجَّح المرفقُ على التوأم: من
        // ضغط مرّتين لم يُرفق مرّتين.
        const twin = await findRecentTwin(owner, payload.service, payload.title);
        if (twin) {
          console.warn(`↺ طلبٌ مكرّر: رُدَّ ${twin.name} بدل إنشاء ثانٍ`);
          return { odooId: twin.id, ...twin, duplicate: true };
        }

        // ⚠️ حارسٌ صامتٌ للفحص على القاعدة الحيّة: إنشاءُ الطلب يُشعر صاحبَ
        //    المرحلة في جهازه، وفحصُ سلوكٍ كان يُنشئ طلبًا تجريبيًّا فيصل
        //    مديرًا إشعارٌ عن طلبٍ لا وجودَ له — وقع فعلًا. وما خرج إلى
        //    الجهاز لا يُستعاد، فالحذفُ بعده لا يردّ شيئًا.
        const id = ctx?.silent
          ? await odoo.execKw("sharqia.portal.request", "create", [payload],
            { context: { sharqia_silent: true } })
          : await odoo.create("sharqia.portal.request", payload);

        // ارفع المرفقات التي وصلت بمحتواها واربطها بالطلب.
        // ⚠️ الرفع بالتوازي لا بالتتابع: كل مرفق كان يُرفع ثم يُنتظر ثم التالي،
        // فطلبٌ بخمسة مرفقات = خمسة أزمنة ذهابٍ وإياب متراكمة إلى Odoo.sh، وقد
        // يتجاوز مجموعُها مهلة nginx (60ث) فيرتدّ الطلب 504 ولا يُحفظ. بالتوازي
        // يصير الزمنُ زمنَ أبطأ مرفقٍ لا مجموعَها. وفشلُ مرفقٍ لا يُسقط البقية
        // ولا يُفشل الطلب — يُسجَّل فقط.
        const files = (params.attachments || []).filter((a) => a && (a.base64 || a.data));
        const attResults = await Promise.all(files.map((f) =>
          odoo.create("ir.attachment", {
            name: f.name || f.fileName || "مرفق",
            datas: f.base64 || f.data,
            res_model: "sharqia.portal.request",
            res_id: id,
          }).catch((e) => { console.warn("تعذّر رفع مرفق للطلب", id, e.message); return null; })
        ));
        const attIds = attResults.filter((x) => x != null);
        if (attIds.length && (!known || known.has("attachment_ids"))) {
          try { await odoo.write("sharqia.portal.request", id, { attachment_ids: [[6, 0, attIds]] }); }
          catch (e) { console.warn("تعذّر ربط المرفقات بالطلب", id, e.message); }
        }

        // مرحلة أولى بلا صاحب تُتخطّى عند الإنشاء لا تُترك تعلق: طلب المدير
        // لنفسه (ولا مدير فوقه بحساب فعّال) كان يقف في «بانتظار المدير
        // المباشر» فلا يعتمده هو — لا اعتماد ذاتيًّا — ولا الموارد البشرية.
        // ⚠️ مسار الخدمة لا مسار التصنيف: أودو يمشي بمسار الخدمة (زيادة راتب:
        // موارد بشرية ← مالية)، وكان هنا يُقرأ مسار التصنيف فتُكتب مرحلةٌ لا
        // تطابق stage_index — فيُختم توقيع الموارد البشرية في خانة المالية.
        const flow = flowFor(payload.category, payload.service);
        if (flow[0] === "manager" && flow[1] && flow[1] !== "done"
            && await managerStageIsVacant(owner)) {
          const skip = { state: flow[1] };
          if (!known || known.has("stage_index")) skip.stage_index = 1;
          try {
            await odoo.write("sharqia.portal.request", id, skip);
            console.warn(`↷ الطلب ${id}: تُخطّيت مرحلة المدير (لا مدير مباشر يعتمد للموظف ${owner})`);
          } catch (e) {
            console.warn("⚠️ تعذّر تخطّي مرحلة المدير:", e.message);
          }
        }

        const recs = await odoo.searchRead("sharqia.portal.request", [["id", "=", id]],
          ["name", "state", "category", "service", "title"], { limit: 1 });
        // ⚠️ بلا await: البلاغُ أُنشئ، وتعذُّرُ البريدِ أو الإشعارِ لا
        //   يُسقط الطلبَ على المُبلِّغ ولا يُبقيه ينتظر خادمَ بريد.
        if (payload.confidential)
          notifyConfidential(id, recs[0]?.name || String(id), payload.service)
            .catch((e) => console.warn("⚠️ تعذّر تبليغُ البلاغ السري:", e.message));
        return { odooId: id, ...recs[0] };
      },
      async () => ({ odooId: Math.floor(Math.random() * 9000) + 1000, name: "HR-REQ-DEMO", state: "submitted" }),
      { forceLiveErrors: true }
    );
  },

  async "request.list"(params, ctx) {
    const empId = ctx?.user?.odooEmployeeId;
    const role = ctx?.user?.role || "employee";
    const viewerKey = empId ? "E" + empId : "";
    // inbox = ما ينتظر إجراء صاحب الجلسة.
    //   المدير: مرؤوسوه المباشرون عبر hr.employee.parent_id (أودو يدعم المسار
    //   المنقّط في الـ domain، فلا حاجة لتخزين شجرة الإدارة في users.json).
    //   الموارد البشرية/المالية/التقنية: كل ما هو مفتوح — والواجهة تفلتر المرحلة.
    let domain;
    if (params?.scope === "all") domain = [];
    else if (params?.scope === "inbox") {
      // مرحلة «إقرار الموظف» تقلب القاعدة: صاحب الطلب هو المعتمِد. فلكل
      // موظف — مهما كان دوره — صندوقُ واردٍ يضمّ مخالصته حين تبلغ إقراره،
      // ويُستثنى غيرُه منها فلا تظهر للموارد البشرية كأنها تنتظرهم.
      const ownAck = empId
        ? [["employee_id", "=", empId], ["state", "=", "employee"]] : null;
      // ⚠️ ومهمّةٌ رُشِّح فيها مرافقًا تنتظر ردَّه هو: مرحلتها الأولى موافقته،
      // فتكون في صندوقه مهما كان دوره. وكذلك انتدابُ موظفٍ من فريقه ينتظر
      // اعتمادَه مديرًا — وهي طلباتُ غيره لا تظهر في وارده بلا هذا.
      const asCompanion = empId
        ? [["companion_line_ids.employee_id", "=", empId],
          ["companion_line_ids.state", "=", "pending"],
          ["state", "=", "companions"]] : null;
      const asCompanionMgr = empId
        ? [["companion_line_ids.manager_id", "=", empId],
          ["companion_line_ids.state", "=", "accepted"],
          ["companion_line_ids.mgr_state", "=", "pending"]] : null;
      let roleDomain = null;
      // ⚠️ و«hrm» مع حَمَلةِ الأدوار: كان دورُ مدير الموارد البشرية ساقطًا
      //   من فرعَي الدور كليهما، فلا يصله إلّا ما هو في وارد الموظف
      //   العاديّ — صندوقٌ شبه فارغ لمن تأتيه مرحلةُ «الموارد البشرية» عن
      //   كلّ موظفٍ في المنشأة ومرحلتُه هو «مدير الموارد البشرية».
      if (["hr", "hrm", "finance", "it", "admin"].includes(role)) {
        roleDomain = [["state", "not in", CLOSED_STATES],
          ["state", "!=", "employee"]];
        // ⚠️ والبلاغاتُ السريّةُ تُستثنى من وارِد حَمَلةِ الأدوار كلِّهم
        //   إلّا مُستقبِلَها — وإلّا شكا الموظفُ من زميلٍ فوصلت شكواه إليه.
        if (!(await isConfidentialReader(ctx?.user)))
          roleDomain.push(["confidential", "=", false]);
      }
      // ⚠️ ومن تحت إدارتِه يراه كلُّ مستخدمٍ لا حاملُ دور «مدير» وحدَه:
      //   كثيرٌ ممّن يُدير قسمًا حسابُه بدور «موظف»، فكانت شاشةُ «فريقي»
      //   تعرض له موظفيه ووارِدُه لا يعرفهم — فيرى الرجلَ ولا يرى طلبَه.
      //   والإدارةُ تُقرأ من أودو لا من حقل الدور.
      //
      // ⚠️ ولا شرطَ حالةٍ عليه: المديرُ يتابع طلبات فريقه إلى نهايتها. كان
      //   المغلقُ يُستبعَد، فيختفي الطلب من «طلبات موظفيي» في اللحظة التي
      //   يعتمده فيها ولا يجده في «منجزة» — كأنّ موافقته أضاعته.
      const teamDom = empId ? await teamRequestDomain(empId) : null;
      // ⚠️ ومديرُ القسم صاحبِ المرحلة يراها في صندوقه ولو لم يحمل دورَها:
      // مديرُ قسم التقنية تُعتمد عنده مراحل التقنية، ومديرُ المالية مراحلُها.
      // وكان المرشِّح بعد القراءة يسمح بها والنطاقُ لا يجلبها أصلًا — فلا
      // تصله إلا طلباتُ فريقه، ويبقى اعتمادٌ مطلوبٌ منه لا يراه.
      const deptOwned = [...(await ownedStagesByDepartment(empId))];
      const deptDomain = deptOwned.length
        ? [["state", "in", deptOwned]] : null;
      domain = orDomains(ownAck, asCompanion, asCompanionMgr, deptDomain, teamDom, roleDomain)
        || [["id", "=", 0]];
    } else {
      // «طلباتي» تضمّ المهمّات التي رُشِّح فيها مرافقًا: اسمه فيها وغيابُه
      // عن موقعه يُبنى عليها، فلا تُخفى عنه.
      domain = ["|", ["employee_id", "=", empId], ["companion_ids", "in", [empId]]];
    }
    return withOdoo(
      async () => {
        const fields = await requestReadFields();
        // ⚠️ صندوق المعتمِد يُرتَّب بالأولوية ثم بالأحدث: «عاجلة» كانت تُختار
        // في النموذج ولا يترتّب عليها شيء، فيظنّ صاحبها أنه تعجّل وطلبُه في
        // آخر القائمة. أما «طلباتي» فتبقى بالأحدث — ترتيبُ صاحبها زمنيّ.
        const order = params?.scope === "inbox"
          ? "priority desc, create_date desc" : "create_date desc";
        let recs = await odoo.searchRead("sharqia.portal.request", domain, fields,
          { order, limit: 200 });
        // inbox=true تعلّم الطلب بأنه ينتظر إجراء صاحب الجلسة، فتعرضه شاشة
        // المدير حتى لو تعذّر تحميل قائمة الفريق.
        const inbox = params?.scope === "inbox";
        // mgrVacant: مرحلة المدير بلا صاحب — الواجهة تُظهر أزرار الاعتماد
        // للموارد البشرية عندها بدل «هذا الطلب ليس ضمن مهامك الحالية».
        let vacancy = new Map();
        try {
          vacancy = await managerVacancy(recs.map((r) => r.employee_id?.[0]));
        } catch (e) { console.warn("⚠️ تعذّر فحص مرحلة المدير:", e.message); }
        // مراحلُ يملكها هذا المستخدم بإدارته لا بدوره — تُقرأ مرّةً للقائمة
        // كلّها لا لكل طلب.
        const deptStages = await ownedStagesByDepartment(empId);
        // مهمّاتٌ تنتظر هذا المستخدم بعينه: مرافقًا لم يردّ، أو مديرًا لم
        // يعتمد انتداب موظفه. تُقرأ أسطرها مرّةً للقائمة كلّها لا لكل طلب.
        const myMission = new Set();
        try {
          const missionIds = recs.filter((r) => (r.companion_ids || []).length)
            .map((r) => r.id);
          if (empId && missionIds.length) {
            const mine = await odoo.searchRead("sharqia.portal.mission.companion",
              ["&", ["request_id", "in", missionIds],
                "|", "&", ["employee_id", "=", empId], ["state", "=", "pending"],
                "&", ["manager_id", "=", empId],
                "&", ["state", "=", "accepted"], ["mgr_state", "=", "pending"]],
              ["request_id"], { limit: 200 });
            mine.forEach((l) => myMission.add(l.request_id?.[0]));
          }
        } catch (e) {
          console.warn("⚠️ تعذّرت قراءة أسطر المرافقين للوارد:", e.message);
        }
        // ⚠️ صندوق الوارد ما ينتظر إجراءك أنت، لا كلَّ ما هو مفتوح. والنطاق
        // وحده لا يكفي: المرحلة الجارية تُحسب من مسار الخدمة لا من الحالة —
        // طلبٌ حالته «submitted» قد تكون أولى مراحله الموارد البشرية لا
        // المدير. فكان المدير يرى طلبات فريقه كلَّها ولو لم يكن في مسارها
        // أصلًا — شهادةُ راتبٍ طريقها الموارد البشرية وحدها تصله ولا شأن له
        // بها — وترى الموارد البشرية ما ينتظر المديرين. فتُصفّى بالمرحلة.
        if (inbox && role !== "admin") {
          recs = recs.filter((r) => {
            const flow = flowFor(r.category, r.service, ((r.companion_ids||[]).length>0));
            const stage = r.state === "submitted" ? flow[0] : r.state;
            // مرحلة «إقرار الموظف» يملكها صاحب الطلب وحده مهما كان دوره
            if (stage === "employee") return !!empId && r.employee_id?.[0] === empId;
            // ⚠️ ومهمّةٌ رُشِّح فيها مرافقًا تنتظر ردَّه هو لا دورَه: كانت
            // تُقصى هنا بعد أن جاء بها النطاق، لأن مرحلتها ليست مرحلة أحد.
            // وكذلك انتدابُ موظفٍ من فريقه ينتظر اعتمادَه مديرًا.
            if (myMission.has(r.id)) return true;
            // ومرحلة المرافقين لا يراها في وارده من لا سطر له فيها: ليست
            // مرحلة الموارد البشرية ولا المدير حتى يردّ أهلُها.
            if (stage === "companions") return false;
            // ⚠️ المدير يُصفّى بعضويّة المسار لا بالمرحلة الجارية: اعتمادُه
            // مطلوبٌ فيه فيتابعه إلى نهايته، ويبقى في «منجزة» بعد موافقته.
            // ولو صُفّي بالمرحلة لاختفى لحظةَ اعتماده. وما ليس في مساره
            // أصلًا — شهادةُ راتبٍ طريقها الموارد البشرية — لا يصله أبدًا.
            if (deptStages.has(stage)) return true;
            if (role === "manager") return flow.includes("manager");
            // ومرحلةُ مديرٍ لا وجود له ترثها الموارد البشرية، وإلا وقف الطلب
            return stage === role
              || (role === "hr" && stage === "manager"
                  && vacancy.get(r.employee_id?.[0]) === true);
          });
        }
        // ⚠️ الرابط يُرسَل مع القائمة أيضًا لا مع القراءة المفردة وحدها:
        // شاشة التفاصيل تقرأ الطلب من القائمة المحمّلة ولا تنادي الخادم
        // ثانيةً، فكانت docUrl غائبةً دائمًا ولا يظهر زرُّ المستند في أيّ
        // طلب — لا نموذج إجازة ولا محضر عهدة ولا خطاب.
        let docs = new Map();
        try { docs = await docUrlMap(recs); }
        catch (e) { console.warn("⚠️ تعذّر حساب روابط المستندات:", e.message); }
        return {
          records: recs.map((r) => {
            // ⚠️ inbox كانت راية النطاق المطلوب لا صفةَ الطلب: يفتح الموظف
            // «طلباتي» فتصل مخالصته وinbox=false، فتقول شاشة التفاصيل إن
            // الطلب ليس ضمن مهامه — وهي مرحلته هو. والواجهة لا تملك بديلًا:
            // كائن «الموظف الحالي» فيها ثابتٌ بمعرّفٍ فارغ في الوضع الحقيقي.
            //
            // فالمرحلة التي يملكها صاحب الطلب تُعلَّم دائمًا، في أي نطاق.
            const flow = flowFor(r.category, r.service, ((r.companion_ids||[]).length>0));
            const stage = r.state === "submitted" ? flow[0] : r.state;
            // ⚠️ الرايةُ تقول «ينتظر إجراءك أنت الآن» لا «هو في قائمتك»:
            // صارت قائمةُ المدير تضمّ ما اعتمده وانتهى، فلو رُفعت الراية على
            // كل ما فيها لظهرت له أزرار اعتمادٍ على طلبٍ أغلقه بنفسه.
            const awaitsMe = !CLOSED_STATES.includes(r.state) && (
              stage === "employee"
                ? (!!empId && r.employee_id?.[0] === empId)
                : role === "admin" ? true
                  : deptStages.has(stage) ? true
                  : role === "manager"
                    ? (stage === "manager" && r.employee_id?.[0] !== empId)
                    : (stage === role
                       || (role === "hr" && stage === "manager"
                           && vacancy.get(r.employee_id?.[0]) === true)));
            return {
              ...maskConfidential(mapRequestRecord(r), viewerKey),
              inbox: awaitsMe,
              mgrVacant: vacancy.get(r.employee_id?.[0]) === true,
              docUrl: docs.get(r.id) || "",
            };
          }),
        };
      },
      async () => ({ records: [] })
    );
  },

  // قراءة طلب واحد بالتفاصيل — يقبل رقم Odoo أو رقم الطلب النصي (HR-REQ-000x)
  async "request.read"(params, ctx) {
    const empId = ctx?.user?.odooEmployeeId;
    const viewerKey = empId ? "E" + empId : "";
    const raw = String(params?.id ?? "");
    const numeric = /^\d+$/.test(raw) ? Number(raw) : null;
    return withOdoo(
      async () => {
        const domain = numeric ? [["id", "=", numeric]] : [["name", "=", raw]];
        // ⚠️ النطاقُ لا يأتي من العميل. كان `scope=all` يُرسله الخادمُ لكلِّ
        // دورٍ يعتمد شيئًا، فيُلغي شرطَ الملكية ويفتح كلَّ طلبٍ في المنشأة
        // لمن بدّل الرقم. والإذنُ الآن يُحسَب من الطلب نفسِه بعد قراءته:
        // صاحبُه، أو مرافقٌ فيه، أو الموارد البشرية، أو معتمِدٌ في مرحلةٍ
        // جاريةٍ أو مضت — وما عدا ذلك «غير موجود».
        //   (والمرافقُ يصله إشعارُ «أنت ضمن مهمّة عمل» فيفتحه، فلا يُحجب.)
        const fields = await requestReadFields();
        const recs = await odoo.searchRead("sharqia.portal.request", domain, fields, { limit: 1 });
        if (!recs.length) return null;
        if (!(await canReadRequest(ctx?.user, recs[0]))) return null;
        const owner = recs[0].employee_id?.[0];
        let mgrVacant = false;
        try { mgrVacant = (await managerVacancy([owner])).get(owner) === true; }
        catch (e) { console.warn("⚠️ تعذّر فحص مرحلة المدير:", e.message); }
        // ⚠️ inbox تصل مع القائمة ولا تصل مع القراءة المفردة — فشاشة التفاصيل
        // كانت تجهل أن الطلب ينتظر صاحبه، فلا تعرض له زرّ الإقرار. والمرحلة
        // مرحلتُه وهو وحده من يملكها.
        const flow = flowFor(recs[0].category, recs[0].service, ((recs[0].companion_ids||[]).length>0));
        const stage = recs[0].state === "submitted" ? flow[0] : recs[0].state;
        const inbox = stage === "employee" && !!empId && owner === empId;
        const docUrl = await requestDocUrl(recs[0]);
        // التعليقات: تُكتب في محادثة الطلب في أودو ولم تكن تُقرأ منها
        // أبدًا — فتعليق المدير على طلب موظفه يُكتب ويختفي، وتبقى
        // الشاشة تقول «لا توجد تعليقات بعد».
        //
        // نقرأ رسائل التعليق وحدها: mail.message يحمل معها سجلّ تغيّر
        // الحقول (tracking) وهو ضجيجٌ لا يعني قارئ الطلب.
        let comments = [];
        try {
          const msgs = await odoo.searchRead("mail.message",
            [["model", "=", "sharqia.portal.request"], ["res_id", "=", recs[0].id],
             ["message_type", "in", ["comment", "email"]]],
            ["body", "author_id", "date", "attachment_ids"],
            { limit: 100, order: "date asc" });
          const strip = (h) => String(h || "")
            .replace(/<br\s*\/?>/gi, "\n").replace(/<\/p>/gi, "\n")
            .replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ")
            .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
            .replace(/\n{3,}/g, "\n\n").trim();
          comments = msgs.map((m) => ({
            by: m.author_id?.[1] || "—",
            text: strip(m.body),
            at: m.date,
            atts: (m.attachment_ids || []).map((aid) => ({ id: aid, url: `/api/attachments/${aid}` })),
          })).filter((c) => c.text || c.atts.length);
        } catch (e) {
          console.warn("⚠️ تعذّرت قراءة تعليقات الطلب:", e.message);
        }
        // مهمّة العمل: ردود المرافقين ومديريهم — يراها الجميع، ويردّ عليها
        // صاحبُ سطرها وحده. والموارد البشرية تقرأ منها من يذهب فعلًا.
        let companions = [];
        try {
          const lines = await odoo.searchRead("sharqia.portal.mission.companion",
            [["request_id", "=", recs[0].id]],
            ["employee_id", "manager_id", "state", "note", "responded_on",
              "mgr_state", "mgr_note", "mgr_on"], { limit: 50 });
          companions = lines.map((l) => ({
            lineId: l.id,
            empId: l.employee_id?.[0] || 0, name: l.employee_id?.[1] || "",
            managerId: l.manager_id?.[0] || 0, manager: l.manager_id?.[1] || "",
            state: l.state, note: l.note || "", respondedOn: odooDtToIso(l.responded_on),
            mgrState: l.mgr_state, mgrNote: l.mgr_note || "", mgrOn: odooDtToIso(l.mgr_on),
            canRespond: !!empId && l.employee_id?.[0] === empId && l.state === "pending",
            canManage: !!empId && l.manager_id?.[0] === empId
              && l.state === "accepted" && l.mgr_state === "pending",
          }));
        } catch (e) {
          console.warn("⚠️ تعذّرت قراءة ردود المرافقين:", e.message);
        }
        return maskConfidential(
          { ...mapRequestRecord(recs[0]), mgrVacant, inbox, docUrl, comments, companions },
          viewerKey);
      },
      async () => null
    );
  },

  // اعتماد/رفض من التطبيق: التحقق من الصلاحية يتم في الـ backend، ثم ينفّذ Odoo الانتقال
  async "request.approve"(params, ctx) {
    const id = Number(params?.id || 0);
    return withOdoo(
      async () => {
        // ⚠️ ولا قيدَ مكانٍ هنا: المعتمِدون يعتمدون من أيِّ مكان بقرار
        //    الإدارة. والقيدُ باقٍ في البصمة وحدَها.
        // اسم المعتمِد للسجل، وحسابه ليُطبع توقيعه المحفوظ على الخطاب الصادر
        try {
          await odoo.execKw("sharqia.portal.request", "action_approve", [[id]],
            { context: {
              portal_actor: ctx?.user?.name || "",
              portal_actor_login: ctx?.user?.login || "",
              portal_actor_employee: Number(ctx?.user?.odooEmployeeId) || 0,
            } });
        } catch (e) {
          const after = await requestMovedFrom(id, params?.before);
          if (!after) throw e;
          console.warn("↷ الاعتماد تمّ رغم ردٍّ غير مقروء:",
            after.name || id, e.message);
          return { ok: true, state: after.state,
            stageIndex: Number(after.stage_index || 0), recovered: true };
        }
        return { ok: true };
      },
      async () => ({ ok: true }),
      { forceLiveErrors: true }
    );
  },
  /** تسجيل مبلغ المستحقات على الطلب — للموارد البشرية عند مرحلتها.
   *
   *  حدودُه ثلاثة، وكلُّها على الخادم: الدور، والمرحلة، والخدمة. المبلغ يُطبع
   *  في خطابٍ يوقّعه العامل إبراءً لذمّة المنشأة، فمن يكتبه ومتى ليسا تفصيلًا
   *  في الشاشة.
   */
  async "request.setAmount"(params, ctx) {
    const id = Number(params?.id || 0);
    const amount = Number(params?.amount);
    const role = ctx?.user?.role || "employee";
    return withOdoo(
      async () => {
        if (!id) throw new Error("معرّف الطلب مطلوب");
        if (!Number.isFinite(amount) || amount <= 0)
          throw new Error("اكتب مبلغ المستحقات — رقمًا أكبر من صفر");
        if (!["hr", "admin"].includes(role))
          throw new Error("تسجيل المبلغ للموارد البشرية");
        const [rec] = await odoo.searchRead("sharqia.portal.request",
          [["id", "=", id]], ["service", "category", "state"], { limit: 1 });
        if (!rec) throw new Error("الطلب غير موجود");
        const service = String(rec.service || "").trim();
        if (!AMOUNT_REQUIRED.has(service))
          throw new Error("هذه الخدمة لا مبلغ لها");
        const flow = flowFor(rec.category, service);
        const stage = rec.state === "submitted" ? flow[0] : rec.state;
        if (stage !== "hr")
          throw new Error("المبلغ يُسجَّل في مرحلة الموارد البشرية");
        // ⚠️ ومسار المخالصة يمرّ بالموارد البشرية مرّتين: الأولى تحسب المبلغ،
        // والثانية تُغلق بعد أن وقّع العامل. وتغييرُ المبلغ في الثانية يجعل
        // توقيعه واقعًا على رقمٍ لم يره — إبراءَ ذمّةٍ عن مبلغٍ غير الذي أقرّ
        // باستلامه. فيُقفل متى تجاوز الطلبُ مرحلةَ العامل.
        //
        // والقفلُ بمرحلةِ المسار لا بحقل التوقيع: صار التوقيع يُختم لحظةَ
        // رفع الطلب في سائر الخدمات، فكان يُقفل المبلغَ قبل أن يُكتب أصلًا.
        const empIdx = flow.indexOf("employee");
        const [st] = await odoo.searchRead("sharqia.portal.request",
          [["id", "=", id]], ["stage_index"], { limit: 1 });
        if (empIdx >= 0 && (st?.stage_index ?? 0) > empIdx)
          throw new Error("وقّع الموظف على هذا المبلغ — لا يُعدَّل بعد توقيعه. "
            + "إن لزم تصحيحه فليعترض عليه ليعود للمراجعة.");
        await odoo.write("sharqia.portal.request", [id], { amount });
        return { ok: true, amount };
      },
      async () => ({ ok: false }),
      { forceLiveErrors: true }
    );
  },

  /** نموذج طلب الإجازة PDF كما يُطبع من أودو.
   *
   *  يُرسَم في أودو لا في التطبيق: القالب هناك هو المصدر، ورسمُه ثانيةً في
   *  الواجهة يعني نسختين تفترقان — تُعدَّل ترويسةٌ في إحداهما فيخرج الموظف
   *  بورقةٍ غير التي تطبعها الموارد البشرية.
   */
  async "leave.formPdf"(params, ctx) {
    const empId = ctx?.user?.odooEmployeeId;
    const role = ctx?.user?.role || "employee";
    const id = Number(params?.id || 0);
    return withOdoo(
      async () => {
        if (!id) throw new Error("معرّف الإجازة مطلوب");
        const [lv] = await odoo.searchRead("hr.leave", [["id", "=", id]],
          ["employee_id", "state", "holiday_status_id"], { limit: 1 });
        // سجلُّ الإجازة قد يُحذف من أودو ويبقى الطلب في البوابة مشيرًا إليه.
        // و«غير موجودة» تُقرأ خطأً في التطبيق، والسبب أن السجل حُذف لا أن
        // الطلب خاطئ.
        if (!lv) throw new Error("سجلّ هذه الإجازة حُذف من النظام — لا يمكن إخراج النموذج");
        // النموذج «طلب إجازة» يُطبع لكل أنواع الإجازات (النموذج نفسه يؤشّر النوع:
        // سنوي/مرضي/طارئ/غير مدفوع/أخرى) وفي أي حالة — قبل الاعتماد ورقةُ طلبٍ
        // تُوقَّع، وبعده نسخةٌ موقَّعة تُودَع. فلا يُحبس على السنوي المعتمد وحده،
        // فيبقى الموظف بلا نموذجٍ يطبعه لبقية الأنواع أو قبل اكتمال الاعتماد.
        // إجازةُ غيرك لا تُطبع إلا لمن يملك أمرها
        const owner = lv.employee_id?.[0];
        if (owner !== empId && !["hr", "admin", "manager"].includes(role))
          throw new Error("هذه الإجازة ليست لك");
        if (owner !== empId && role === "manager") {
          const [e] = await odoo.searchRead("hr.employee",
            [["id", "=", owner]], ["parent_id"], { limit: 1 });
          if (!e || e.parent_id?.[0] !== empId)
            throw new Error("هذه الإجازة ليست في فريقك");
        }
        // غلافٌ عامّ في الأدون: أودو يمنع نداء _render_qweb_pdf عن بُعد لأنها
        // خاصّة، وقد ردّها فعلًا حين ناديتُها مباشرةً.
        const b64 = await renderCached("hr.leave", id, "sharqia_form_pdf");
        if (!b64) throw new Error("تعذّر إخراج النموذج");
        return { base64: b64, name: `طلب-إجازة-${id}.pdf` };
      },
      async () => { throw new Error("الطباعة غير متاحة في وضع الاختبار"); },
      { forceLiveErrors: true }
    );
  },

  /** محضر استلام العهدة PDF — كما يُطبع من أودو.
   *
   *  يُرسَم في أودو لا في التطبيق: كان التطبيق يبني صفحةَ HTML بنفسه
   *  ويطبعها، فصار للمحضر الواحد وجهان يفترقان مع أول تعديل في القالب.
   */
  async "custody.receiptPdf"(params, ctx) {
    const empId = ctx?.user?.odooEmployeeId;
    const role = ctx?.user?.role || "employee";
    const id = Number(params?.id || 0);
    return withOdoo(
      async () => {
        if (!id) throw new Error("معرّف العهدة مطلوب");
        const [cu] = await odoo.searchRead("hr.custody", [["id", "=", id]],
          ["employee_id", "name", "state"], { limit: 1 });
        if (!cu) throw new Error("سجلّ هذه العهدة حُذف من النظام — لا يمكن إخراج المحضر");
        // عهدةُ غيرك لا تُطبع إلا لمن يملك أمرها
        const owner = cu.employee_id?.[0];
        if (owner !== empId && !["hr", "admin", "manager"].includes(role))
          throw new Error("هذه العهدة ليست لك");
        if (owner !== empId && role === "manager") {
          const [e] = await odoo.searchRead("hr.employee",
            [["id", "=", owner]], ["parent_id"], { limit: 1 });
          if (!e || e.parent_id?.[0] !== empId)
            throw new Error("هذه العهدة ليست في فريقك");
        }
        const b64 = await renderCached("hr.custody", id, "sharqia_receipt_pdf");
        if (!b64) throw new Error("تعذّر إخراج المحضر");
        return { base64: b64, name: `محضر-عهدة-${cu.name || id}.pdf` };
      },
      async () => { throw new Error("الطباعة غير متاحة في وضع الاختبار"); },
      { forceLiveErrors: true }
    );
  },

  /** طلب بياناتٍ من صاحب الطلب، أو تصعيده — بسببٍ مكتوب يُسجَّل ويُبلَّغ به. */
  async "request.note"(params, ctx) {
    const id = Number(params?.id || 0);
    const note = String(params?.note || "").trim();
    const escalate = !!params?.escalate;
    if (!id) throw new Error("معرّف الطلب مطلوب");
    if (!note) throw new Error(escalate ? "اكتب سبب التصعيد" : "اكتب البيانات المطلوبة");
    if (note.length > 2000) throw new Error("النص طويل — الحد 2000 حرف");
    return withOdoo(
      async () => {
        await odoo.execKw("sharqia.portal.request",
          escalate ? "action_escalate" : "action_request_info", [[id]], {
            note,
            context: {
              portal_actor: ctx?.user?.name || "",
              portal_actor_login: ctx?.user?.login || "",
              portal_actor_employee: Number(ctx?.user?.odooEmployeeId) || 0,
            },
          });
        return { ok: true };
      },
      async () => ({ ok: true }),
      { forceLiveErrors: true }
    );
  },

  async "request.reject"(params, ctx) {
    const id = Number(params?.id || 0);
    return withOdoo(
      async () => {
        try {
          await odoo.execKw("sharqia.portal.request", "action_reject", [[id]],
            { context: {
              portal_actor: ctx?.user?.name || "",
              portal_actor_login: ctx?.user?.login || "",
              portal_actor_employee: Number(ctx?.user?.odooEmployeeId) || 0,
            } });
        } catch (e) {
          const after = await requestMovedFrom(id, params?.before);
          if (!after) throw e;
          console.warn("↷ الرفضُ تمّ رغم ردٍّ غير مقروء:",
            after.name || id, e.message);
          return { ok: true, state: after.state,
            stageIndex: Number(after.stage_index || 0), recovered: true };
        }
        return { ok: true };
      },
      async () => ({ ok: true }),
      { forceLiveErrors: true }
    );
  },

  // ---------------------------------------------------------------------------
  // إلغاءُ الطلب
  //
  // ⚠️ كان مسارُ الإلغاء وحدَه يذهب إلى المخزن المحلّيّ، والطلباتُ كلُّها في
  // أودو — فلا يجدها فيرمي خطأً عاديًّا يُترجمه معالجُ الأخطاء إلى 500. وكانت
  // الواجهةُ تبلع الخطأ وتُعلن الإلغاء، فيظنّ الموظفُ طلبَه ملغًى وهو ماضٍ في
  // مساره إلى الاعتماد.
  //
  // ⚠️ ولا يُلغي أحدٌ طلبَ أحد: صاحبُ الطلب، أو الموارد البشرية والإدارة.
  // ---------------------------------------------------------------------------
  async "request.cancel"(params, ctx) {
    const id = toEmpId(params?.id);
    if (!id) throw new Error("معرّف الطلب مطلوب");
    const reason = String(params?.reason || params?.note || "").trim();
    const empId = Number(ctx?.user?.odooEmployeeId) || 0;
    const role = ctx?.user?.role || "employee";
    return withOdoo(
      async () => {
        const [rec] = await odoo.searchRead("sharqia.portal.request",
          [["id", "=", id]], ["employee_id", "name", "state"], { limit: 1 });
        if (!rec) { const e = new Error("الطلب غير موجود"); e.status = 404; throw e; }
        const owner = rec.employee_id?.[0] || 0;
        if (owner !== empId && !["hr", "admin"].includes(role)) {
          const e = new Error("يُلغي الطلبَ صاحبُه أو الموارد البشرية");
          e.status = 403;
          throw e;
        }
        if (CLOSED_STATES.includes(rec.state)) {
          throw new Error(`الطلب ${rec.name} مغلقٌ أصلًا — لا يُلغى.`);
        }
        const kw = {
          context: {
            portal_actor: ctx?.user?.name || "",
            portal_actor_login: ctx?.user?.login || "",
            portal_actor_employee: empId,
            ...(ctx?.silent ? { sharqia_silent: true } : {}),
          },
        };
        // ⚠️ تُقرأ الحالةُ بعد كلِّ محاولة: `action_cancel` في أودو بلا
        //    `return`، فيردّ ٢٠٠ بجسمٍ لا `result` فيه، فيرمي العميلُ
        //    «لم يصل ردٌّ مقروء» — والإلغاءُ قد تمّ. فالحكمُ للسجلّ لا
        //    للردّ: إن صار `cancelled` فقد نجح مهما قال الردّ.
        const cancelled = async () => {
          try {
            const [r] = await odoo.searchRead("sharqia.portal.request",
              [["id", "=", id]], ["state"], { limit: 1 });
            return r?.state === "cancelled";
          } catch { return false; }
        };
        try {
          await odoo.execKw("sharqia.portal.request", "action_cancel", [[id]],
            { ...kw, note: reason });
        } catch (e) {
          if (await cancelled()) {
            console.warn("↷ الإلغاء تمّ رغم ردٍّ غير مقروء:", rec.name, e.message);
            return { ok: true, odooId: id, name: rec.name, state: "cancelled" };
          }
          // ⚠️ أدونٌ أقدم من 19.0.1.217.0 لا يأخذ سببًا: الإلغاءُ يمضي بلا
          //    سببٍ مسجَّلٍ أهونُ من طلبٍ لا يُلغى أصلًا — ونافذةُ بناء
          //    أودو.sh تمتدّ دقائقَ بعد نشر البوابة.
          if (!/unexpected keyword|note|positional argument/i.test(e.message || ""))
            throw e;
          console.warn("↷ إلغاءٌ بلا سببٍ مسجَّل (أدونٌ قديم):", e.message);
          try {
            await odoo.execKw("sharqia.portal.request", "action_cancel", [[id]], kw);
          } catch (e2) {
            if (!(await cancelled())) throw e2;
            console.warn("↷ الإلغاء تمّ رغم ردٍّ غير مقروء:", rec.name, e2.message);
          }
        }
        const [after] = await odoo.searchRead("sharqia.portal.request",
          [["id", "=", id]], ["name", "state"], { limit: 1 });
        return { ok: true, odooId: id, name: after?.name || rec.name,
          state: after?.state || "cancelled" };
      },
      async () => ({ ok: true, odooId: id, state: "cancelled" }),
      { forceLiveErrors: true }
    );
  },

  // رفع مرفق إلى ir.attachment
  async "attachment.upload"(params) {
    return withOdoo(
      async () => {
        const id = await odoo.create("ir.attachment", {
          name: params.fileName, datas: params.base64,
          res_model: params.resModel || false, res_id: params.resId || false,
        });
        return { odooAttachmentId: id };
      },
      async () => ({ odooAttachmentId: Math.floor(Math.random() * 9999) }),
      { forceLiveErrors: true }
    );
  },

  // خطابات الموظف الصادرة (sharqia.portal.letter)
  async "letter.list"(params, ctx) {
    const empId = ctx?.user?.odooEmployeeId;
    return withOdoo(
      async () => {
        if (!(await modelFieldNames("sharqia.portal.letter"))) return { records: [] };
        // الموارد البشرية والإدارة يرون خطابات الجميع ليوقّعوها؛ غيرهم خطاباته
        const wide = ["hr", "admin"].includes(ctx?.user?.role);
        if (!wide && !empId) return { records: [] };
        const fields = await availableFields("sharqia.portal.letter",
          ["name", "letter_type", "to_entity", "lang", "state", "pdf_name",
           "create_date", "request_id", "employee_id", "is_signed", "signed_by", "signed_at"]);
        const recs = await odoo.searchRead("sharqia.portal.letter",
          wide ? [] : [["employee_id", "=", empId]], fields,
          { limit: 100, order: "create_date desc" });
        return {
          records: recs.map((r) => ({
            id: r.id,
            ref: r.name || "",
            type: LETTER_TYPE_AR[r.letter_type] || r.letter_type || "خطاب",
            to: r.to_entity || "من يهمه الأمر",
            status: LETTER_STATE_AR[r.state] || r.state || "",
            issued: r.state === "done",
            at: r.create_date || "",
            // الرابط يُبنى هنا لا في الواجهة، فمصدر واحد للحقيقة
            pdfUrl: r.state === "done" ? `/api/letters/${r.id}/pdf` : "",
            fileName: r.pdf_name || "",
            employee: r.employee_id?.[1] || "",
            signed: !!r.is_signed,
            signedBy: r.signed_by || "",
            signedAt: r.signed_at || "",
          })),
        };
      },
      async () => ({ records: [] }),
      { emptyOnError: () => ({ records: [], unavailable: true }) }
    );
  },

  // قراءة التوقيع المحفوظ. بدونها لم يكن للتطبيق سبيلٌ لعرض ما حُفظ، فتفتح
  // لوحة التوقيع فارغة في كل مرة ويظنّ صاحبها أن توقيعه مُسح — وهو محفوظ.
  async "me.signature.read"(params, ctx) {
    const login = ctx?.user?.login;
    if (!login) throw new Error("جلسة بلا اسم دخول");
    return withOdoo(
      async () => {
        const pu = await odoo.searchRead("sharqia.portal.user",
          [["login", "=ilike", login]], ["signature", "name"], { limit: 1 });
        const sig = pu[0]?.signature || "";
        return { hasSignature: !!sig, image: sig ? imgDataUri(sig) : "", name: pu[0]?.name || "" };
      },
      async () => ({ hasSignature: false, image: "", name: "" }),
      { emptyOnError: () => ({ hasSignature: false, image: "", name: "" }) }
    );
  },

  // توقيع المعتمِد المحفوظ في ملفه — يُطبع تلقائيًّا على ما يعتمده من خطابات
  async "me.signature"(params, ctx) {
    const login = ctx?.user?.login;
    if (!login) throw new Error("جلسة بلا اسم دخول");
    // كان الحفظ محصورًا في من يعتمد الطلبات، لأن التوقيع لم يكن يُستعمل إلا
    // على الخطابات الصادرة. ثم صارت المخالصة تُوقَّع من العامل نفسه — وهو
    // موظف لا معتمِد — فحصرُه يمنع صاحب الحقّ من توقيع مخالصته.
    // وتوقيعُ كلٍّ في ملفه هو، فلا يُوقّع أحدٌ عن أحد.
    const m = String(params?.image || "").match(/^data:image\/(png|jpe?g|webp);base64,(.+)$/i);
    if (!m) throw new Error("التوقيع يجب أن يكون صورة (PNG أو JPG)");
    const b64 = m[2];
    if (b64.length < 200) throw new Error("التوقيع فارغ — ارسمه أو ارفع صورته");
    if (b64.length > 2 * 1024 * 1024 * 1.37) throw new Error("حجم التوقيع كبير — الحد 2 ميجابايت");
    assertSignatureShape(b64);
    return withOdoo(
      async () => {
        const pu = await odoo.searchRead("sharqia.portal.user",
          [["login", "=ilike", login]], ["id", "has_signature"], { limit: 1 });
        if (!pu.length) throw new Error("لا يوجد مستخدم مطابق في أودو");
        // التوقيع يُحفظ مرّةً واحدة؛ تبديله بطلبٍ تعتمده تقنية المعلومات
        if (pu[0].has_signature) {
          throw new Error("توقيعك محفوظ ولا يُبدَّل مباشرةً. "
            + "ارفع طلب «تعديل التوقيع» إلى تقنية المعلومات، وبعد اعتماده ترسم توقيعك الجديد.");
        }
        await odoo.write("sharqia.portal.user", pu[0].id, { signature: b64 });
        completionCache.delete(login);
        return { ok: true };
      },
      async () => { throw new Error("حفظ التوقيع غير متاح في وضع الاختبار"); },
      { forceLiveErrors: true }
    );
  },

  // توقيع الخطاب من التطبيق — الموارد البشرية والإدارة فقط
  async "letter.sign"(params, ctx) {
    const id = toEmpId(params?.id);
    const role = ctx?.user?.role || "employee";
    if (!id) throw new Error("معرّف الخطاب مطلوب");
    if (!["hr", "admin"].includes(role))
      throw new Error("التوقيع على الخطابات من صلاحية الموارد البشرية");
    const raw = String(params?.image || "");
    const m = raw.match(/^data:image\/(png|jpe?g|webp);base64,(.+)$/i);
    if (!m) throw new Error("التوقيع يجب أن يكون صورة (PNG أو JPG)");
    const b64 = m[2];
    if (b64.length < 200) throw new Error("التوقيع فارغ — ارسمه أو ارفع صورته");
    if (b64.length > 2 * 1024 * 1024 * 1.37) throw new Error("حجم التوقيع كبير — الحد 2 ميجابايت");
    assertSignatureShape(b64);
    return withOdoo(
      async () => {
        const done = await odoo.execKw("sharqia.portal.letter", "apply_signature", [],
          { letter_id: id, image_b64: b64, signer_name: ctx?.user?.name || "" });
        if (!done) throw new Error("لم يُعثر على الخطاب في أودو");
        return { ok: true, id: done };
      },
      async () => { throw new Error("التوقيع غير متاح في وضع الاختبار"); },
      { forceLiveErrors: true }
    );
  },

  // ملف الخطاب — بفحص ملكية على الخادم لا على الواجهة
  async "letter.pdf"(params, ctx) {
    const id = toEmpId(params?.id);
    if (!id) throw new Error("معرّف الخطاب مطلوب");
    const empId = ctx?.user?.odooEmployeeId;
    const role = ctx?.user?.role || "employee";
    return withOdoo(
      async () => {
        const l = await storedPdf("sharqia.portal.letter", id, "pdf_file",
          ["employee_id", "state", "pdf_name", "letter_type"]);
        if (!l) throw new Error("الخطاب غير موجود");
        // خطاب الراتب يحمل بيانات أجر — لا يُفتح إلا لصاحبه أو للموارد البشرية
        if (!["hr", "finance", "admin"].includes(role) && l.employee_id?.[0] !== empId)
          throw new Error("لا تملك صلاحية فتح هذا الخطاب");
        if (l.state !== "done") throw new Error("الخطاب لم يُصدَر بعد");
        if (!l.pdf_file) throw new Error("لم يُولَّد ملف لهذا الخطاب — راجع الموارد البشرية");
        return {
          base64: l.pdf_file,
          name: l.pdf_name || `${LETTER_TYPE_AR[l.letter_type] || "خطاب"}.pdf`,
        };
      },
      async () => { throw new Error("الخطابات غير متاحة في وضع الاختبار"); },
      { forceLiveErrors: true }
    );
  },

  // تنزيل مرفق — بفحص ملكية على الخادم.
  //   الموظف يفتح مرفقات طلبه هو؛ المدير مرفقات مرؤوسيه؛ الأدوار الإدارية الكل.
  //   بدون هذا الفحص يقرأ أي موظف أي مرفق في أودو برقمه فقط.
  async "attachment.read"(params, ctx) {
    const id = toEmpId(params?.id);
    if (!id) throw new Error("معرّف المرفق مطلوب");
    const empId = ctx?.user?.odooEmployeeId;
    const role = ctx?.user?.role || "employee";
    return withOdoo(
      async () => {
        const recs = await odoo.searchRead("ir.attachment", [["id", "=", id]],
          ["name", "mimetype", "res_model", "res_id", "datas"], { limit: 1 });
        const a = recs[0];
        if (!a) throw new Error("المرفق غير موجود");

        // صور التعاميم مُذاعة على الموظفين أصلًا — تُفتح بلا فحص ملكية.
        // المرفق المرتبط بتعميم قد يصل بلا res_model (يُربط عبر m2m)، فنتحقّق
        // من ارتباطه بتعميم فعلًا لا من كونه مجهول النسب.
        if (a.res_model !== "sharqia.portal.request") {
          const inAnn = await odoo.searchRead("sharqia.portal.announcement",
            [["image_ids", "in", [id]]], ["id"], { limit: 1 }).catch(() => []);
          if (inAnn.length) {
            return { name: a.name, mimetype: a.mimetype || "image/jpeg", base64: a.datas };
          }
          throw new Error("هذا المرفق غير متاح عبر التطبيق");
        }

        // ⚠️ إذنُ المرفق هو إذنُ طلبه نفسِه، لا إذنٌ ثانٍ أوسعُ منه: كان
        // الدورُ وحده يفتحه — «مالية» أو «تقنية» تفتح مرفقَ أيِّ طلبٍ في
        // المنشأة — والمديرُ يفتح مرفقَ أيِّ مرؤوسٍ ولو لم يكن في مسار طلبه.
        // وتسعةٌ من الطلبات التي قُرئت بتبديل الرقم كانت بمرفقات.
        if (!["hr", "hrm", "admin"].includes(role)
          && !(await readRequestIfAllowed(ctx?.user, a.res_id)))
          throw new Error("لا تملك صلاحية فتح هذا المرفق");
        return { name: a.name, mimetype: a.mimetype || "application/octet-stream", base64: a.datas };
      },
      async () => { throw new Error("المرفقات غير متاحة في وضع الاختبار"); },
      { forceLiveErrors: true }
    );
  },

  // ---- التعاميم (sharqia.portal.announcement) — تُقرأ من Odoo ----
  async "announcement.list"(params, ctx) {
    const empId = ctx?.user?.odooEmployeeId;
    return withOdoo(
      async () => {
        // availableFields: الصورة والمقتطف أُضيفا لاحقًا — طلبهما من أدون قديم
        // كان سيُفشل قراءة التعاميم كلها فتختفي من الشاشة الرئيسية
        const fields = await availableFields("sharqia.portal.announcement",
          ["title", "body_html", "summary", "image", "image_ids", "priority", "pinned",
           "publish_date", "require_ack", "audience", "department_id"]);
        // التعميم لا يبلغ الموظفين بمجرّد حفظه: كانت القراءة بلا شرط،
        // فالمسوّدة تظهر لهم قبل أن يُضغط «إرسال التعميم». والشرط على
        // sent_on لأنه يُكتب لحظةَ الإرسال وحده.
        //
        // والاحتياط لأدونٍ أقدم لا يحمل الحقل: يُقرأ بلا شرط كما كان،
        // فلا تختفي التعاميم كلها لغياب حقل.
        const annFields = await availableFields("sharqia.portal.announcement", ["sent_on"]);
        const annDomain = annFields.includes("sent_on") ? [["sent_on", "!=", false]] : [];
        const recs = await odoo.searchRead("sharqia.portal.announcement", annDomain, fields,
          { limit: 50, order: "pinned desc, publish_date desc" });

        // حالة القراءة لهذا الموظف. بدونها كانت الواجهة تُولّد إشعارًا لكل
        // تعميم بـ read=false في كل تحميل، فيعود المقروء غير مقروء أبدًا.
        const readAt = new Map();
        if (empId && recs.length) {
          try {
            const acks = await odoo.searchRead("sharqia.portal.announcement.ack",
              [["employee_id", "=", empId], ["announcement_id", "in", recs.map((r) => r.id)]],
              ["announcement_id", "read_at", "is_read"], { limit: 200 });
            for (const a of acks)
              if (a.is_read || a.read_at) readAt.set(a.announcement_id?.[0], a.read_at || true);
          } catch (e) {
            console.warn("⚠️ تعذّرت قراءة إقرارات التعاميم:", e.message);
          }
        }

        return {
          records: recs.map((r) => {
            const text = htmlToText(r.body_html);
            return {
              id: r.id,
              title: r.title,
              body: text,
              bodyHtml: r.body_html || "",
              summary: r.summary || text.slice(0, 140),
              // ⚠️ رابطٌ لا محتوى — انظر /api/announcements/:id/image. و`image` من
              //   أودو حقلٌ ثنائيّ، فيُطلب بـ`fields` ثمّ يُقاس حضورُه فقط.
              image: r.image ? `/api/announcements/${r.id}/image` : "",
              // الصور الإضافية كروابط لا كمحتوى: ألبوم من عشر صور داخل رد
              // قائمة التعاميم يعني عشرات الميغابايت عند كل فتح للرئيسية
              images: (Array.isArray(r.image_ids) ? r.image_ids : [])
                .map((id) => `/api/attachments/${id}`),
              priority: r.priority === "important" ? "مهم" : "عادي",
              pinned: !!r.pinned,
              requireAck: !!r.require_ack,
              audience: r.audience === "dept"
                ? (r.department_id?.[1] || "قسم محدّد") : "جميع الموظفين",
              at: r.publish_date || null,
              read: readAt.has(r.id),
              readAt: typeof readAt.get(r.id) === "string" ? readAt.get(r.id) : null,
            };
          }),
        };
      },
      async () => ({ records: [] }),
      { emptyOnError: () => ({ records: [], unavailable: true }) }
    );
  },

  // ═══════════════════════════════════════════════════════════════════
  // التدريب: دورات وأسئلة
  // ═══════════════════════════════════════════════════════════════════

  /** دورات هذا الموظف مع حالة تسجيله في كلٍّ منها. */
  async "course.list"(params, ctx) {
    const empId = ctx?.user?.odooEmployeeId;
    return withOdoo(
      async () => {
        if (!empId) return { records: [] };
        const [emp] = await odoo.searchRead("hr.employee",
          [["id", "=", empId]], ["department_id"], { limit: 1 });
        const deptId = emp?.department_id?.[0] || 0;
        // التوجيه يُصفّى في أودو لا في التطبيق: دورةٌ لقسمٍ آخر لا تُرسَل
        // أصلًا، فلا تُقرأ من أدوات المتصفّح.
        const domain = ["|", "|",
          ["audience", "=", "all"],
          "&", ["audience", "=", "department"], ["department_ids", "in", [deptId]],
          "&", ["audience", "=", "employee"], ["employee_ids", "in", [empId]]];
        const fields = await availableFields("sharqia.portal.course",
          ["name", "summary", "category", "duration_min", "mandatory", "pass_score",
            "deadline", "lesson_count", "question_count", "total_points", "sequence",
            "max_attempts"]);
        const recs = await odoo.searchRead("sharqia.portal.course", domain, fields,
          { limit: 100, order: "mandatory desc, sequence, id" });
        if (!recs.length) return { records: [] };

        const enrolls = await odoo.searchRead("sharqia.portal.course.enrollment",
          [["employee_id", "=", empId], ["course_id", "in", recs.map((r) => r.id)]],
          ["course_id", "state", "score", "attempts", "lessons_done", "finished_at"],
          { limit: 200 });
        const byCourse = new Map(enrolls.map((e) => [e.course_id?.[0], e]));
        return {
          records: recs.map((r) => {
            const e = byCourse.get(r.id);
            return {
              id: r.id, name: r.name, summary: r.summary || "",
              category: COURSE_CAT_AR[r.category] || r.category || "",
              minutes: r.duration_min || 0, mandatory: !!r.mandatory,
              passScore: r.pass_score || 0, deadline: r.deadline || null,
              maxAttempts: Number(r.max_attempts || 0),
              lessons: r.lesson_count || 0, questions: r.question_count || 0,
              points: r.total_points || 0,
              state: e?.state || "assigned",
              score: e?.score || 0, attempts: e?.attempts || 0,
              lessonsDone: e?.lessons_done || 0,
              finishedAt: e?.finished_at || null,
            };
          }),
        };
      },
      async () => ({ records: [] }),
      { emptyOnError: () => ({ records: [], unavailable: true }) }
    );
  },

  /** دورة واحدة بدروسها وأسئلتها — بلا الإجابات الصحيحة. */
  async "course.read"(params, ctx) {
    const empId = ctx?.user?.odooEmployeeId;
    const id = Number(params?.id || 0);
    return withOdoo(
      async () => {
        if (!id) return null;
        const cf = await availableFields("sharqia.portal.course",
          ["name", "summary", "description", "category", "duration_min", "mandatory",
            "pass_score", "deadline", "max_attempts"]);
        const [c] = await odoo.searchRead("sharqia.portal.course",
          [["id", "=", id]], cf, { limit: 1 });
        if (!c) return null;

        const lessons = await odoo.searchRead("sharqia.portal.course.lesson",
          [["course_id", "=", id]],
          ["name", "content", "video_url", "duration_min", "sequence"],
          { order: "sequence, id", limit: 100 });
        // ⚠️ is_correct لا يُقرأ هنا إطلاقًا. لو أُرسل مع الخيارات لظهر في
        // استجابة الشبكة، وحُلَّ الاختبار من لوحة أدوات المطوّر قبل تسليمه.
        const questions = await odoo.searchRead("sharqia.portal.course.question",
          [["course_id", "=", id]], ["name", "qtype", "points", "sequence"],
          { order: "sequence, id", limit: 200 });
        let options = [];
        if (questions.length) {
          options = await odoo.searchRead("sharqia.portal.course.option",
            [["question_id", "in", questions.map((q) => q.id)]],
            ["question_id", "name", "sequence"], { order: "sequence, id", limit: 800 });
        }
        const optsByQ = new Map();
        for (const o of options) {
          const qid = o.question_id?.[0];
          if (!optsByQ.has(qid)) optsByQ.set(qid, []);
          optsByQ.get(qid).push({ id: o.id, text: o.name });
        }

        let enrollment = null;
        if (empId) {
          const [e] = await odoo.searchRead("sharqia.portal.course.enrollment",
            [["course_id", "=", id], ["employee_id", "=", empId]],
            ["state", "score", "points", "attempts", "lessons_done", "finished_at"],
            { limit: 1 });
          if (e) enrollment = {
            state: e.state, score: e.score, points: e.points,
            attempts: e.attempts, lessonsDone: e.lessons_done,
            finishedAt: e.finished_at || null,
          };
        }
        return {
          id: c.id, name: c.name, summary: c.summary || "",
          description: htmlToText(c.description || ""),
          category: COURSE_CAT_AR[c.category] || c.category || "",
          minutes: c.duration_min || 0, mandatory: !!c.mandatory,
          passScore: c.pass_score || 0, deadline: c.deadline || null,
          maxAttempts: Number(c.max_attempts || 0),
          lessons: lessons.map((l) => ({
            id: l.id, name: l.name, minutes: l.duration_min || 0,
            content: htmlToText(l.content || ""), video: l.video_url || "",
          })),
          questions: questions.map((q) => ({
            id: q.id, text: q.name, type: q.qtype, points: q.points || 1,
            options: optsByQ.get(q.id) || [],
          })),
          enrollment,
        };
      },
      async () => null
    );
  },

  /** يفتح تسجيل الموظف أو يحدّث عدد دروسه المنجزة. */
  async "course.progress"(params, ctx) {
    const empId = ctx?.user?.odooEmployeeId;
    const id = Number(params?.id || 0);
    return withOdoo(
      async () => {
        if (!empId || !id) throw new Error("بيانات ناقصة");
        const [e] = await odoo.searchRead("sharqia.portal.course.enrollment",
          [["course_id", "=", id], ["employee_id", "=", empId]],
          ["state", "lessons_done"], { limit: 1 });
        const done = Math.max(0, Number(params?.lessonsDone || 0));
        if (!e) {
          const newId = await odoo.create("sharqia.portal.course.enrollment", {
            course_id: id, employee_id: empId, state: "in_progress",
            lessons_done: done,
          });
          return { ok: true, enrollmentId: newId, state: "in_progress" };
        }
        const vals = { lessons_done: Math.max(done, e.lessons_done || 0) };
        // النجاح لا يُنقَض بإعادة فتح درس
        if (e.state === "assigned") vals.state = "in_progress";
        await odoo.write("sharqia.portal.course.enrollment", [e.id], vals);
        return { ok: true, enrollmentId: e.id, state: vals.state || e.state };
      },
      async () => ({ ok: false })
    );
  },

  /** تسليم الاختبار — التصحيح كله في أودو. */
  async "course.submit"(params, ctx) {
    const empId = ctx?.user?.odooEmployeeId;
    const id = Number(params?.id || 0);
    const answers = params?.answers && typeof params.answers === "object"
      ? params.answers : {};
    return withOdoo(
      async () => {
        if (!empId || !id) throw new Error("بيانات ناقصة");
        const [e] = await odoo.searchRead("sharqia.portal.course.enrollment",
          [["course_id", "=", id], ["employee_id", "=", empId]], ["id"], { limit: 1 });
        let enrollId = e?.id;
        if (!enrollId) {
          enrollId = await odoo.create("sharqia.portal.course.enrollment", {
            course_id: id, employee_id: empId, state: "in_progress",
          });
        }
        const res = await odoo.execKw("sharqia.portal.course.enrollment",
          "submit_answers", [[enrollId], answers]);
        return res || { ok: false };
      },
      async () => ({ ok: false })
    );
  },

  // ═══════════════════════════════════════════════════════════════════
  // تقييم الأداء
  // ═══════════════════════════════════════════════════════════════════

  /** تقييمات الموظف نفسه — المُعتمَدة منها فقط.
   *
   *  المسوّدة لا تُعرض له: هي ورقةُ عملٍ عند مديره لم تُقَل بعد، وإظهارها
   *  يجعل كل تعديل عابرٍ رسالةً للموظف.
   */
  async "appraisal.mine"(params, ctx) {
    const empId = ctx?.user?.odooEmployeeId;
    return withOdoo(
      async () => {
        if (!empId) return { records: [] };
        const recs = await odoo.searchRead("sharqia.portal.appraisal",
          [["employee_id", "=", empId], ["state", "in", ["submitted", "acknowledged"]]],
          ["name", "period", "date_from", "date_to", "percent", "rating", "state",
            "score", "max_score", "rated_count", "manager_id", "employee_id",
            "strengths", "improvements", "manager_note", "submitted_at"],
          { limit: 60, order: "date_to desc, id desc" });
        return { records: recs.map(mapAppraisal) };
      },
      async () => ({ records: [] }),
      { emptyOnError: () => ({ records: [], unavailable: true }) }
    );
  },

  /** بطاقات المدير: ما ينتظر تقييمه وما اعتمده. */
  async "appraisal.team"(params, ctx) {
    const empId = ctx?.user?.odooEmployeeId;
    const role = ctx?.user?.role || "employee";
    return withOdoo(
      async () => {
        let domain;
        if (["hr", "admin"].includes(role)) domain = [];
        else if (empId) {
          domain = ["|", ["manager_id", "=", empId],
            ["employee_id.parent_id", "=", empId]];
        } else return { records: [] };
        if (params?.state) {
          domain = domain.length
            ? ["&", ...domain, ["state", "=", params.state]]
            : [["state", "=", params.state]];
        }
        const recs = await odoo.searchRead("sharqia.portal.appraisal", domain,
          ["name", "employee_id", "manager_id", "period", "date_from", "date_to",
            "percent", "rating", "state", "score", "max_score", "rated_count"],
          { limit: 150, order: "state, date_to desc, id desc" });
        return { records: recs.map(mapAppraisal) };
      },
      async () => ({ records: [] }),
      { emptyOnError: () => ({ records: [], unavailable: true }) }
    );
  },

  /** بطاقة واحدة بمعاييرها مجمّعةً في محاورها. */
  async "appraisal.read"(params, ctx) {
    const id = Number(params?.id || 0);
    return withOdoo(
      async () => {
        if (!id) return null;
        const [a] = await odoo.searchRead("sharqia.portal.appraisal",
          [["id", "=", id]],
          ["name", "employee_id", "manager_id", "period", "date_from", "date_to",
            "percent", "rating", "state", "score", "max_score", "rated_count",
            "strengths", "improvements", "manager_note", "employee_note",
            "submitted_at", "acknowledged_at"], { limit: 1 });
        if (!a) return null;
        const lines = await odoo.searchRead("sharqia.portal.appraisal.line",
          [["appraisal_id", "=", id]],
          ["criterion_id", "section_id", "score", "note", "sequence", "section_sequence"],
          { limit: 300, order: "section_sequence, sequence, id" });
        const sections = [];
        const bySection = new Map();
        for (const l of lines) {
          const sid = l.section_id?.[0] || 0;
          if (!bySection.has(sid)) {
            const sec = { id: sid, name: l.section_id?.[1] || "أخرى", items: [] };
            bySection.set(sid, sec); sections.push(sec);
          }
          bySection.get(sid).items.push({
            id: l.id, name: l.criterion_id?.[1] || "",
            score: l.score ? Number(l.score) : 0, note: l.note || "",
          });
        }
        return { ...mapAppraisal(a), sections };
      },
      async () => null
    );
  },

  /** حفظ درجات المدير من غير اعتماد. */
  async "appraisal.save"(params, ctx) {
    const id = Number(params?.id || 0);
    const scores = params?.scores && typeof params.scores === "object"
      ? params.scores : {};
    return withOdoo(
      async () => {
        if (!id) throw new Error("بيانات ناقصة");
        for (const [lineId, raw] of Object.entries(scores)) {
          const n = Math.round(Number(raw) || 0);
          if (!(n >= 1 && n <= 5)) continue;
          await odoo.write("sharqia.portal.appraisal.line",
            [Number(lineId)], { score: String(n) });
        }
        const head = {};
        if (typeof params?.strengths === "string") head.strengths = params.strengths;
        if (typeof params?.improvements === "string") head.improvements = params.improvements;
        if (typeof params?.note === "string") head.manager_note = params.note;
        if (Object.keys(head).length) {
          await odoo.write("sharqia.portal.appraisal", [id], head);
        }
        return { ok: true };
      },
      async () => ({ ok: false })
    );
  },

  /** اعتماد المدير للبطاقة — يُخطَر الموظف بعده. */
  async "appraisal.submit"(params, ctx) {
    const id = Number(params?.id || 0);
    return withOdoo(
      async () => {
        if (!id) throw new Error("بيانات ناقصة");
        if (params?.scores) await runAction("appraisal.save", params, ctx);
        await odoo.execKw("sharqia.portal.appraisal", "action_submit", [[id]]);
        return { ok: true };
      },
      async () => ({ ok: false })
    );
  },

  /** إقرار الموظف باطّلاعه — ومعه ردّه إن كتبه. */
  async "appraisal.acknowledge"(params, ctx) {
    const empId = ctx?.user?.odooEmployeeId;
    const id = Number(params?.id || 0);
    return withOdoo(
      async () => {
        if (!id || !empId) throw new Error("بيانات ناقصة");
        // الإقرار لصاحب البطاقة وحده — يُتحقَّق في الخادم لا في الواجهة
        const [a] = await odoo.searchRead("sharqia.portal.appraisal",
          [["id", "=", id]], ["employee_id", "state"], { limit: 1 });
        if (!a || a.employee_id?.[0] !== empId) {
          throw new Error("هذا التقييم ليس تقييمك");
        }
        if (typeof params?.reply === "string" && params.reply.trim()) {
          await odoo.write("sharqia.portal.appraisal", [id],
            { employee_note: params.reply.trim() });
        }
        if (a.state === "submitted") {
          await odoo.execKw("sharqia.portal.appraisal", "action_acknowledge", [[id]]);
        }
        return { ok: true };
      },
      async () => ({ ok: false })
    );
  },

  // ═══════════════════════════════════════════════════════════════════
  // المخالفات والجزاءات
  // ═══════════════════════════════════════════════════════════════════

  /** لائحة المخالفات — يقرؤها المدير ليختار منها عند الرفع. */
  async "discipline.violations"(params, ctx) {
    return withOdoo(
      async () => {
        const recs = await odoo.searchRead("sharqia.discipline.violation", [],
          ["code", "name", "category", "sequence"],
          { order: "category, sequence, id", limit: 300 });
        return {
          records: recs.map((r) => ({
            id: r.id, code: r.code, name: r.name,
            category: DISC_CATEGORY_AR[r.category] || r.category || "",
            categoryKey: r.category || "",
          })),
        };
      },
      async () => ({ records: [] }),
      { emptyOnError: () => ({ records: [], unavailable: true }) }
    );
  },

  /** جزاءات الموظف نفسه — ما وصله بالاستدعاء فقط.
   *
   *  ما زال عند المشرف أو في مراجعة الموارد البشرية لا يراه، وما حفظته
   *  المراجعة بلا اتّهام لا يعلم به أصلًا.
   *
   *  المسودة اتّهامٌ لم يُحقَّق فيه بعد، وإظهارها للعامل قبل التحقيق يجعل كل
   *  اتّهامٍ عقوبةً بذاته. يراها حين يُفتح التحقيق ويُطلب منه قولُه.
   */
  async "discipline.mine"(params, ctx) {
    const empId = ctx?.user?.odooEmployeeId;
    return withOdoo(
      async () => {
        if (!empId) return { records: [] };
        const recs = await odoo.searchRead("sharqia.discipline.penalty",
          [["employee_id", "=", empId], ["employee_notified", "=", true],
           ["state", "not in", ["draft", "hr_review"]]],
          DISC_FIELDS, { limit: 100, order: "occurred_on desc, id desc" });
        return { records: recs.map(mapPenalty) };
      },
      async () => ({ records: [] }),
      { emptyOnError: () => ({ records: [], unavailable: true }) }
    );
  },

  /** جزاءات الفريق — للمدير المباشر، وكلُّها للموارد البشرية. */
  async "discipline.team"(params, ctx) {
    const empId = ctx?.user?.odooEmployeeId;
    const role = ctx?.user?.role || "employee";
    return withOdoo(
      async () => {
        let domain;
        if (["hr", "admin"].includes(role)) domain = [];
        else if (empId) domain = ["|", ["employee_id.parent_id", "=", empId],
                                  ["investigated_by_id", "=", empId]];
        else return { records: [] };
        const recs = await odoo.searchRead("sharqia.discipline.penalty", domain,
          // ⚠️ بالأحدث لا بالحالة: الترتيب بالحالة يرفع «المنفَّذ» و«الملغى»
          // إلى أعلى القائمة أبجديًّا، فيقرأ المسؤول قديمًا مقضيًّا قبل
          // مخالفةِ اليوم التي تنتظره.
          DISC_FIELDS, { limit: 200, order: "occurred_on desc, id desc" });
        // المحقِّق المكلَّف يكتب المحضر — والشاشة تعرف ذلك من هنا
        return {
          records: recs.map(mapPenalty).map((p) => ({
            ...p, iAmInvestigator: !!empId && p.investigatorId === Number(empId),
          })),
        };
      },
      async () => ({ records: [] }),
      { emptyOnError: () => ({ records: [], unavailable: true }) }
    );
  },

  /** من يجوز لصاحب الجلسة أن يرفع عليه مخالفة.
   *
   *  القائمة نفسها هي حدّ الصلاحية: المدير لا يرى إلا مرؤوسيه، فلا يستطيع
   *  اختيار من ليس تحته أصلًا. وتُستثنى نفسه — لا يوقّع أحدٌ جزاءً على نفسه.
   *  ولا نستعمل team.list هنا: هي تجلب الحضور والإجازات والطلبات لكل موظف،
   *  وهذه الشاشة لا تحتاج إلا اسمًا ووظيفة.
   */
  async "discipline.employees"(params, ctx) {
    const empId = ctx?.user?.odooEmployeeId;
    const role = ctx?.user?.role || "employee";
    return withOdoo(
      async () => {
        let domain;
        if (["hr", "admin"].includes(role)) domain = [];
        else if (empId) domain = [["parent_id", "=", empId]];
        else return { records: [] };
        if (empId) domain = domain.length
          ? ["&", ...domain, ["id", "!=", empId]]
          : [["id", "!=", empId]];
        const recs = await odoo.searchRead("hr.employee", domain,
          ["name", "job_title", "department_id"], { limit: 400, order: "name" });
        return {
          records: recs.map((r) => ({
            id: r.id, name: r.name || "",
            job: r.job_title || "",
            department: r.department_id?.[1] || "",
          })),
        };
      },
      async () => ({ records: [] }),
      { emptyOnError: () => ({ records: [], unavailable: true }) }
    );
  },

  /** رفع مخالفة على موظف. */
  async "discipline.create"(params, ctx) {
    const empId = ctx?.user?.odooEmployeeId;
    return withOdoo(
      async () => {
        const target = Number(params?.employeeId || 0);
        const violation = Number(params?.violationId || 0);
        if (!target || !violation) throw new Error("الموظف والمخالفة مطلوبان");
        if (!String(params?.description || "").trim())
          throw new Error("وصف الواقعة مطلوب");
        // النطاق يُفرض على الخادم لا على الشاشة: تصفية القائمة تمنع الاختيار
        // الخطأ، ولا تمنع طلبًا مصنوعًا بيده. والمدير سلطته على مرؤوسيه وحدهم.
        const role = ctx?.user?.role || "employee";
        if (!["hr", "admin"].includes(role)) {
          if (target === empId) throw new Error("لا تُرفع مخالفة على نفسك");
          const [t] = await odoo.searchRead("hr.employee",
            [["id", "=", target]], ["parent_id"], { limit: 1 });
          if (!t || t.parent_id?.[0] !== empId)
            throw new Error("لا تملك صلاحية رفع مخالفة على هذا الموظف");
        }
        const id = await odoo.create("sharqia.discipline.penalty", {
          employee_id: target,
          violation_id: violation,
          reported_by_id: empId || false,
          occurred_on: params?.occurredOn || undefined,
          discovered_at: isoToOdooDt(params?.discoveredAt) || undefined,
          discovered_on: params?.discoveredAt ? undefined : (params?.discoveredOn || undefined),
          description: String(params.description).trim(),
        });
        // المسار: المشرف ← الموارد البشرية ← الموظف. الرفع يذهب إلى مراجعة
        // الموارد البشرية ولا يصل الموظفَ شيء؛ يصله الاستدعاء بعد المراجعة.
        // ومهلة الاكتشاف يفحصها أودو عند الإنشاء نفسه، فالمتأخّرة لا تُسجَّل.
        // وإن ردّ الرفعَ لسببٍ آخر نحذف المسودة ونُعيد سببها، فلا تتراكم
        // اتّهاماتٌ معلّقة لا يعلم بها أحد.
        try {
          await odoo.callButton("sharqia.discipline.penalty",
            "action_submit_review", [id], actorCtx(ctx));
        } catch (e) {
          await odoo.unlink("sharqia.discipline.penalty", [id]).catch(() => {});
          throw e;
        }
        return { ok: true, id };
      },
      async () => ({ ok: false }),
      { forceLiveErrors: true }
    );
  },

  /** أقوال العامل — يكتبها هو، ولا يكتبها عنه أحد. */
  async "discipline.statement"(params, ctx) {
    const empId = ctx?.user?.odooEmployeeId;
    const id = Number(params?.id || 0);
    return withOdoo(
      async () => {
        if (!id || !empId) throw new Error("بيانات ناقصة");
        const [rec] = await odoo.searchRead("sharqia.discipline.penalty",
          [["id", "=", id]], ["employee_id", "state", "employee_signed_on", "employee_statement"], { limit: 1 });
        if (!rec || rec.employee_id?.[0] !== empId)
          throw new Error("هذه المخالفة ليست عليك");
        const text = String(params?.text || "").trim();
        if (!text) throw new Error("اكتب أقوالك قبل الإرسال");
        if (!params?.grievance) {
          if (rec.state === "summoned")
            throw new Error("أكّد استلام الاستدعاء أولًا، ثم تُكتب أقوالك");
          if (rec.state !== "investigation")
            throw new Error("الأقوال تُكتب أثناء التحقيق فقط");
          if (rec.employee_signed_on)
            throw new Error("وقّعت على أقوالك، فلا تُعدَّل بعد التوقيع");
        } else if (!["decided", "applied"].includes(rec.state)) {
          throw new Error("التظلّم يكون على قرارٍ صادر");
        }
        const existing = String(rec.employee_statement || "").trim();
        const field = params?.grievance ? "grievance" : "employee_statement";
        // وقت الإدلاء وتاريخ التعديل يختمهما أودو نفسه عند الكتابة
        const vals = { [field]: text };
        if (params?.grievance) vals.grievance_on = nowOdooDate();
        await odoo.write("sharqia.discipline.penalty", [id], vals);
        // ⚠️ التظلّم كان يُحفظ في حقله ولا يعلم به أحد: يُنفَّذ الجزاء
        // واعتراضُ صاحبه مكتوبٌ لم يقرأه أحد. الآن يُبلَّغ من يبتّ فيه.
        if (params?.grievance) {
          await odoo.callButton("sharqia.discipline.penalty",
            "action_grievance_filed", [id]);
        } else {
          // ⚠️ والمكلَّف بالتحقيق يُبلَّغ بأقوال الموظف ساعةَ كتابتها لا بعد
          // توقيعها: كان يجلس ينتظر خبرًا لا يأتيه والأقوال أمامه منذ ساعات.
          await odoo.execKw("sharqia.discipline.penalty",
            "action_statement_written", [[id]],
            { ...actorCtx(ctx), updated: !!existing }).catch(() => {});
        }
        return { ok: true };
      },
      async () => ({ ok: false }),
      { forceLiveErrors: true }
    );
  },

  /** حالة الطلب ومرحلته من أودو مباشرةً — لا من صندوق وارد أحد.
   *
   *  الحارس كان يستنتج المرحلة من قائمة وارد المستخدم، فمن ليس الطلب في
   *  وارده تصير مرحلته «مجهولة»، ثم يمرّ بامتياز دوره. والمرحلة صفةٌ للطلب
   *  لا لمن ينظر إليه.
   */
  async "request.stage"(params, ctx) {
    const id = Number(params?.id || 0);
    return withOdoo(
      async () => {
        if (!id) throw new Error("معرّف الطلب مطلوب");
        const [rec] = await odoo.searchRead("sharqia.portal.request",
          [["id", "=", id]],
          ["name", "state", "stage_index", "service", "category", "employee_id",
            "companion_ids"],
          { limit: 1 });
        if (!rec) throw new Error("الطلب غير موجود");
        const flow = flowFor(rec.category, rec.service, ((rec.companion_ids||[]).length>0));
        const idx = Math.min(Math.max(Number(rec.stage_index || 0), 0), flow.length - 1);
        return {
          id: rec.id, name: rec.name, state: rec.state,
          stageIndex: Number(rec.stage_index || 0),
          stage: rec.state === "submitted" ? flow[0] : rec.state,
          flowStage: flow[idx],
          service: rec.service || "", category: rec.category || "",
          empId: rec.employee_id?.[0] ? "E" + rec.employee_id[0] : "",
        };
      },
      async () => { throw new Error("غير متاح في وضع الاختبار"); },
      { forceLiveErrors: true }
    );
  },

  /** مستند الطلب (المخالصة أو الخطاب) الصادر عنه — يفتحه صاحبه قبل التوقيع. */
  async "request.letterPdf"(params, ctx) {
    const empId = ctx?.user?.odooEmployeeId;
    const role = ctx?.user?.role || "employee";
    const id = Number(params?.id || 0);
    return withOdoo(
      async () => {
        if (!id) throw new Error("معرّف الطلب مطلوب");
        // ⚠️ بالإذن لا بالدور: كان كلُّ من يحمل «مدير» أو «مالية» يفتح مستندَ
        // أيِّ طلبٍ في المنشأة برقمه — ومستندُ الطلب خطابٌ رسميّ قد يحمل راتبًا.
        const req = await readRequestIfAllowed(ctx?.user, id, ["hr_signed_on"]);
        if (!req) throw new Error("الطلب غير موجود");
        // ⚠️ المخالصةُ لا تُفتح قبل أن تعتمد الموارد البشرية بنودَها: المستند
        // يُبنى في كلِّ اعتماد، فما قبلها ورقةٌ بلا بنودٍ أو ببنودٍ ناقصة —
        // ويوقّع الموظف عليها إبراءً لذمّة. ولا يفتحها غيرُ صاحبها والموارد
        // البشرية: مبلغُ مخالصةٍ بيانٌ ماليٌّ شخصيّ.
        if (req.service === "مخالصة") {
          if (!req.hr_signed_on)
            throw new Error("المخالصة تُفتح بعد اعتماد الموارد البشرية لبنودها");
          const mine = toEmpId(req.employee_id) === toEmpId(empId);
          if (!mine && !READ_ALL_ROLES.includes(role))
            throw new Error("مستند المخالصة لصاحبه وللموارد البشرية");
        }
        const [lt] = await odoo.searchRead("sharqia.portal.letter",
          [["request_id", "=", id]], ["pdf_file", "pdf_name"],
          { limit: 1, order: "id desc" });
        if (!lt?.pdf_file) throw new Error("لا مستند صادر عن هذا الطلب بعد");
        return { base64: lt.pdf_file, name: lt.pdf_name || `مستند-${id}.pdf` };
      },
      async () => { throw new Error("غير متاح في وضع الاختبار"); },
      { forceLiveErrors: true }
    );
  },

  /** محضر التحقيق PDF — يقرؤه العامل قبل أن يوقّع، وتحفظه الموارد البشرية.
   *
   *  العامل يوقّع على أقواله، وتوقيعٌ على ورقةٍ لم يقرأها ليس إقرارًا. فالمحضر
   *  يُفتح له كاملًا: الواقعة وأقواله والسُّلَّم والقرار.
   */
  async "discipline.pdf"(params, ctx) {
    const empId = ctx?.user?.odooEmployeeId;
    const role = ctx?.user?.role || "employee";
    const id = Number(params?.id || 0);
    return withOdoo(
      async () => {
        if (!id) throw new Error("معرّف المخالفة مطلوب");
        const [rec] = await odoo.searchRead("sharqia.discipline.penalty",
          [["id", "=", id]], ["employee_id", "state", "investigated_by_id"], { limit: 1 });
        if (!rec) throw new Error("المخالفة غير موجودة");
        const mine = rec.employee_id?.[0] === empId;
        // المسودة اتّهامٌ لم يُحقَّق فيه — لا تُطبع للعامل قبل فتح التحقيق
        if (mine && ["draft", "hr_review"].includes(rec.state))
          throw new Error("لا يوجد محضر بعد");
        const investigator = rec.investigated_by_id?.[0] === empId;
        if (!mine && !investigator && !["hr", "admin", "manager"].includes(role))
          throw new Error("هذا المحضر ليس لك");
        if (!mine && !investigator && role === "manager") {
          const [e] = await odoo.searchRead("hr.employee",
            [["id", "=", rec.employee_id[0]]], ["parent_id"], { limit: 1 });
          if (!e || e.parent_id?.[0] !== empId)
            throw new Error("هذا الموظف ليس في فريقك");
        }
        const b64 = await renderCached("sharqia.discipline.penalty", id, "sharqia_form_pdf");
        if (!b64) throw new Error("تعذّر إخراج المحضر");
        return { base64: b64, name: `محضر-${id}.pdf` };
      },
      async () => { throw new Error("غير متاح في وضع الاختبار"); },
      { forceLiveErrors: true }
    );
  },

  /** اعتماد الجزاء أو تنفيذه من التطبيق.
   *
   *  الحُرّاس كلُّها في أودو ولا تُكرَّر هنا: المادة 71 تمنع الاعتماد قبل سماع
   *  الأقوال، و72 تمنعه بعد ثلاثين يومًا، و69 تمنع تجاوز أجر خمسة أيام في
   *  الشهر. ونسخُها في الـ backend يعني حارسَين يفترقان — ويبقى الأضعف هو
   *  العامل. فهنا صلاحية الفاعل فقط، والباقي يردّه أودو برسالته.
   */
  async "discipline.decide"(params, ctx) {
    const role = ctx?.user?.role || "employee";
    const id = Number(params?.id || 0);
    const apply = !!params?.apply;
    return withOdoo(
      async () => {
        if (!id) throw new Error("معرّف المخالفة مطلوب");
        if (!["hr", "admin"].includes(role))
          throw new Error("اعتماد الجزاء للموارد البشرية");
        await odoo.callButton("sharqia.discipline.penalty",
          apply ? "action_apply" : "action_decide", [id], actorCtx(ctx));
        const [rec] = await odoo.searchRead("sharqia.discipline.penalty",
          [["id", "=", id]], ["state"], { limit: 1 });
        return { ok: true, state: rec?.state || "" };
      },
      async () => ({ ok: false }),
      { forceLiveErrors: true }
    );
  },

  /** ملفّ موظفٍ يملؤه صاحبه من الموقع العامّ — بلا حساب ولا جلسة.
   *
   *  ⚠️ يكتب ولا يقرأ: لا يردّ إلا رقم الملف. فلا يُستخرج منه اسمُ موظفٍ
   *  ولا يُعرف منه أنّ رقم هويةٍ مسجَّلٌ عندنا أو لا — وهو بابٌ مفتوح.
   *  والمكرّر يُردّ برسالةٍ عامّة لا تُفشي شيئًا.
   */
  async "intake.submit"(params) {
    return withOdoo(
      async () => {
        // القيم تُبنى وتُنظَّف في المسار (buildIntakeVals) — موضعٌ واحد
        // لتحقّقٍ يستعمله البابان، فلا يفترق المفتوح عن المحمي.
        const vals = { ...(params?.vals || {}) };
        for (const k of Object.keys(vals)) {
          if (vals[k] === "" || vals[k] == null) delete vals[k];
        }
        let out = null;
        try {
          // ⚠️ ملفٌّ واحدٌ لصاحب الهوية الواحدة: أودو يُحدِّث ما لم يُعتمد
          //   بدل أن يفتح رقمًا جديدًا. فمن أُعيد ملفُّه ثمّ أرسله من الرابط
          //   العامّ لا يُضاعف نفسَه في شاشة الموارد البشرية.
          out = await odoo.execKw("sharqia.employee.intake",
            "sharqia_intake_upsert", [vals]);
        } catch (e) {
          // ⚠️ رقمُ هويةٍ مسجَّل لم يعد رفضًا — يصير الملفُّ تحديثًا لصاحبه
          // في أودو. وما بقي من أخطاء يُسجَّل برمزٍ يُعطاه الزائر، فيُعرف
          // عند المراجعة ما رُدّ ولماذا بلا أن يُفشي الباب شيئًا لمن يجرّب.
          const msg = String(e?.message || "");
          const code = "J" + Math.random().toString(36).slice(2, 6).toUpperCase();
          console.warn(`⚠️ رُدّ ملفُّ التحاق [${code}]: ${msg.split("\n")[0].slice(0, 200)}`);
          // ⚠️ «الجوّال» بالشدّة لا تُطابق «الجوال»: رسالةُ ازدواج الجوّال
          //   كانت تُطمس خلف «راجع الموارد البشرية» فلا يعرف الزائرُ ما صنع.
          if (/رقم الهوية|الجوال|الجوّال|تاريخ|هويةٌ منتهية|مسجَّل/.test(msg)) throw e;
          throw new Error(`تعذّر قبول الملف — راجع إدارة الموارد البشرية. (رمز ${code})`);
        }
        return { ok: true, ref: out?.ref || "", reused: !!out?.reused };
      },
      async () => { throw new Error("غير متاح في وضع الاختبار"); },
      { forceLiveErrors: true }
    );
  },

  /** أقسامُ المنشأة ومسمّياتها الوظيفية — تُقرأ من أودو لتُعرض في النموذج.
   *
   *  ⚠️ هذا أوّلُ ما يُقرأ من البابِ المفتوح، وحدودُه مقصودة: أسماءٌ فقط،
   *  لا معرّفات ولا موظفين ولا عدد. ومن كتب قسمًا بيده لا يُطابَق أحدٌ به.
   */
  /** استعادةُ ملفٍّ أُعيد للتصحيح — برمز رابطه. */
  async "intake.resume"(params) {
    return withOdoo(
      async () => odoo.execKw("sharqia.employee.intake", "sharqia_resume",
        [String(params?.token || "")]),
      async () => ({ ok: false, error: "غير متاح" }),
      { emptyOnError: () => ({ ok: false, error: "تعذّر الوصول إلى النظام" }) }
    );
  },

  /** أو بأيّ رقمٍ يحفظه: هويته أو جواله أو رقم طلبه. */
  async "intake.resumeByRef"(params) {
    const one = String(params?.value || params?.ref || params?.idNumber || "").trim();
    return withOdoo(
      async () => odoo.execKw("sharqia.employee.intake", "sharqia_resume_lookup", [one]),
      async () => ({ ok: false, error: "غير متاح" }),
      { emptyOnError: () => ({ ok: false, error: "تعذّر الوصول إلى النظام" }) }
    );
  },

  // -------------------------------------------------------------------------
  // الدعم الفني: قوائمُ الصفحة العامّة وإنشاءُ التذكرة في هيلب ديسك.
  //   صفحةٌ يفتحها من لا حساب له ولا جلسة — فكلُّ ما يصل منها لا يُوثق به:
  //   الأقسامُ والمواقعُ تُقرأ من أودو لا تُكتب نصًّا حرًّا، والباقي يُقصّ
  //   ويُحدّ طولُه قبل أن يُكتب.
  // -------------------------------------------------------------------------
  async "support.options"() {
    return withOdoo(
      async () => {
        const deps = await odoo.searchRead("hr.department", [], ["name"],
          { limit: 120, order: "name" });
        const locs = await odoo.searchRead("sharqia.portal.location", [], ["name"],
          { limit: 60, order: "name" });
        return {
          departments: deps.map((d) => d.name).filter(Boolean),
          locations: locs.map((l) => l.name).filter(Boolean),
        };
      },
      async () => ({ departments: [], locations: [] }),
      { emptyOnError: () => ({ departments: [], locations: [] }) }
    );
  },

  // أرقامُ الدعم الفني — مصدرٌ واحدٌ يقرأ منه الإشعارُ وزرُّ الواتساب معًا.
  //
  // ⚠️ كانا يقرآن من موضعين: الإشعارُ يرجع إلى جوّالات من دورُهم «تقنية
  // المعلومات» إن خلت الإعدادات، وزرُّ الواتساب لا يقرأ إلا الإعدادات —
  // فمن كتب الرقمَ في بطاقة الفنيّ وصله الإشعارُ ولم يظهر الزرُّ، ولا
  // يُفهم لمَ عمل أحدُهما دون الآخر.
  //
  // والترتيب: ما كُتب في الإعدادات أوّلًا — قد يكون مجموعةَ واتساب للفريق
  // أو جوّالَ مناوبةٍ لا يخصّ موظفًا بعينه — ثمّ جوّالاتُ أصحاب الدور.
  async _itWhatsappNumbers() {
    let out = [];
    try {
      const raw = await odoo.execKw("ir.config_parameter", "get_param",
        ["sharqia_portal.it_whatsapp"]);
      out = String(raw || "").split(/[،,;\s]+/).map((s) => s.trim()).filter(Boolean);
    } catch { /* الإعدادُ اختياري */ }
    if (out.length) return out;
    try {
      const users = await odoo.searchRead("sharqia.portal.user",
        [["role", "in", ["it", "admin"]], ["status", "=", "active"]],
        ["employee_id"], { limit: 20 });
      const empIds = users.map((u) => u.employee_id?.[0]).filter(Boolean);
      if (!empIds.length) return [];
      const emps = await odoo.searchRead("hr.employee", [["id", "in", empIds]],
        ["mobile_phone", "work_phone"], { limit: 20 });
      return emps.map((e) => e.mobile_phone || e.work_phone).filter(Boolean).map(String);
    } catch (e) {
      console.warn("⚠️ تعذّرت قراءة أرقام الدعم الفني:", e.message);
      return [];
    }
  },

  // ⚠️ بلاغٌ يصل هيلب ديسك ولا يوقظ أحدًا يجلس حتى يفتح فنيٌّ الموديولَ
  //    بنفسه. وصاحبُ البلاغ معطَّلٌ عن عمله ينتظر — فيُنبَّه فريقُ التقنية
  //    في شاشة إشعاراته وعلى جهازه ساعةَ يصل.
  async "support.notify"(params) {
    const title = String(params?.title || "بلاغ دعم فني جديد").slice(0, 120);
    const body = String(params?.body || "").slice(0, 400);
    return withOdoo(
      async () => {
        const users = await odoo.searchRead("sharqia.portal.user",
          [["role", "in", ["it", "admin"]], ["status", "=", "active"]],
          ["id", "login", "employee_id"], { limit: 20 });
        for (const u of users) {
          await odoo.create("sharqia.portal.notification", {
            portal_user_id: u.id, ntype: "system", title, body,
          }).catch(() => {});
        }
        // ⚠️ والمُسنَد إليه ولو لم يحمل دورَ التقنية: البلاغُ يُسنَد
        //   تلقائيًّا إلى عضوٍ في فريق هيلب ديسك، وقد يكون دورُه في
        //   البوابة «مدير» أو «موظف» — فيصل الإشعارُ من لا يملك البلاغ
        //   ولا يصل من يملكه.
        const logins = users.map((u) => (u.login || "").trim()).filter(Boolean);
        // ⚠️ فنيّو الفريق كلُّهم يُدفع إليهم لا المُسنَد إليه وحده: أودو
        //   أنشأ لهم إشعاراتِ التطبيق، وهذا يُوقظ جوّالاتهم. ويُقرأ الدورُ
        //   «تقنية» أعلاه، وقد يكون الفنيُّ دورُه «موظف» — فلا يُغني أحدُهما
        //   عن الآخر.
        try {
          const pids = Array.isArray(params?.agent_portal_ids)
            ? params.agent_portal_ids.map(Number).filter(Boolean)
            : [];
          const one = Number(params?.agent_portal_id || 0);
          if (one && !pids.includes(one)) pids.push(one);
          if (pids.length) {
            const ags = await odoo.searchRead("sharqia.portal.user",
              [["id", "in", pids], ["status", "=", "active"]],
              ["login"], { limit: 50 });
            for (const a of ags) {
              const lg = (a.login || "").trim();
              if (lg && !logins.includes(lg)) logins.push(lg);
            }
          }
        } catch (e) { console.warn("⚠️ تعذّرت قراءةُ فنيّي التطبيق:", e.message); }
        try {
          const uid = Number(params?.assignee_uid || 0);
          if (uid) {
            const [u] = await odoo.searchRead("res.users", [["id", "=", uid]],
              ["employee_ids"], { limit: 1 });
            const eid = u?.employee_ids?.[0];
            if (eid) {
              const [pu] = await odoo.searchRead("sharqia.portal.user",
                [["employee_id", "=", eid], ["status", "=", "active"]],
                ["id", "login"], { limit: 1 });
              if (pu) {
                const lg = (pu.login || "").trim();
                if (lg && !logins.includes(lg)) logins.push(lg);
                await odoo.create("sharqia.portal.notification", {
                  portal_user_id: pu.id, ntype: "system", title, body,
                }).catch(() => {});
              }
            }
          }
        } catch (e) { console.warn("⚠️ تعذّر إشعار المُسنَد إليه:", e.message); }
        return { logins, phones: await actions._itWhatsappNumbers() };
      },
      async () => ({ logins: [], phones: [] }),
      { emptyOnError: () => ({ logins: [], phones: [] }) }
    );
  },

  /** رقمُ الدعم الفني بصيغةٍ دولية — تعرضه شاشةُ الاستعلام. */
  async "support.contact"() {
    return withOdoo(
      async () => {
        const nums = await actions._itWhatsappNumbers();
        return { waTo: waNumber(nums[0] || "") };
      },
      async () => ({ waTo: "" }),
      { emptyOnError: () => ({ waTo: "" }) }
    );
  },

  /** حالةُ بلاغٍ لصاحبه — برقم الطلب أو الجوّال. */
  async "support.status"(params) {
    return withOdoo(
      async () => await odoo.execKw("helpdesk.ticket", "sharqia_support_status",
        [String(params?.ref || ""), String(params?.phone || "")]) || { found: false },
      async () => ({ found: false }),
      { emptyOnError: () => ({ found: false }) }
    );
  },

  async "support.create"(params) {
    const p = params || {};
    const cut = (v, n) => String(v ?? "").trim().slice(0, n);
    const esc = (v) => cut(v, 4000).replace(/[&<>]/g, (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));
    const name = cut(p.name, 80);
    const problem = cut(p.problem, 4000);
    if (!name) throw new Error("الاسم مطلوب");
    if (problem.length < 10) throw new Error("اكتب وصف المشكلة — عشرة أحرفٍ فأكثر");

    // forceLiveErrors: بلاغٌ لم يصل أودو يجب أن يُقال لصاحبه، لا أن يُردّ
    //   بنجاحٍ من بيانات تجربة — فينتظر ردًّا على تذكرةٍ لا وجود لها.
    return withOdoo(async () => {
      // فريقُ التقنية بالاسم، وأوّلُ فريقٍ إن لم يوجد: تذكرةٌ بلا فريق
      // لا تظهر في لوحة أحد.
      let [team] = await odoo.searchRead("helpdesk.team",
        [["name", "ilike", "IT"]], ["id"], { limit: 1 });
      if (!team) [team] = await odoo.searchRead("helpdesk.team", [], ["id"], { limit: 1 });

      const kind = cut(p.kind, 40) || "أخرى";
      const where = [cut(p.location, 60), cut(p.spot, 80)].filter(Boolean).join(" — ");
      const subject = [kind, name, cut(p.location, 60)].filter(Boolean).join(" · ");
      const row = (k, v) => v
        ? `<tr><td style="padding:2px 12px 2px 0"><b>${k}</b></td><td>${esc(v)}</td></tr>` : "";
      const body = "<p>" + esc(problem).replace(/\n/g, "<br/>") + "</p><table>"
        + row("مُقدّم البلاغ", name)
        + row("الرقم الوظيفي", cut(p.empNo, 30))
        + row("القسم", cut(p.department, 60))
        + row("الجوال", cut(p.phone, 20))
        + row("البريد", cut(p.email, 120))
        + row("المكان", where)
        + row("نوع المشكلة", kind)
        + "</table>";

      const vals = {
        name: subject || "بلاغ دعم فني",
        description: body,
        // 0 منخفضة · 1 متوسطة · 2 عالية · 3 عاجلة — والافتراضُ متوسّطة
        priority: ["0", "1", "2", "3"].includes(String(p.priority)) ? String(p.priority) : "1",
        ...(team ? { team_id: team.id } : {}),
        partner_phone: cut(p.phone, 20) || false,
        partner_email: cut(p.email, 120) || false,
      };
      const known = await availableFields("helpdesk.ticket", Object.keys(vals));
      const payload = {};
      for (const [k, v] of Object.entries(vals)) if (known.includes(k)) payload[k] = v;
      const id = await odoo.create("helpdesk.ticket", payload);

      // المرفقُ بعد التذكرة لا معها: لو فشل رفعُه لا يضيع البلاغُ كلُّه
      const att = p.attachment;
      if (att && att.base64 && att.base64.length < 12 * 1024 * 1024) {
        try {
          await odoo.create("ir.attachment", {
            name: cut(att.name, 120) || "مرفق",
            datas: att.base64,
            res_model: "helpdesk.ticket", res_id: id,
          });
        } catch (e) {
          console.warn("⚠️ تعذّر رفع مرفق بلاغ الدعم:", e.message);
        }
      }
      let ref = String(id);
      // ⚠️ المندوبُ يُقرأ بعد الإنشاء لا قبله: الإسنادُ التلقائيّ في
      //    فريق هيلب ديسك يقع لحظةَ إنشاء التذكرة، فلا يُعرف صاحبُها إلا
      //    بعدها. ومن يبلّغ عن عطلٍ يريد اسمًا يسأل عنه لا صندوقًا عامًّا.
      let agent = null;
      let agentIds = [];
      try {
        const [t] = await odoo.searchRead("helpdesk.ticket", [["id", "=", id]],
          ["ticket_ref", "user_id", "team_id", "sharqia_agent_id",
           "sharqia_agent_phone"], { limit: 1 });
        if (t && t.ticket_ref) ref = t.ticket_ref;
        // ⚠️ البلاغُ يصل الفنيّين كلَّهم لا المُسنَد إليه وحده: من كان
        //   قريبًا من الموقع يسبق، ومن كان جوّالُه مغلقًا لا يُوقف البلاغ.
        //   والإسنادُ يبقى لواحدٍ ليُعرف من يُسأل.
        if (t?.team_id?.[0]) {
          try {
            const [tm] = await odoo.searchRead("helpdesk.team",
              [["id", "=", t.team_id[0]]], ["sharqia_agent_ids"], { limit: 1 });
            agentIds = (tm?.sharqia_agent_ids || []).map(Number).filter(Boolean);
          } catch (e) {
            console.warn("⚠️ تعذّرت قراءةُ فنيّي الفريق:", e.message);
          }
        }
        // ⚠️ فنيُّ التطبيق أوّلًا: هو من يتابع البلاغ فعلًا، وحسابُ أودو
        //   قد يكون حسابَ خدمةٍ لا إنسانًا يُسأل.
        if (t?.sharqia_agent_id?.[0]) {
          if (!agentIds.includes(t.sharqia_agent_id[0])) {
            agentIds.push(t.sharqia_agent_id[0]);
          }
          // ⚠️ الاسمُ يُقرأ من الحقل لا من العنوان: بطاقةُ مستخدم التطبيق
          //   تُعرض باسم الدخول، فكان يُقال للموظف «بلاغُك لدى
          //   mohammed@h.com» — بريدٌ لا يعرفه ولا يُطمئنه.
          let nm = "";
          try {
            const [pu] = await odoo.searchRead("sharqia.portal.user",
              [["id", "=", t.sharqia_agent_id[0]]], ["name"], { limit: 1 });
            nm = String(pu?.name || "").trim();
          } catch { /* اسمُ الدخول بديلٌ أخير */ }
          agent = {
            name: nm || t.sharqia_agent_id[1],
            phone: String(t.sharqia_agent_phone || ""),
            portalId: t.sharqia_agent_id[0],
          };
        }
        const uid = !agent && t?.user_id?.[0];
        if (uid) {
          const [u] = await odoo.searchRead("res.users", [["id", "=", uid]],
            ["name", "employee_ids"], { limit: 1 });
          let num = "";
          const eid = u?.employee_ids?.[0];
          if (eid) {
            const [e] = await odoo.searchRead("hr.employee", [["id", "=", eid]],
              ["mobile_phone", "work_phone"], { limit: 1 });
            num = e?.mobile_phone || e?.work_phone || "";
          }
          if (u?.name) agent = { name: u.name, phone: String(num || ""), uid };
        }
      } catch { /* الرقمُ الداخلي يكفي مرجعًا */ }

      // ⚠️ رقمٌ يُعاد للصفحة لتفتح به واتساب بعد الإرسال.
      //
      // الإرسالُ الآليُّ يحتاج بوّابةً باشتراك. وفتحُ واتساب في جهاز
      // المبلِّغ برسالةٍ جاهزةٍ يعمل بلا حسابٍ ولا تكلفة: ضغطةٌ واحدةٌ منه
      // فتصل الرسالةُ فعلًا — وهو واقفٌ أمام الشاشة في اللحظة نفسها.
      //
      // وبصيغةٍ دولية: wa.me يرفض «05…» ويفتح محادثةً فارغةً بلا خطأ ظاهر،
      // فيظنّ المبلِّغ أنه أرسل ولم يُرسل.
      // ورقمُ المندوب أوّلًا، ثمّ رقمُ الدعم العامّ: من أُسند إليه البلاغُ
      // هو من يعرف حالَه، ومن لم يُسند بعدُ يُسأل عنه الصندوقُ العامّ.
      let waTo = "";
      try {
        const own = waNumber(agent?.phone || "");
        if (own) waTo = own;
        else {
          const nums = await actions._itWhatsappNumbers();
          waTo = waNumber(nums[0] || "");
        }
        if (!waTo) console.warn(
          "⚠️ لا رقمَ للمندوب ولا لفريق الدعم — زرُّ التواصل لن يظهر. "
          + "اكتبه في: الإعدادات ← بوابة الموظفين ← أرقام واتساب الدعم الفني، "
          + "أو في جوّال بطاقة الفنيّ.");
      } catch { /* لا يُبطل البلاغ */ }
      return {
        ok: true, id, ref, waTo,
        assigneeUid: agent?.uid || 0,
        agentPortalId: agent?.portalId || 0,
        agentPortalIds: agentIds,
        agent: agent ? { name: agent.name, own: !!waNumber(agent.phone) } : null,
      };
    }, async () => ({ ok: true, id: 0, ref: "TEST" }), { forceLiveErrors: true });
  },

  /** هل رقمُ الهوية أو الجوال مسجَّلٌ مسبقًا؟ — جوابٌ مجرَّدٌ بلا أسماء. */
  async "intake.taken"(params) {
    return withOdoo(
      async () => odoo.execKw("sharqia.employee.intake", "sharqia_intake_taken",
        [String(params?.id_number || ""), String(params?.mobile || "")]),
      async () => ({ id: "free", mobile: "free" }),
      { emptyOnError: () => ({ id: "free", mobile: "free" }) }
    );
  },

  async "intake.options"() {
    return withOdoo(
      async () => {
        const deps = await odoo.searchRead("hr.department", [],
          ["name"], { limit: 120, order: "name" });
        // ⚠️ المسمّياتُ تحت أقسامها من «الوظائف» وحدها: كانت تُجمع أيضًا من
        // مسمّيات الموظفين، فمسمّى موظفٍ في قسمٍ يُنسب إليه ولو لم يكن من
        // وظائفه — فتختلط القوائم وتظهر للتقنيّ وظائفُ المصنع.
        const jobs = await odoo.searchRead("hr.job", [], ["name", "department_id"],
          { limit: 300, order: "name" });
        // ⚠️ الفرعُ «مكانُ العمل» في أودو (hr.work.location) لا نموذجٌ جديد:
        //    بطاقةُ الموظف تحمله في work_location_id، ومن أنشأ له قائمةً
        //    ثانيةً صار للفرع الواحد اسمان يفترقان عند أوّل تعديل.
        const locs = await odoo.searchRead("hr.work.location", [],
          ["name"], { limit: 200, order: "name" });
        const used = await odoo.searchRead("hr.employee", [["job_title", "!=", false]],
          ["job_title"], { limit: 400 });

        const byDept = {};
        const all = new Set();
        for (const j of jobs) {
          const n = String(j.name || "").trim();
          if (!n) continue;
          all.add(n);
          const d = j.department_id && String(j.department_id[1] || "").trim();
          if (d) (byDept[d] = byDept[d] || new Set()).add(n);
        }
        // ومسمّياتُ الموظفين تبقى في القائمة العامّة لمن لم يختر قسمًا بعد
        used.forEach((e) => e.job_title && all.add(String(e.job_title).trim()));

        const ar = (a, b) => a.localeCompare(b, "ar");

        return {
          departments: deps.map((d) => d.name).filter(Boolean),
          branches: locs.map((x) => x.name).filter(Boolean),
          jobs: [...all].sort(ar),
          jobsByDept: Object.fromEntries(
            Object.entries(byDept).map(([d, s]) => [d, [...s].sort(ar)])),
          // مرتّبةٌ بالورود لا بالأبجدية — انظر lib/nationalities.js
          nationalities: NATIONALITIES,
        };
      },
      async () => ({ departments: [], branches: [], jobs: [], jobsByDept: {}, nationalities: [] }),
      { emptyOnError: () => ({ departments: [], branches: [], jobs: [], jobsByDept: {}, nationalities: [] }) }
    );
  },

  /** بياناتُ الموظف القائم لتعبئة نموذج الملف — يصحّحها هو لا يكتبها من فراغ. */
  async "intake.mine"(params, ctx) {
    const empId = Number(ctx?.user?.odooEmployeeId || 0);
    return withOdoo(
      async () => {
        if (!empId) throw new Error("حسابك غير مربوط بملفٍّ وظيفي");
        const [emp] = await odoo.searchRead("hr.employee", [["id", "=", empId]],
          await availableFields("hr.employee", [
            "name", "identification_id", "permit_no", "passport_id", "birthday",
            "marital", "children", "mobile_phone", "work_email", "private_street",
            "emergency_contact", "emergency_phone", "job_title", "department_id",
            "private_city", "study_field", "study_school",
          ]), { limit: 1 });
        if (!emp) throw new Error("تعذّر قراءة ملفك الوظيفي");
        // ملفٌّ مفتوحٌ لصاحبه: لا يُفتح ثانٍ فوقه — تصحيحان متوازيان على
        // سجلٍّ واحد يتدافعان، ولا يُعرف أيُّهما الأخير.
        const [open] = await odoo.searchRead("sharqia.employee.intake",
          [["employee_id", "=", empId], ["state", "in", ["submitted", "corrected", "hr_ok"]]],
          ["name", "state"], { limit: 1 });
        return {
          pending: open ? { ref: open.name, state: open.state } : null,
          data: {
            full_name_ar: emp.name || "",
            id_type: emp.permit_no ? "iqama" : "national",
            id_number: emp.identification_id || emp.permit_no || "",
            passport_no: emp.passport_id || "",
            birthday: emp.birthday || "",
            marital: emp.marital || "",
            children: emp.children || 0,
            mobile: emp.mobile_phone || "",
            email: emp.work_email || "",
            address: emp.private_street || "",
            emergency_name: emp.emergency_contact || "",
            emergency_phone: emp.emergency_phone || "",
            job_title: emp.job_title || "",
            department_txt: emp.department_id?.[1] || "",
            city: emp.private_city || "",
            specialization: emp.study_field || "",
            university: emp.study_school || "",
          },
        };
      },
      async () => ({ pending: null, data: {} }),
      { forceLiveErrors: true }
    );
  },

  /** ملفُّ موظفٍ قائم: يُربط بسجلّه فلا يُنشأ سجلٌّ ثانٍ له. */
  async "intake.submitMine"(params, ctx) {
    const empId = Number(ctx?.user?.odooEmployeeId || 0);
    return withOdoo(
      async () => {
        if (!empId) throw new Error("حسابك غير مربوط بملفٍّ وظيفي");
        const [open] = await odoo.searchRead("sharqia.employee.intake",
          [["employee_id", "=", empId], ["state", "in", ["submitted", "corrected", "hr_ok"]]],
          ["name"], { limit: 1 });
        if (open) throw new Error(`لك ملفٌّ قيد المراجعة (${open.name}) — انتظر البتّ فيه.`);
        const vals = { ...(params?.vals || {}), employee_id: empId };
        // ⚠️ بابُ التطبيق ليس بابَ المتقدّمين: صاحبُ الحساب موظفٌ معتمَدٌ
        //   يُحدّث بياناته، فلا يُردّ بـ«هويتُك مسجَّلةٌ مسبقًا».
        const out = await odoo.execKw("sharqia.employee.intake",
          "sharqia_intake_upsert", [vals],
          { ...actorCtx(ctx), context: { ...(actorCtx(ctx).context || {}), sharqia_intake_from_app: true } });
        return { ok: true, ref: out?.ref || "", reused: !!out?.reused };
      },
      async () => { throw new Error("غير متاح في وضع الاختبار"); },
      { forceLiveErrors: true }
    );
  },

  /** ردّ المرافق على ترشيحه في مهمّة عمل، أو ردّ مديره على انتدابه.
   *
   *  الطرف يُستنتج من العلاقة لا من وسيطٍ يرسله العميل: صاحب السطر يردّ
   *  ردَّ المرافق، ومديرُه يردّ ردَّ المدير. ومن ليس أحدَهما لا يردّ.
   */
  async "mission.respond"(params, ctx) {
    const empId = Number(ctx?.user?.odooEmployeeId || 0);
    const lineId = Number(params?.lineId || 0);
    const yes = !!params?.accept;
    const note = String(params?.note || "").trim();
    return withOdoo(
      async () => {
        if (!lineId || !empId) throw new Error("بيانات ناقصة");
        const [line] = await odoo.searchRead("sharqia.portal.mission.companion",
          [["id", "=", lineId]], ["employee_id", "manager_id", "state", "mgr_state"],
          { limit: 1 });
        if (!line) throw new Error("سطر المرافقة غير موجود");
        const mine = line.employee_id?.[0] === empId;
        const asManager = line.manager_id?.[0] === empId;
        if (!mine && !asManager)
          throw new Error("هذه المرافقة ليست لك ولا لفريقك");
        // المرافق يردّ أولًا، ثم مديره — ومن كان الاثنين يمرّ بالترتيب نفسه
        const asCompanion = mine && line.state === "pending";
        if (!yes && !note)
          throw new Error(asCompanion
            ? "اكتب سبب اعتذارك عن المرافقة"
            : "اكتب سبب رفضك انتداب موظفك");
        await odoo.execKw("sharqia.portal.mission.companion",
          asCompanion ? "companion_respond" : "manager_respond", [[lineId]],
          asCompanion ? { ...actorCtx(ctx), accept: yes, note }
            : { ...actorCtx(ctx), approve: yes, note });
        return { ok: true, as: asCompanion ? "companion" : "manager" };
      },
      async () => ({ ok: false }),
      { forceLiveErrors: true }
    );
  },

  /** بتُّ الموارد البشرية في تظلّم الموظف — قبولًا يُسقط الجزاء أو رفضًا بردّ.
   *
   *  والردّ مكتوبٌ في الحالين: قرارٌ يمسّ أجر العامل لا يُردّ عليه بضغطة،
   *  وردُّ المنشأة هو ما تحتجّ به إن وصل الأمر إلى مكتب العمل.
   */
  async "discipline.grievance"(params, ctx) {
    const role = ctx?.user?.role || "employee";
    const id = Number(params?.id || 0);
    const accept = !!params?.accept;
    const reply = String(params?.reply || "").trim();
    return withOdoo(
      async () => {
        if (!id) throw new Error("معرّف المخالفة مطلوب");
        if (!["hr", "admin"].includes(role))
          throw new Error("البتّ في التظلّم للموارد البشرية");
        if (!reply) throw new Error("اكتب ردّك على التظلّم");
        await odoo.execKw("sharqia.discipline.penalty", "grievance_decide",
          [[id]], { ...actorCtx(ctx), accept, reply });
        const [rec] = await odoo.searchRead("sharqia.discipline.penalty",
          [["id", "=", id]], ["state"], { limit: 1 });
        return { ok: true, state: rec?.state || "" };
      },
      async () => ({ ok: false }),
      { forceLiveErrors: true }
    );
  },

  /** مهلة رفع المخالفة بالساعات — تعرضها شاشة الرفع. */
  async "discipline.settings"(params, ctx) {
    return withOdoo(
      async () => ({
        limitHours: Number(await odoo.execKw("sharqia.discipline.penalty",
          "discovery_limit_hours", [])) || 72,
      }),
      async () => ({ limitHours: 72 }),
      { emptyOnError: () => ({ limitHours: 72, unavailable: true }) }
    );
  },

  /** دليل الزملاء — لاختيار مرافقي مهمّة العمل. */
  async "employee.colleagues"(params, ctx) {
    const empId = Number(ctx?.user?.odooEmployeeId) || 0;
    return withOdoo(
      async () => {
        const recs = await odoo.searchRead("hr.employee", [],
          ["name", "job_title", "department_id", "parent_id"],
          { limit: 400, order: "name" });
        return {
          records: recs.filter((r) => r.id !== empId).map((r) => ({
            id: r.id, name: r.name || "", job: r.job_title || "",
            department: r.department_id?.[1] || "",
            managerId: r.parent_id?.[0] || 0, manager: r.parent_id?.[1] || "",
          })),
        };
      },
      async () => ({ records: [] }),
      { emptyOnError: () => ({ records: [], unavailable: true }) }
    );
  },

  /** من يجوز تكليفه بالتحقيق — للموارد البشرية عند المراجعة. */
  async "discipline.investigators"(params, ctx) {
    return withOdoo(
      async () => {
        const recs = await odoo.searchRead("hr.employee", [],
          ["name", "job_title", "department_id"], { limit: 400, order: "name" });
        return {
          records: recs.map((r) => ({
            id: r.id, name: r.name || "", job: r.job_title || "",
            department: r.department_id?.[1] || "",
          })),
        };
      },
      async () => ({ records: [] }),
      { emptyOnError: () => ({ records: [], unavailable: true }) }
    );
  },

  /** مراجعة الموارد البشرية: قبولٌ بمحقِّقٍ ودرجةٍ وموعد، أو حفظٌ بلا اتّهام. */
  async "discipline.review"(params, ctx) {
    const role = ctx?.user?.role || "employee";
    const id = Number(params?.id || 0);
    return withOdoo(
      async () => {
        if (!id) throw new Error("معرّف المخالفة مطلوب");
        if (!["hr", "admin"].includes(role))
          throw new Error("مراجعة المخالفات للموارد البشرية");
        if (params?.accept) {
          const investigator = Number(params?.investigatorId || 0);
          if (!investigator) throw new Error("اختر المحقِّق");
          const online = params?.summonsMode === "online";
          const link = String(params?.summonsLink || "").trim();
          if (!params?.summonsAt) throw new Error("موعد الاستدعاء مطلوب");
          if (online && !/^https?:\/\//i.test(link))
            throw new Error("الجلسة عن بُعد تحتاج رابط اجتماعٍ صحيح");
          if (!online && !String(params?.summonsPlace || "").trim())
            throw new Error("مكان الاستدعاء مطلوب في الجلسة الحضورية");
          await odoo.execKw("sharqia.discipline.penalty", "hr_review_accept", [[id]], {
            investigator_id: investigator,
            occurrence: Number(params?.occurrence || 0) || false,
            summons_datetime: isoToOdooDt(params.summonsAt),
            summons_mode: online ? "online" : "onsite",
            summons_place: String(params?.summonsPlace || "").trim() || false,
            summons_link: online ? link : false,
            notes: String(params?.notes || "").trim() || false,
            ...actorCtx(ctx),
          });
        } else {
          await odoo.execKw("sharqia.discipline.penalty", "hr_review_reject", [[id]], {
            notes: String(params?.notes || "").trim() || false,
            ...actorCtx(ctx),
          });
        }
        return { ok: true };
      },
      async () => ({ ok: false }),
      { forceLiveErrors: true }
    );
  },

  /** الموظف يؤكّد استلام الاستدعاء — والموارد البشرية تُثبت امتناعه. */
  async "discipline.ack"(params, ctx) {
    const empId = ctx?.user?.odooEmployeeId;
    const role = ctx?.user?.role || "employee";
    const id = Number(params?.id || 0);
    return withOdoo(
      async () => {
        if (!id || !empId) throw new Error("بيانات ناقصة");
        const [rec] = await odoo.searchRead("sharqia.discipline.penalty",
          [["id", "=", id]], ["employee_id", "state"], { limit: 1 });
        if (!rec) throw new Error("المخالفة غير موجودة");
        const mine = rec.employee_id?.[0] === empId;
        if (params?.refused) {
          if (mine || !["hr", "admin"].includes(role))
            throw new Error("إثبات الامتناع للموارد البشرية");
          await odoo.execKw("sharqia.discipline.penalty", "action_summons_refused",
            [[id]], { actor_name: ctx?.user?.name || false, ...actorCtx(ctx) });
          return { ok: true };
        }
        if (!mine) throw new Error("الاستدعاء ليس لك");
        await odoo.execKw("sharqia.discipline.penalty", "action_ack_summons",
          [[id]], { actor_name: ctx?.user?.name || false, ...actorCtx(ctx) });
        return { ok: true };
      },
      async () => ({ ok: false }),
      { forceLiveErrors: true }
    );
  },

  /** محضر التحقيق — يكتبه المحقِّق المكلَّف أو الموارد البشرية. */
  async "discipline.minutes"(params, ctx) {
    const empId = ctx?.user?.odooEmployeeId;
    const role = ctx?.user?.role || "employee";
    const id = Number(params?.id || 0);
    return withOdoo(
      async () => {
        if (!id || !empId) throw new Error("بيانات ناقصة");
        const [rec] = await odoo.searchRead("sharqia.discipline.penalty",
          [["id", "=", id]], ["employee_id", "state", "investigated_by_id",
            "hr_signed_on", "investigator_signed_on"],
          { limit: 1 });
        if (!rec) throw new Error("المخالفة غير موجودة");
        if (rec.employee_id?.[0] === empId) throw new Error("لا تكتب محضر مخالفتك");
        const isInvestigator = rec.investigated_by_id?.[0] === empId;
        if (!isInvestigator && !["hr", "admin"].includes(role))
          throw new Error("المحضر يكتبه المحقِّق المكلَّف");
        if (rec.state !== "investigation") throw new Error("المحضر يُكتب أثناء التحقيق");
        if (rec.hr_signed_on || rec.investigator_signed_on)
          throw new Error("المحضر موقَّع، فلا يُعدَّل");
        await odoo.write("sharqia.discipline.penalty", [id], {
          investigation_notes: String(params?.text || "").trim(),
        });
        return { ok: true };
      },
      async () => ({ ok: false }),
      { forceLiveErrors: true }
    );
  },

  /** طلب الاستدعاء PDF — لصاحبه، وللمحقِّق والموارد البشرية والمدير المباشر. */
  async "discipline.summonsPdf"(params, ctx) {
    const empId = ctx?.user?.odooEmployeeId;
    const role = ctx?.user?.role || "employee";
    const id = Number(params?.id || 0);
    return withOdoo(
      async () => {
        if (!id) throw new Error("معرّف المخالفة مطلوب");
        const [rec] = await odoo.searchRead("sharqia.discipline.penalty",
          [["id", "=", id]], ["employee_id", "investigated_by_id", "employee_notified"],
          { limit: 1 });
        if (!rec) throw new Error("المخالفة غير موجودة");
        const mine = rec.employee_id?.[0] === empId;
        if (mine && !rec.employee_notified) throw new Error("لا استدعاء بعد");
        if (!mine && !["hr", "admin"].includes(role)
            && rec.investigated_by_id?.[0] !== empId) {
          const [e] = await odoo.searchRead("hr.employee",
            [["id", "=", rec.employee_id[0]]], ["parent_id"], { limit: 1 });
          if (role !== "manager" || !e || e.parent_id?.[0] !== empId)
            throw new Error("هذا الاستدعاء ليس لك");
        }
        const b64 = await odoo.execKw("sharqia.discipline.penalty",
          "sharqia_summons_pdf", [[id]]);
        if (!b64) throw new Error("تعذّر إخراج الاستدعاء");
        return { base64: b64, name: `استدعاء-${id}.pdf` };
      },
      async () => { throw new Error("غير متاح في وضع الاختبار"); },
      { forceLiveErrors: true }
    );
  },

  /** توقيع المحضر — من العامل على أقواله، ومن الموارد البشرية إقرارًا بقراءتها.
   *
   *  الطرف يُستنتج من العلاقة لا من وسيطٍ يرسله العميل: صاحب المخالفة يوقّع
   *  توقيع العامل، وغيرُه ممن يملك الصلاحية يوقّع توقيع الموارد البشرية.
   *  وسيطٌ يقول «أنا الموارد البشرية» يصدّقه الخادم ثغرةٌ لا خيار.
   */
  async "discipline.sign"(params, ctx) {
    const empId = ctx?.user?.odooEmployeeId;
    const role = ctx?.user?.role || "employee";
    const id = Number(params?.id || 0);
    return withOdoo(
      async () => {
        const image = String(params?.image || "");
        if (!id || !empId) throw new Error("بيانات ناقصة");
        if (!image.startsWith("data:image/"))
          throw new Error("التوقيع مطلوب");
        assertSignatureShape(image.slice(image.indexOf(",") + 1));
        const [rec] = await odoo.searchRead("sharqia.discipline.penalty",
          [["id", "=", id]], ["employee_id", "state", "employee_statement",
            "investigated_by_id", "investigation_notes", "employee_signed_on"],
          { limit: 1 });
        if (!rec) throw new Error("المخالفة غير موجودة");
        const b64 = image.slice(image.indexOf(",") + 1);
        const mine = rec.employee_id?.[0] === empId;

        if (mine) {
          if (!String(rec.employee_statement || "").trim())
            throw new Error("سجّل أقوالك قبل التوقيع عليها");
          await odoo.write("sharqia.discipline.penalty", [id], {
            employee_signature: b64, employee_signed_on: nowOdooDatetime(),
          });
          // إشعار الموارد البشرية أن المحضر صار جاهزًا للقراءة
          await odoo.callButton("sharqia.discipline.penalty",
            "action_employee_signed", [id]);
          return { ok: true, party: "employee" };
        }

        // المحقِّق المكلَّف يوقّع محضره هو: سمع الأقوال وكتبها، فتوقيعه شاهدُ
        // السماع. وبه يكتمل المحضر ويصير الجزاء جاهزًا لاعتماد الموارد
        // البشرية — لا تُطالَب بتوقيعٍ على تحقيقٍ لم تحضره.
        if (rec.investigated_by_id?.[0] === empId) {
          if (!rec.employee_signed_on)
            throw new Error("لم يوقّع الموظف على أقواله بعد");
          if (!String(rec.investigation_notes || "").trim())
            throw new Error("اكتب محضر التحقيق قبل التوقيع عليه");
          await odoo.write("sharqia.discipline.penalty", [id], {
            investigator_signature: b64, investigator_signed_on: nowOdooDatetime(),
          });
          await odoo.callButton("sharqia.discipline.penalty",
            "action_investigator_signed", [id]);
          return { ok: true, party: "investigator" };
        }

        if (!["hr", "admin"].includes(role))
          throw new Error("توقيع المحضر للموارد البشرية");
        await odoo.write("sharqia.discipline.penalty", [id], {
          hr_signature: b64, hr_signed_on: nowOdooDatetime(),
          hr_signed_by_id: empId,
        });
        // يرفع «سُمعت أقوال العامل» ويُشعر العامل — وبها يجوز الاعتماد
        await odoo.callButton("sharqia.discipline.penalty",
          "action_hr_signed", [id]);
        return { ok: true, party: "hr" };
      },
      async () => ({ ok: false }),
      { forceLiveErrors: true }
    );
  },

  // ══════════════════════════════════════════════════════════════════
  //  جدولي — المهامّ
  //
  //  ⚠️ الصلاحيةُ تُقرأ من hr.department.manager_id لا من دور البوابة:
  //     الدورُ «مدير قسم» صفةٌ، وإدارةُ القسم بعينه واقعةٌ مكتوبةٌ في
  //     بطاقة القسم. ومن حمل الدورَ ولم يُسنَد إلى قسمٍ لا قسمَ له
  //     يوزّع فيه.
  // ══════════════════════════════════════════════════════════════════

  /** مهامّي — المسنَدةُ إليّ، ومعها ما أرسلتُه إلى الأقسام. */
  async "task.mine"(params, ctx) {
    const empId = ctx?.user?.odooEmployeeId;
    return withOdoo(
      async () => {
        if (!empId) return { records: [], sent: [] };
        // المسنَدُ إليه موظّفٌ لا حسابُ أودو — فلا حاجةَ إلى تحويل
        const stages = await schedStages();
        const cols = ["name", "description", "stage_id", "date_deadline",
          "priority", "sharqia_department_id", "sharqia_return_note",
          "sharqia_assigned_on", "sharqia_assignee_id", "sharqia_progress",
          "sharqia_requester_id", "sharqia_priority",
          "sharqia_plan_start", "sharqia_plan_stop", "sharqia_is_late"];
        // ⚠️ المسنَدُ إليه وحدَه شرطًا: شرطُ القسم كان يُسقط مهمّةَ موظّفٍ
        //    بلا قسمٍ من قائمة «مهامّي» — تُنشأ له ولا يراها.
        const recs = await odoo.searchRead("project.task",
          [["sharqia_assignee_id", "=", empId]],
          cols, { limit: 200, order: "date_deadline asc, id desc" });
        // ⚠️ وما أرسلتَه إلى قسمٍ آخرَ يعود إليك: لولا ذلك لأرسل المرءُ
        //    طلبَه ثمّ لم يرَ له أثرًا — لا أنُفّذ ولا أُهمل — فيعيد
        //    إرسالَه أو يمشي يسأل. ومن أُسندت إليه مهمّتُه هو فلا تُكرَّر
        //    عليه في القائمتين.
        const sent = await odoo.searchRead("project.task",
          [["sharqia_requester_id", "=", empId],
            ["sharqia_assignee_id", "!=", empId]],
          cols, { limit: 100, order: "date_deadline asc, id desc" });
        return {
          records: recs.map((r) => schedTaskOut(r, stages)),
          sent: sent.map((r) => ({
            ...schedTaskOut(r, stages),
            assignee: r.sharqia_assignee_id ? r.sharqia_assignee_id[1] : "",
          })),
        };
      },
      async () => ({ records: [], sent: [] }),
      { emptyOnError: () => ({ records: [], sent: [], unavailable: true }) }
    );
  },

  /** مهامُّ قسمي — للمدير، ومعها «الوارد» غيرُ المسنَد. */
  async "task.dept"(params, ctx) {
    const empId = ctx?.user?.odooEmployeeId;
    return withOdoo(
      async () => {
        const depts = await schedManagedDepts(empId, ctx?.user?.role);
        if (!depts.length) return { records: [], managed: [] };
        const stages = await schedStages();
        const recs = await odoo.searchRead("project.task",
          [["sharqia_department_id", "in", depts.map((d) => d.id)]],
          ["name", "description", "stage_id", "date_deadline", "priority",
            "sharqia_department_id", "sharqia_assignee_id", "sharqia_progress",
            "sharqia_requester_id", "sharqia_return_note", "sharqia_priority",
            "sharqia_plan_start", "sharqia_plan_stop", "sharqia_is_late",
            "sharqia_assigned_on"],
          { limit: 400, order: "date_deadline asc, id desc" });
        return {
          managed: depts,
          records: recs.map((r) => ({
            ...schedTaskOut(r, stages),
            assignees: r.sharqia_assignee_id ? [r.sharqia_assignee_id[1]] : [],
          })),
        };
      },
      async () => ({ records: [], managed: [] }),
      { emptyOnError: () => ({ records: [], managed: [], unavailable: true }) }
    );
  },

  /** موظّفو قسمي وعددُ مهامِّ كلٍّ منهم — ليكون التوزيعُ متوازنًا. */
  async "task.team"(params, ctx) {
    const empId = ctx?.user?.odooEmployeeId;
    return withOdoo(
      async () => {
        const depts = await schedManagedDepts(empId, ctx?.user?.role);
        if (!depts.length) return { records: [] };
        const recs = await odoo.searchRead("hr.employee",
          [["department_id", "in", depts.map((d) => d.id)],
            ["active", "=", true]],
          ["name", "job_title", "department_id", "sharqia_open_tasks"],
          { limit: 300, order: "name" });
        return {
          records: recs.map((r) => ({
            id: r.id, name: r.name, job: r.job_title || "",
            dept: r.department_id?.[1] || "",
            openTasks: Number(r.sharqia_open_tasks || 0),
          })),
        };
      },
      async () => ({ records: [] }),
      { emptyOnError: () => ({ records: [], unavailable: true }) }
    );
  },


  /** كلُّ موظّفي الشركة — لدعوة الاجتماعات من أيِّ قسم.
   *
   *  ⚠️ لا يُقصَر على قسم الداعي: الاجتماعُ يُعقد بين الأقسام أكثرَ ممّا
   *     يُعقد داخلها — والمبيعاتُ تحتاج التصنيعَ، والجودةُ تحتاجهما.
   *  ⚠️ ولا يُرشَّح من لا بطاقةَ تواصلٍ له: الحاضرُ في تقويم أودو شريكٌ
   *     (res.partner)، ومن لا بطاقةَ له لا يُدعى — وهم اليوم صفر.
   */
  async "schedule.people"(params, ctx) {
    const empId = ctx?.user?.odooEmployeeId;
    return withOdoo(
      async () => {
        const q = String(params.q || "").trim();
        // ⚠️ حساباتُ النظام والفروع تُستبعد: هي موظّفون في أودو وليست
        //    أشخاصًا، وكانت تُدعى إلى الاجتماعات وتُسنَد إليها المهامّ.
        //    والعلَمُ على بطاقة الموظف تضعه الموارد البشرية بيدها.
        const dom = [["active", "=", true], ["work_contact_id", "!=", false],
          ["sharqia_hide_in_lists", "=", false]];
        if (q) dom.push(["name", "ilike", q]);
        const dept = Number(params.departmentId || 0);
        if (dept) dom.push(["department_id", "=", dept]);
        const recs = await odoo.searchRead("hr.employee", dom,
          ["name", "job_title", "department_id"],
          { limit: 400, order: "department_id, name" });
        // ⚠️ والاسمُ المكرّرُ مرّةً واحدة: في البطاقات سجلّانِ لاسمٍ واحدٍ
        //    (ازدواجٌ في بيانات الموارد البشرية)، فيظهر في القائمة
        //    مرّتين ولا يُعرف أيُّهما. يُبقى الذي له قسمٌ منهما.
        const seen = new Map();
        for (const r of recs) {
          const key = String(r.name || "").trim();
          const old = seen.get(key);
          if (!old || (!old.department_id && r.department_id)) seen.set(key, r);
        }
        return {
          me: Number(empId) || 0,
          records: [...seen.values()].map((r) => ({
            id: r.id, name: r.name, job: r.job_title || "",
            dept: r.department_id?.[1] || "— بلا قسم —",
            deptId: r.department_id?.[0] || 0,
          })),
        };
      },
      async () => ({ records: [], me: 0 }),
      { emptyOnError: () => ({ records: [], me: 0, unavailable: true }) }
    );
  },

  /** أقسامُ الشركة — لإرسال مهمّةٍ إلى قسمٍ غيرِ قسمك.
   *
   *  ⚠️ ويُرسَل اسمُ مديرِ كلِّ قسمٍ معه: المرسِلُ يحتاج أن يعرف إلى مَن
   *     تصل، وقسمان من ستّةٍ بلا مديرٍ اليوم — فيُقال له صراحةً «بلا
   *     مدير: تصل الإدارةَ» بدل أن يُرسل ويظنّ أنّ أحدًا يتابعها.
   */
  async "schedule.depts"(params, ctx) {
    const empId = ctx?.user?.odooEmployeeId;
    return withOdoo(
      async () => {
        const managed = (await schedManagedDepts(empId, ctx?.user?.role))
          .map((d) => d.id);
        const mine = await schedEmpDept(empId);
        const recs = await odoo.searchRead("hr.department", [],
          ["name", "manager_id"], { limit: 100, order: "name" });
        // ⚠️ ويُعدُّ مديرو النظام: وارِدُ قسمٍ بلا مديرٍ يؤول إليهم، فإن
        //    لم يكن في البوابة واحدٌ منهم (وهو حالُها اليوم: صفر) فلا
        //    يصل الطلبُ إلى أحد. ويُقال ذلك للمرسِل صراحةً — فقولُ
        //    «يُشعَر مديرو النظام» حينئذٍ كذبٌ عليه.
        const admins = await odoo.execKw("sharqia.portal.user", "search_count",
          [[["role", "=", "admin"], ["status", "=", "active"]]]);
        return {
          mine: mine || 0,
          admins: Number(admins) || 0,
          records: recs.map((r) => ({
            id: r.id,
            name: r.name,
            manager: r.manager_id ? r.manager_id[1] : "",
            managed: managed.includes(r.id),
          })),
        };
      },
      async () => ({ records: [], mine: 0, admins: 0 }),
      { emptyOnError: () => ({ records: [], mine: 0, admins: 0, unavailable: true }) }
    );
  },
  /** إنشاءُ مهمّة — لنفسك، أو لفريقك إن كنتَ مديرَه، أو إلى قسمٍ آخر. */
  async "task.create"(params, ctx) {
    const empId = ctx?.user?.odooEmployeeId;
    return withOdoo(
      async () => {
        const name = String(params.name || "").trim();
        if (!name) throw new Error("اكتب عنوانَ المهمّة");
        // ⚠️ الموعدُ والأولويّةُ إجباريّان بطلب الإدارة: مهمّةٌ بلا موعدٍ
        //    لا تدخل جدولَ أحدٍ ولا تتأخّر أبدًا، وبلا أولويّةٍ لا يُعرف
        //    ما يُقدَّم على ما. والوقتُ في الموعد اختياريّ.
        const deadline = String(params.deadline || "").trim();
        if (!deadline) throw new Error("حدّد تاريخَ التسليم");
        const prio = ["0", "1", "2"].includes(String(params.priority))
          ? String(params.priority) : "";
        if (!prio) throw new Error("اختر الأولوية");
        // ⚠️ ولا موعدَ في الماضي: مهمّةٌ تُنشأ متأخّرةً من ساعتها خطأُ
        //    إدخالٍ لا نيّةُ أحد — ويُقاس باليوم بتوقيت الرياض لا UTC.
        if (riyadhDay(deadline) < riyadhDay())
          throw new Error("تاريخُ التسليم في الماضي — اختر اليومَ أو بعده");
        const depts = await schedManagedDepts(empId, ctx?.user?.role);
        const want = Number(params.departmentId || 0);
        const managed = want ? depts.some((d) => d.id === want) : false;

        // ثلاثةُ مقاصدَ لا اثنان:
        //  · لنفسي — في قسمي، مسنَدةً إليّ.
        //  · لفريقي — قسمٌ أُديره، فأُسندها لمن أختار أو أتركها مسوّدةً
        //    في وارِدي.
        //  · إلى قسمٍ آخر — تنزل وارِدَ ذلك القسم بلا مسنَدٍ إليه،
        //    ويُشعَر مديرُه فيوزّعها. ⚠️ ولا تُسنَد على موظّفٍ بعينه من
        //    خارج قسمه: حِملُ الرجلِ يعرفه مديرُه، ومن أسند مباشرةً أسند
        //    على من لا يدري ما عليه — فيصير الوارِدُ بابَ الأقسام بعضِها
        //    على بعض، لا طريقًا جانبيًّا إلى أفرادها.
        let deptId;
        let targets;
        let requester = false;
        if (want && !managed) {
          deptId = want;
          requester = Number(empId) || false;
          if (!requester)
            throw new Error("بطاقتُك غيرُ مربوطةٍ بموظّفٍ في أودو — راجع الموارد البشرية");
          // ⚠️ مديرُ القسم يُسند مباشرةً على اسمٍ في قسمٍ آخر (بقرار
          //    الإدارة)، وغيرُه يُرسل إلى الوارد فيوزّعه مديرُ ذلك القسم.
          //    وبلا اسمٍ تنزل الوارِدَ من المدير أيضًا.
          const pick = Array.isArray(params.employeeIds)
            ? [...new Set(params.employeeIds.map(Number).filter(Boolean))] : [];
          if (pick.length && !depts.length)
            throw new Error("الإسنادُ على موظّفٍ بعينه لمديري الأقسام."
              + " أرسلها إلى القسم فيوزّعها مديرُه.");
          if (pick.length) {
            const okEmp = await odoo.searchRead("hr.employee",
              [["id", "in", pick], ["department_id", "=", want]], ["id"],
              { limit: pick.length });
            if (okEmp.length !== pick.length)
              throw new Error("أحدُ المختارين ليس من هذا القسم");
          }
          targets = pick.length ? pick : [0];
        } else if (managed || (depts.length && !want)) {
          deptId = managed ? want : depts[0].id;
          // ⚠️ عدّةُ موظّفين = مهمّةٌ لكلِّ واحد، لا مهمّةٌ واحدةٌ يتقاسمونها:
          //    النسبةُ والمراجعةُ والاعتمادُ كلُّها لشخصٍ بعينه، ولو جُمعوا
          //    على سجلٍّ واحدٍ لما عُرف مَن أنجز ومَن تأخّر، ولا استطاع
          //    المديرُ أن يعتمد عملَ أحدهم ويردَّ عملَ الآخر.
          const many = Array.isArray(params.employeeIds)
            ? [...new Set(params.employeeIds.map(Number).filter(Boolean))] : [];
          // ⚠️ وبلا اختيارِ اسمٍ تصير لك أنت لا مسوّدةً في الوارد: من
          //    كتب مهمّةً ولم يُسنِدها فهي مهمّتُه — وهذا ما طلبته
          //    الإدارة. («قسمٌ آخر» بلا اسمٍ تبقى على الوارد، فهناك
          //    يوزّعها مديرُ ذلك القسم.)
          targets = many.length ? many
            : [Number(params.employeeId || 0) || Number(empId) || 0];
          // ⚠️ ويُتحقَّق أنّ المختارين من ذلك القسم فعلًا: الأرقامُ تأتي
          //    من الواجهة، ولولا الفحصُ لأسند مديرٌ مهمّةً على موظّفٍ في
          //    قسمٍ لا يُديره بتبديل رقمٍ في الطلب.
          const real = targets.filter(Boolean);
          if (real.length) {
            const ok = await odoo.searchRead("hr.employee",
              [["id", "in", real], ["department_id", "=", deptId]], ["id"],
              { limit: real.length });
            if (ok.length !== real.length)
              throw new Error("أحدُ المختارين ليس من هذا القسم");
          }
        } else {
          deptId = await schedEmpDept(empId);
          if (!deptId)
            throw new Error("لا قسمَ في بطاقتك — راجع الموارد البشرية");
          // ⚠️ واختيارٌ يسقط في صمتٍ أسوأُ من رفضٍ صريح. من دورُه في
          //    البوابة «مدير» ولم يُربَط بقسمٍ في أودو (hr.department.
          //    manager_id) يصل إلى هنا: فكان يختار موظّفًا من فريقه،
          //    فتُهمَل employeeIds وتُنشأ المهمّةُ **له هو**، والشاشةُ
          //    تقول «أُسندت». ظهر في فحصٍ حيّ: أُسندت لمديرها لا لمن
          //    اختاره. فصار يُردّ ويُسمّى السبب.
          const pick = Array.isArray(params.employeeIds)
            ? params.employeeIds.map(Number).filter(Boolean) : [];
          if (pick.some((x) => x !== Number(empId)))
            throw new Error("الإسنادُ على غيرك لمديري الأقسام، وحسابُك غيرُ "
              + "مربوطٍ بإدارة قسمٍ في أودو. أرسلها إلى القسم فيوزّعها مديرُه، "
              + "أو راجع الموارد البشرية لربط إدارتك بالقسم.");
          // ولا يكتب لغيره ولو أرسل رقمًا آخر
          targets = [Number(empId)];
        }

        const projectId = await schedProjectOf(deptId);
        const stages = await schedStages();
        const base = {
          name,
          project_id: projectId,
          // تُنشأ في «الوارد» دائمًا؛ فإن كان لها مسنَدٌ إليه نقلها
          // الموديلُ إلى «جديدة» وأشعره — المنطقُ هناك لا هنا، فالإنشاءُ
          // يجري أيضًا من شاشة أودو.
          stage_id: stages.inbox,
          description: params.description || "",
          date_deadline: deadline,
          sharqia_priority: prio,
          // ونجمةُ أودو تتبع الأولويّة، فيبقى فرزُها القياسيُّ عاملًا
          priority: prio === "0" ? "0" : "1",
          ...(params.planStart
            ? { sharqia_plan_start: params.planStart,
              sharqia_plan_stop: params.planStop || false }
            : {}),
        };
        // حارسٌ صامتٌ للفحص على القاعدة الحيّة — انظر hush أعلاه.
        const kw = hush(ctx);
        const me = Number(empId) || 0;
        const ids = [];
        for (const who of targets) {
          const vals = who ? { ...base, sharqia_assignee_id: who } : { ...base };
          // ⚠️ ويُسجَّل الطالبُ في كلِّ ما سلّمتَه لغيرك، لا في العابر بين
          //    الأقسام وحدَه: المديرُ يُسند لفريقه ثمّ لا يجدها في «مهامي»
          //    لأنّها ليست عليه — فيفتح «قسمي» يبحث عمّا أسنده بين مهامِّ
          //    القسم كلِّها. وبهذا تعود إليه تحت «أرسلتُها».
          // ⚠️ ومسوّدةُ المدير في وارِدِ قسمه ليست تسليمًا: لا طالبَ لها،
          //    وإلّا عُدّت عليه مرّتين — في «قسمي» وفي «أرسلتُها».
          if (me && (requester || (who && who !== me))) {
            vals.sharqia_requester_id = me;
          }
          ids.push(await odoo.execKw("project.task", "create", [vals], kw));
        }
        return { ok: true, ids, count: ids.length,
          toInbox: !!requester && !targets.some(Boolean) };
      },
      async () => ({ ok: false }),
      { forceLiveErrors: true }
    );
  },

  /** إسنادُ مهمّةٍ من «الوارد» أو إعادةُ إسنادها. */
  async "task.assign"(params, ctx) {
    const empId = ctx?.user?.odooEmployeeId;
    return withOdoo(
      async () => {
        const id = Number(params.id);
        // ⚠️ ومن أنشأ المهمّةَ يُعيد إسنادَها كمديرِ القسم: هو صاحبُ
        //    الطلب، فإن اعتذر من أُسندت إليه أو تبدّل العملُ فالتحويلُ
        //    بيده — ولولا ذلك ألغاها وأنشأ غيرَها فضاع سجلُّها.
        const { task, manages } = await schedTaskVisible(
          id, empId, ctx?.user?.role);
        const owner = task.sharqia_requester_id
          ? task.sharqia_requester_id[0] === Number(empId) : manages;
        if (!owner && !manages)
          throw new Error("إعادةُ الإسناد لمن أنشأ المهمّة أو مديرِ قسمها");
        const toEmp = Number(params.employeeId || 0);
        if (!toEmp) throw new Error("اختر الموظّف");
        await odoo.execKw("project.task", "write", [[task.id], {
          sharqia_assignee_id: toEmp,
        }], hush(ctx));
        return { ok: true };
      },
      async () => ({ ok: false }),
      { forceLiveErrors: true }
    );
  },

  /** نقلُ الموظّف لمهمّته داخل ما يُسمح به. */
  async "task.move"(params, ctx) {
    const empId = ctx?.user?.odooEmployeeId;
    return withOdoo(
      async () => {
        const id = Number(params.id);
        const [task] = await odoo.searchRead("project.task",
          [["id", "=", id], ["sharqia_assignee_id", "=", empId]], ["id"], { limit: 1 });
        if (!task) throw new Error("ليست من مهامّك");
        const map = {
          received: "sharqia_portal.task_stage_received",
          doing: "sharqia_portal.task_stage_doing",
          review: "sharqia_portal.task_stage_review",
        };
        const xmlid = map[String(params.to || "")];
        if (!xmlid) throw new Error("مرحلةٌ غير مسموحة");
        await odoo.execKw("project.task", "action_sharqia_move",
          [[id], xmlid], hush(ctx));
        return { ok: true };
      },
      async () => ({ ok: false }),
      { forceLiveErrors: true }
    );
  },


  /** إلغاءُ المهمّة — لمن أنشأها، بسببٍ يصل المسنَدَ إليه. */
  async "task.cancel"(params, ctx) {
    const empId = ctx?.user?.odooEmployeeId;
    return withOdoo(
      async () => {
        const { task } = await schedTaskVisible(
          params.id, empId, ctx?.user?.role);
        const why = String(params.reason || "").trim();
        if (!why) throw new Error("اكتب سببَ الإلغاء");
        await odoo.execKw("project.task", "action_sharqia_cancel",
          [[task.id], why], hush(ctx));
        return { ok: true };
      },
      async () => ({ ok: false }),
      { forceLiveErrors: true }
    );
  },
  /** اعتمادُ المهمّة أو إرجاعُها بتعليق — للمدير. */
  async "task.decide"(params, ctx) {
    const empId = ctx?.user?.odooEmployeeId;
    return withOdoo(
      async () => {
        const id = Number(params.id);
        // ⚠️ الاعتمادُ والإرجاعُ **لمن أنشأ المهمّة** لا لمدير القسم:
        //    كان يُطلب هنا مديرًا، فلمّا صار المنشئُ هو من يعتمد رُدَّ
        //    بـ«ليست من مهامّ قسمك» — والقاعدةُ في الموديل تحرس أيضًا.
        const { task } = await schedTaskVisible(id, empId, ctx?.user?.role);
        if (params.approve) {
          await odoo.execKw("project.task", "action_sharqia_approve",
            [[task.id]], hush(ctx));
          return { ok: true, state: "approved" };
        }
        const note = String(params.note || "").trim();
        if (!note) throw new Error("اكتب سببَ الإرجاع");
        await odoo.execKw("project.task", "action_sharqia_return",
          [[task.id], note], hush(ctx));
        return { ok: true, state: "returned" };
      },
      async () => ({ ok: false }),
      { forceLiveErrors: true }
    );
  },

  // ══════════════════════════════════════════════════════════════════
  //  جدولي — الاجتماعات
  // ══════════════════════════════════════════════════════════════════

  /** اجتماعاتي القادمة، ومعها ردّي على كلٍّ منها. */
  async "meeting.mine"(params, ctx) {
    const empId = ctx?.user?.odooEmployeeId;
    return withOdoo(
      async () => {
        const pid = await schedPartnerOf(empId);
        if (!pid) return { records: [] };
        // ⚠️ مدًى يُطلب أو «ما لم ينتهِ بعد»: القائمةُ بلا فلترٍ تعرض
        //    اجتماعاتِ سنةٍ كاملةٍ على من يبحث عن اجتماع الغد.
        const from = String(params.from || "").slice(0, 10);
        const to = String(params.to || "").slice(0, 10);
        const dom = [["partner_ids", "in", [pid]]];
        if (/^\d{4}-\d{2}-\d{2}$/.test(from)) {
          dom.push(["stop", ">=", from + " 00:00:00"]);
        } else {
          dom.push(["stop", ">=", params.past ? "1970-01-01 00:00:00"
            : new Date(Date.now() - 36e5).toISOString()
              .slice(0, 19).replace("T", " ")]);
        }
        if (/^\d{4}-\d{2}-\d{2}$/.test(to)) {
          dom.push(["start", "<=", to + " 23:59:59"]);
        }
        const recs = await odoo.searchRead("calendar.event", dom,
          ["name", "start", "stop", "allday", "location", "description",
            "videocall_location", "sharqia_mode", "user_id", "partner_ids",
            "sharqia_organizer_id"],
          { limit: 200, order: "start asc" });
        if (!recs.length) return { records: [] };
        const kept = await schedNotLeaves(recs);
        if (!kept.length) return { records: [] };
        const atts = await odoo.searchRead("calendar.attendee",
          [["event_id", "in", kept.map((r) => r.id)]],
          ["event_id", "partner_id", "state"], { limit: 600 });
        // ⚠️ اسمُ الحاضر من بطاقة الموظف لا من بطاقة التواصل: الأخيرةُ
        //    اسمُها بريدٌ أو جوّالٌ عند كثيرين، فكان يُقرأ في قائمة
        //    الحضور رقمُ هاتفٍ بدل اسم صاحبه.
        const names = await schedEmpNames(
          atts.map((a) => a.partner_id?.[0]).filter(Boolean));
        const mine = new Map();
        const people = new Map();
        for (const a of atts) {
          const ev = a.event_id?.[0];
          const p = a.partner_id?.[0];
          if (p === pid) mine.set(ev, a.state);
          if (!people.has(ev)) people.set(ev, []);
          people.get(ev).push({
            name: names.get(p) || a.partner_id?.[1] || "—",
            state: a.state,
          });
        }
        recs.length = 0;
        recs.push(...kept);
        return {
          records: recs.map((r) => ({
            id: r.id,
            title: r.name,
            start: r.start, stop: r.stop, allday: !!r.allday,
            mode: r.sharqia_mode || "onsite",
            place: r.location || "",
            link: r.videocall_location || "",
            // ⚠️ ويُقطع ذيلُ أودو: يُلحق بالوصف سطرًا «تم تنظيمه من
            //    قِبَل …» فيه اسمُ حسابِ الخدمة وبريدُه وجوّالُه — فكان
            //    المدعوُّ يقرأ في وصف الاجتماع رقمَ هاتفٍ لا يعرفه.
            note: schedMeetNote(r.description),
            // ⚠️ المنظِّمُ من حقل الموظّف: user_id حسابُ الخدمة في كلِّ
            //    ما يُحجز من التطبيق، فكان يُقرأ اسمًا لا يعرفه أحد.
            // ⚠️ المنظِّمُ من بطاقة الموظف: user_id حسابُ الخدمة، واسمُه
            //    عند بعضهم بريدٌ أو رقم — فيُقرأ في الكرت ما ليس اسمًا.
            organizer: r.sharqia_organizer_id?.[1] || "",
            organizerId: r.sharqia_organizer_id?.[0] || 0,
            mineOrganizer: (r.sharqia_organizer_id?.[0] || 0) === Number(empId),
            myState: mine.get(r.id) || "needsAction",
            attendees: people.get(r.id) || [],
          })),
        };
      },
      async () => ({ records: [] }),
      { emptyOnError: () => ({ records: [], unavailable: true }) }
    );
  },


  /** ما هو محجوزٌ على الحاضرين في يومٍ أو مدًى — ومن يتعارض مع ماذا.
   *
   *  ⚠️ يُسأل أودو عن تقويم كلِّ مدعوٍّ لا عن تقويمي وحدي: من يحجز لا
   *     يرى جداولَ غيره، فيختار وقتًا يعتذر عنه نصفُهم.
   *  ⚠️ والتعارضُ يُسمّى: من، ومع أيِّ اجتماع، وفي أيِّ وقت — ورسالةُ
   *     «الوقتُ مشغول» وحدَها تترك الحاجزَ يُجرّب الأوقاتَ واحدًا واحدًا.
   */
  async "meeting.busy"(params, ctx) {
    const empId = ctx?.user?.odooEmployeeId;
    return withOdoo(
      async () => {
        const ids = [...new Set([
          ...(Array.isArray(params.employeeIds) ? params.employeeIds : [])
            .map(Number).filter(Boolean),
          Number(empId) || 0,
        ].filter(Boolean))];
        if (!ids.length) return { records: [] };
        const day = String(params.day || "").slice(0, 10);
        const from = params.start || (day ? day + " 00:00:00" : "");
        const to = params.stop || (day ? day + " 23:59:59" : "");
        if (!from || !to) throw new Error("حدّد اليومَ أو الوقت");
        return { records: await schedBusy(ids, from, to) };
      },
      async () => ({ records: [] }),
      { emptyOnError: () => ({ records: [], unavailable: true }) }
    );
  },
  /** الأوقاتُ التي يفرغ فيها الحاضرون كلُّهم. */
  async "meeting.slots"(params, ctx) {
    const empId = ctx?.user?.odooEmployeeId;
    return withOdoo(
      async () => {
        const ids = [...new Set([
          ...(Array.isArray(params.employeeIds) ? params.employeeIds : [])
            .map(Number).filter(Boolean),
          Number(empId) || 0,
        ].filter(Boolean))];
        if (ids.length < 2) throw new Error("اختر من تجتمع بهم");
        const slots = await odoo.execKw("calendar.event",
          "sharqia_free_slots",
          [ids, params.from, params.to,
            Number(params.minutes || 30), 30, 40]);
        return { slots: slots || [] };
      },
      async () => ({ slots: [] }),
      { forceLiveErrors: true }
    );
  },

  /** حجزُ اجتماع — حضوريٍّ أو أونلاين برابط أودو. */
  async "meeting.create"(params, ctx) {
    const empId = ctx?.user?.odooEmployeeId;
    return withOdoo(
      async () => {
        const title = String(params.title || "").trim();
        if (!title) throw new Error("اكتب موضوعَ الاجتماع");
        if (!params.start || !params.stop) throw new Error("حدّد الوقت");
        // ⚠️ ولا اجتماعَ في الماضي: حجزٌ مضى موعدُه لا يحضره أحد.
        if (new Date(String(params.start).replace(" ", "T") + "Z")
          < new Date(Date.now() - 5 * 60e3))
          throw new Error("الموعدُ في الماضي — اختر وقتًا قادمًا");
        if (String(params.stop) <= String(params.start))
          throw new Error("النهايةُ قبل البداية");
        const ids = [...new Set([
          ...(Array.isArray(params.employeeIds) ? params.employeeIds : [])
            .map(Number).filter(Boolean),
          Number(empId) || 0,
        ].filter(Boolean))];
        const partners = [];
        for (const id of ids) {
          const p = await schedPartnerOf(id);
          if (p) partners.push(p);
        }
        if (partners.length < 2) throw new Error("لا حاضرين لهذا الاجتماع");
        // ⚠️ ولا يُحجز على مشغول: يُسأل تقويمُ كلِّ مدعوٍّ قبل الحفظ،
        //    ويُسمّى التعارضُ باسمه — من، ومع أيِّ اجتماع، وفي أيِّ وقت.
        //    ورسالةُ «الوقتُ مشغول» وحدَها تترك الحاجزَ يُجرّب عشوائيًّا.
        const clash = await schedBusy(ids, params.start, params.stop);
        if (clash.length) {
          const seen = new Set();
          const lines = [];
          for (const c of clash) {
            const key = c.who + "|" + c.eventId;
            if (seen.has(key)) continue;
            seen.add(key);
            lines.push(`${c.who}: «${c.title}» ${fmtOdooRiyadh(c.start)}`
              + ` – ${fmtOdooRiyadh(c.stop, true)}`);
          }
          throw new Error("تعارضٌ في المواعيد — " + lines.join(" · "));
        }
        const online = String(params.mode || "onsite") === "online";
        const link = String(params.link || "").trim();
        const vals = {
          name: title,
          start: params.start, stop: params.stop,
          duration: 0,
          allday: false,
          description: params.note || "",
          location: online ? "" : (params.place || ""),
          sharqia_mode: online ? "online" : "onsite",
          sharqia_from_portal: true,
          // ⚠️ المنظِّمُ موظّفٌ لا حسابَ خدمة — وإلّا قرأ المدعوُّ في
          //    إشعاره اسمًا لا يعرفه عن اجتماعٍ دعاه إليه مديرُه.
          sharqia_organizer_id: Number(empId) || false,
          partner_ids: [[6, 0, partners]],
        };
        // رابطٌ يكتبه الحاجزُ بيده يسبق رابطَ أودو المولَّد
        if (online && link) vals.videocall_location = link;
        const id = await odoo.execKw("calendar.event", "create", [vals],
          hush(ctx));
        return { ok: true, id };
      },
      async () => ({ ok: false }),
      { forceLiveErrors: true }
    );
  },


  /** تعديلُ الاجتماع — للمنظِّم وحدَه، ويُخبَر المدعوُّون.
   *
   *  ⚠️ ويُعاد فحصُ التعارض عند تغيير الوقت: الوقتُ الجديدُ قد يصطدم
   *     بما حُجز بعد الأوّل.
   */
  async "meeting.update"(params, ctx) {
    const empId = ctx?.user?.odooEmployeeId;
    return withOdoo(
      async () => {
        const id = Number(params.id);
        const [ev] = await odoo.searchRead("calendar.event",
          [["id", "=", id]],
          ["name", "start", "stop", "sharqia_organizer_id", "partner_ids",
            "sharqia_mode"], { limit: 1 });
        if (!ev) throw new Error("الاجتماع غير موجود");
        if ((ev.sharqia_organizer_id || [0])[0] !== Number(empId))
          throw new Error("يعدّله من نظّمه");
        const vals = {};
        const title = String(params.title || "").trim();
        if (title) vals.name = title;
        if (params.note !== undefined) vals.description = params.note || "";
        const online = params.mode
          ? String(params.mode) === "online"
          : ev.sharqia_mode === "online";
        if (params.mode) vals.sharqia_mode = online ? "online" : "onsite";
        if (params.place !== undefined && !online) vals.location = params.place || "";
        if (params.link !== undefined && online) {
          vals.videocall_location = params.link || "";
        }
        let timed = false;
        if (params.start && params.stop) {
          if (String(params.stop) <= String(params.start))
            throw new Error("النهايةُ قبل البداية");
          if (new Date(String(params.start).replace(" ", "T") + "Z")
            < new Date(Date.now() - 5 * 60e3))
            throw new Error("الموعدُ في الماضي — اختر وقتًا قادمًا");
          const emps = await odoo.searchRead("hr.employee",
            [["work_contact_id", "in", ev.partner_ids || []]], ["id"],
            { limit: 100 });
          const clash = (await schedBusy(emps.map((e) => e.id),
            params.start, params.stop)).filter((c) => c.eventId !== id);
          if (clash.length) {
            const seen = new Set();
            const lines = [];
            for (const c of clash) {
              const k = c.who + "|" + c.eventId;
              if (seen.has(k)) continue;
              seen.add(k);
              lines.push(`${c.who}: «${c.title}» ${fmtOdooRiyadh(c.start)}`
                + ` – ${fmtOdooRiyadh(c.stop, true)}`);
            }
            throw new Error("تعارضٌ في المواعيد — " + lines.join(" · "));
          }
          vals.start = params.start;
          vals.stop = params.stop;
          timed = true;
        }
        if (!Object.keys(vals).length) return { ok: true, nothing: true };
        // ⚠️ يُقرأ الوقتُ القديمُ قبل الكتابة: الإشعارُ يقول «القديم ←
        //    الجديد»، ولا سبيلَ إلى القديم بعد أن يُكتب فوقه.
        let was = "";
        if (timed) {
          try {
            was = await odoo.execKw("calendar.event", "sharqia_when_where",
              [[id]], hush(ctx));
          } catch (e) { was = ""; }
        }
        await odoo.execKw("calendar.event", "write", [[id], vals], hush(ctx));
        await odoo.execKw("calendar.event", "sharqia_notify_change",
          [[id], was || false], hush(ctx));
        return { ok: true, timed };
      },
      async () => ({ ok: false }),
      { forceLiveErrors: true }
    );
  },

  /** إلغاءُ الاجتماع — للمنظِّم، ويُخبَر المدعوُّون، ولا يُحذف السجلّ. */
  async "meeting.cancel"(params, ctx) {
    const empId = ctx?.user?.odooEmployeeId;
    return withOdoo(
      async () => {
        const id = Number(params.id);
        const [ev] = await odoo.searchRead("calendar.event",
          [["id", "=", id]], ["sharqia_organizer_id"], { limit: 1 });
        if (!ev) throw new Error("الاجتماع غير موجود");
        if ((ev.sharqia_organizer_id || [0])[0] !== Number(empId))
          throw new Error("يُلغيه من نظّمه");
        const why = String(params.reason || "").trim();
        if (!why) throw new Error("اكتب سببَ الإلغاء");
        await odoo.execKw("calendar.event", "sharqia_cancel",
          [[id], why], hush(ctx));
        return { ok: true };
      },
      async () => ({ ok: false }),
      { forceLiveErrors: true }
    );
  },
  /** قبولُ الدعوة أو الاعتذار. */
  async "meeting.respond"(params, ctx) {
    const empId = ctx?.user?.odooEmployeeId;
    return withOdoo(
      async () => {
        const pid = await schedPartnerOf(empId);
        if (!pid) throw new Error("لا بطاقةَ تواصلٍ لك");
        const state = await odoo.execKw("calendar.event", "sharqia_respond",
          [[Number(params.id)], pid, !!params.accept]);
        return { ok: true, state };
      },
      async () => ({ ok: false }),
      { forceLiveErrors: true }
    );
  },

  // ══════════════════════════════════════════════════════════════════
  //  تفاصيلُ المهمّة: النسبةُ والتعليقاتُ والمرفقات
  // ══════════════════════════════════════════════════════════════════

  /** مهمّةٌ واحدةٌ بتفاصيلها — لصاحبها أو لمدير قسمها. */
  async "task.one"(params, ctx) {
    const empId = ctx?.user?.odooEmployeeId;
    return withOdoo(
      async () => {
        const { task, mine, manages } = await schedTaskVisible(
          params.id, empId, ctx?.user?.role);
        const stages = await schedStages();
        const msgs = await odoo.searchRead("mail.message",
          [["model", "=", "project.task"], ["res_id", "=", task.id],
            ["message_type", "=", "comment"]],
          ["body", "author_id", "date"], { limit: 60, order: "id desc" });
        const files = await odoo.searchRead("ir.attachment",
          [["res_model", "=", "project.task"], ["res_id", "=", task.id]],
          ["name", "mimetype", "file_size", "create_date"],
          { limit: 60, order: "id desc" });
        // ⚠️ سجلُّ التقارير سطورٌ مرقومةٌ لا تعليقاتٌ منثورة: المنشئُ
        //    يقرأ «متى بلغت الستّين وبأيِّ شيء»، والتعليقاتُ تحتها
        //    للمحادثة. ولكلِّ سطرٍ مرفقاتُه.
        const reps = await odoo.searchRead("sharqia.task.report",
          [["task_id", "=", task.id]],
          ["report_date", "progress", "body", "is_final", "employee_id",
            "attachment_ids"],
          { limit: 100, order: "report_date desc, id desc" });
        const attIds = [...new Set(reps.flatMap((r) => r.attachment_ids || []))];
        const attMap = new Map();
        if (attIds.length) {
          for (const a of await odoo.searchRead("ir.attachment",
            [["id", "in", attIds]], ["name", "file_size"], { limit: 200 })) {
            attMap.set(a.id, { id: a.id, name: a.name, size: a.file_size });
          }
        }
        return {
          task: { ...schedTaskOut(task, stages), mine, manages,
            progress: Number(task.sharqia_progress || 0),
            assignee: task.sharqia_assignee_id
              ? task.sharqia_assignee_id[1] : "",
            // ⚠️ الاعتمادُ والإقفالُ لمن أنشأ المهمّة لا لمدير القسم —
            //    والقاعدةُ في موديل أودو، وهذه صورتُها للعرض فقط.
            canClose: (task.sharqia_requester_id
              ? task.sharqia_requester_id[0] === Number(empId)
              : manages) },
          reports: reps.map((r) => ({
            id: r.id,
            at: r.report_date || "",
            progress: Number(r.progress || 0),
            text: String(r.body || ""),
            final: !!r.is_final,
            who: r.employee_id ? r.employee_id[1] : "",
            files: (r.attachment_ids || [])
              .map((i) => attMap.get(i)).filter(Boolean),
          })),
          comments: msgs.map((m) => ({
            id: m.id, who: m.author_id ? m.author_id[1] : "—",
            at: m.date,
            text: schedMsgText(m.body),
          })).filter((c) => c.text),
          files: files.map((f) => ({
            id: f.id, name: f.name, size: f.file_size, at: f.create_date,
          })),
        };
      },
      async () => ({ task: null, comments: [], files: [], reports: [] }),
      { forceLiveErrors: true }
    );
  },

  /** نسبةُ الإنجاز — يكتبها صاحبُ المهمّة وحدَه. */
  async "task.progress"(params, ctx) {
    const empId = ctx?.user?.odooEmployeeId;
    return withOdoo(
      async () => {
        const { task, mine } = await schedTaskVisible(
          params.id, empId, ctx?.user?.role);
        if (!mine) throw new Error("النسبةُ يكتبها صاحبُ المهمّة");
        let p = Math.round(Number(params.percent));
        if (!Number.isFinite(p)) throw new Error("نسبةٌ غير صالحة");
        p = Math.max(0, Math.min(100, p));
        // ⚠️ النسبةُ لا تُكتب وحدَها بعد اليوم: الموديلُ يردُّ كتابتَها
        //    مباشرةً، ومصدرُها الوحيد تقريرُ متابعةٍ يقول ما أُنجز. فمن
        //    قرأ «ستّين» قرأ معها بأيِّ شيءٍ بلغها.
        const text = String(params.text || "").trim();
        if (!text) throw new Error("اكتب ما أنجزتَه مع النسبة");
        const final = !!params.final;
        if (final && p < 100)
          throw new Error("التقريرُ الختاميُّ بنسبة مئةٍ كاملة");
        // ⚠️ و«مستلمة» تمضي إلى «قيد التنفيذ» مع أوّل تقرير — ولا تُستلم
        //    المهمّةُ تلقائيًّا: الاستلامُ خبرٌ لمن أسندها، فلو أُخذ من
        //    أوّل تحديثٍ لما عرف متى قُرئت. (بطلب الإدارة بعد التجربة.)
        const stg = await schedStages();
        const cur = stg.byId.get(task.stage_id && task.stage_id[0]);
        if (cur === "received") {
          await odoo.execKw("project.task", "action_sharqia_move",
            [[task.id], "sharqia_portal.task_stage_doing"], hush(ctx));
        }
        await odoo.execKw("sharqia.task.report", "create", [{
          task_id: task.id, progress: p, body: text,
          is_final: final, employee_id: Number(empId),
        }], hush(ctx));
        if (final) {
          await odoo.execKw("project.task", "action_sharqia_move",
            [[task.id], "sharqia_portal.task_stage_review"], hush(ctx));
        }
        return { ok: true, progress: p, final };
      },
      async () => ({ ok: false }),
      { forceLiveErrors: true }
    );
  },


  /** وقتُ تنفيذ المهمّة — تاريخٌ ومن ساعةٍ إلى ساعة.
   *
   *  ⚠️ غيرُ موعد التسليم: الموعدُ آخرُ ما يُقبل، والوقتُ متى ينوي
   *     صاحبُها أن يعملها. وبه تظهر في «جدولي» في ساعتها.
   *  ⚠️ ويكتبه صاحبُ المهمّة وحدَه: هو من يعرف متى يفرغ لها.
   */
  async "task.plan"(params, ctx) {
    const empId = ctx?.user?.odooEmployeeId;
    return withOdoo(
      async () => {
        const { task, mine } = await schedTaskVisible(
          params.id, empId, ctx?.user?.role);
        if (!mine) throw new Error("تاريخَ التنفيذ يحدّده صاحبُ المهمّة");
        // ⚠️ تاريخٌ بلا ساعات: المهمّةُ ليست اجتماعًا، ومن حدّد يومًا
        //    كفاه. ويُخزَّن ظهرًا بتوقيت الرياض (٠٩:٠٠ UTC) ليقع اليومُ
        //    نفسُه في التوقيتين — ولو خُزّن منتصفَ الليل لوقع في UTC
        //    في اليوم السابق وظهر في جدولِ أمسِه.
        const day = String(params.start || "").trim().slice(0, 10);
        if (!day) {
          await odoo.execKw("project.task", "write",
            [[task.id], { sharqia_plan_start: false,
              sharqia_plan_stop: false }], hush(ctx));
          return { ok: true, cleared: true };
        }
        if (!/^\d{4}-\d{2}-\d{2}$/.test(day))
          throw new Error("تاريخٌ غير صالح");
        if (day < riyadhDay())
          throw new Error("تاريخُ التنفيذ في الماضي");
        // ⚠️ ولا يتجاوز موعدَ التسليم: من خطّط لعملها بعد تسليمها فقد
        //    خطّط لتأخّرها.
        const due = task.date_deadline ? riyadhDay(task.date_deadline) : "";
        if (due && day > due)
          throw new Error(`لا يتجاوز موعدَ التسليم (${due})`);
        const s = day + " 09:00:00";
        const e = day + " 10:00:00";
        await odoo.execKw("project.task", "write",
          [[task.id], { sharqia_plan_start: s, sharqia_plan_stop: e }],
          hush(ctx));
        return { ok: true, day };
      },
      async () => ({ ok: false }),
      { forceLiveErrors: true }
    );
  },
  /** تعليقٌ على المهمّة — يُكتب في شاتر أودو نفسِه.
   *
   *  ⚠️ واسمُ الكاتب يُكتب في متن التعليق: نداءُ البوابة يمرّ بحساب خدمةٍ
   *     واحد، فلو تُرك لنُسبت تعليقاتُ الناس كلِّها إليه.
   */
  async "task.comment"(params, ctx) {
    const empId = ctx?.user?.odooEmployeeId;
    return withOdoo(
      async () => {
        const { task } = await schedTaskVisible(
          params.id, empId, ctx?.user?.role);
        const text = String(params.text || "").trim();
        if (!text) throw new Error("اكتب التعليق");
        // ⚠️ بلا وسمِ HTML: أودو ١٩ يُفلّت الجسمَ الآتيَ عبر RPC، فالوسمُ
        //    يظهر للقارئ حروفًا لا خطًّا عريضًا — أُثبت على القاعدة الحيّة.
        // ⚠️ والكاتبُ يُنسَب إلى بطاقة تواصلِ الموظف (author_id) لا إلى
        //    الحساب الخدميّ: كان الشاترُ يُظهر «Sara» على كلِّ تعليقٍ
        //    يكتبه الناس — فيُقرأ في أودو أنّ حسابَ الربط هو المتكلّم.
        //    (وكان الاسمُ يُكتب في متن النصّ تحايلًا، فيُغني عنه هذا.)
        let author = 0;
        if (empId) {
          const [me] = await odoo.searchRead("hr.employee",
            [["id", "=", Number(empId)]], ["name", "work_contact_id"],
            { limit: 1 });
          if (me?.work_contact_id?.[0]) author = me.work_contact_id[0];
        }
        await odoo.execKw("project.task", "message_post", [[task.id]], {
          ...(author ? { author_id: author } : {}),
          body: text,
          message_type: "comment", subtype_xmlid: "mail.mt_comment",
        });
        // ⚠️ ويُشعَر الطرفُ الآخر: التعليقُ سؤالٌ غالبًا، ومن لم يُشعَر
        //    به لا يجيب — فيبقى السائلُ ينتظر ويظنّ أنّ أحدًا لا يقرأ.
        //    والقاعدةُ في الموديل لتعمل من أودو أيضًا.
        try {
          await odoo.execKw("project.task", "sharqia_notify_comment",
            [[task.id], Number(empId) || 0, text], hush(ctx));
        } catch (e) {
          console.warn("⚠️ تعذّر إشعارُ التعليق:", e.message);
        }
        return { ok: true };
      },
      async () => ({ ok: false }),
      { forceLiveErrors: true }
    );
  },

  // ══════════════════════════════════════════════════════════════════
  //  جدولي — الأسبوع: مهامٌّ تستحقّ واجتماعاتٌ تُعقد
  // ══════════════════════════════════════════════════════════════════

  /** أسبوعٌ واحد: لكلِّ يومٍ ما يستحقّ فيه وما يُعقد.
   *
   *  ⚠️ المهمّةُ تظهر في يوم استحقاقها لا في كلِّ يومٍ حتّى تنتهي: جدولٌ
   *     تتكرّر فيه المهمّةُ سبعَ مرّاتٍ لا يُقرأ. والمتأخّرةُ تُجمع في
   *     رأس الأسبوع كي لا تضيع خلفَ تاريخٍ مضى.
   */
  async "week.load"(params, ctx) {
    const empId = ctx?.user?.odooEmployeeId;
    // ⚠️ فحصُ المدى **قبل** withOdoo لا داخلَه: هذا الإجراءُ يُعيد فراغًا
    //    عند أيِّ خطأ (emptyOnError)، فكانت رسالةُ «المدى أطولُ من ثلاثة
    //    أشهر» تُبتلع ويخرج الجدولُ **فارغًا بلا بيان** — وهو ما شُكي منه.
    {
      const a = String(params.from || "").slice(0, 10);
      const b = String(params.to || "").slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(a))
        throw new Error("تاريخُ البداية غير صالح");
      if (b) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(b))
          throw new Error("تاريخُ النهاية غير صالح");
        const span = Math.round(
          (new Date(b + "T00:00:00Z") - new Date(a + "T00:00:00Z")) / 864e5) + 1;
        if (span < 1)
          throw new Error("تاريخُ النهاية قبل البداية — اعكسهما.");
        if (span > 92)
          throw new Error("أقصى مدًى ثلاثةُ أشهر — قصِّر المدى.");
      }
    }
    return withOdoo(
      async () => {
        if (!empId) return { days: [], late: [], undated: [] };
        const from = String(params.from || "").slice(0, 10);
        const d0 = new Date(from + "T00:00:00Z");
        // ⚠️ المدى يُطلب: يومٌ واحدٌ أو أسبوعٌ أو ما بين تاريخين. وكان
        //    سبعةً ثابتةً، فلا سبيلَ إلى «يومي» ولا إلى شهرٍ كامل.
        const to = String(params.to || "").slice(0, 10);
        let span = 7;
        if (/^\d{4}-\d{2}-\d{2}$/.test(to)) {
          const d1 = new Date(to + "T00:00:00Z");
          span = Math.round((d1 - d0) / 864e5) + 1;
          if (span < 1) throw new Error("تاريخُ النهاية قبل البداية");
          if (span > 92) throw new Error("المدى أطولُ من ثلاثة أشهر");
        }
        const d7 = new Date(d0.getTime() + span * 864e5);
        const iso = (d) => d.toISOString().slice(0, 10);
        const stages = await schedStages();

        // ⚠️ المهمّةُ تقع في **وقت تنفيذها** إن حدّده صاحبُها، وإلّا في
        //    يوم استحقاقها: من خطّط ليومٍ بعينه يريد أن يراها فيه، لا
        //    في آخر يومٍ يُقبل فيه التسليم.
        const tasks = await odoo.searchRead("project.task",
          [["sharqia_department_id", "!=", false],
            ["sharqia_assignee_id", "=", empId],
            "|", ["date_deadline", "!=", false],
            ["sharqia_plan_start", "!=", false]],
          ["name", "stage_id", "date_deadline", "priority",
            "sharqia_department_id", "sharqia_progress",
            "sharqia_return_note", "sharqia_assigned_on", "sharqia_priority",
      "sharqia_plan_start", "sharqia_plan_stop", "sharqia_is_late"],
          { limit: 400, order: "date_deadline" });

        const pid = await schedPartnerOf(empId);
        const evs = pid ? await odoo.searchRead("calendar.event",
          [["partner_ids", "in", [pid]],
            ["stop", ">=", iso(d0) + " 00:00:00"],
            ["start", "<=", iso(d7) + " 23:59:59"]],
          ["name", "start", "stop", "location", "videocall_location",
            "sharqia_mode", "allday"],
          { limit: 200, order: "start" }) : [];

        const dayOf = (s) => String(s || "").slice(0, 10);
        const days = [];
        for (let i = 0; i < span; i++) {
          const d = iso(new Date(d0.getTime() + i * 864e5));
          days.push({
            date: d,
            tasks: tasks
              .filter((t) => dayOf(t.sharqia_plan_start || t.date_deadline) === d)
              .map((t) => ({ ...schedTaskOut(t, stages),
                progress: Number(t.sharqia_progress || 0) })),
            meetings: evs.filter((e) => dayOf(e.start) === d)
              .map((e) => ({ id: e.id, title: e.name, start: e.start,
                stop: e.stop, allday: !!e.allday,
                mode: e.sharqia_mode || "onsite",
                place: e.location || "", link: e.videocall_location || "" })),
          });
        }
        // ⚠️ وما لا موعدَ له: المهمّةُ تظهر في يوم استحقاقها، فما أُسند
        //    بلا موعدٍ لا يومَ له — فلا يظهر في الجدول أبدًا، ويقرأ صاحبُه
        //    «فارغ» سبعَ مرّاتٍ وعليه عملٌ. فيُجمع في رأس الأسبوع كالمتأخّر.
        const undated = (await odoo.searchRead("project.task",
          [["sharqia_department_id", "!=", false],
            ["sharqia_assignee_id", "=", empId],
            ["date_deadline", "=", false]],
          ["name", "stage_id", "date_deadline", "priority",
            "sharqia_department_id", "sharqia_progress",
            "sharqia_return_note", "sharqia_assigned_on", "sharqia_priority",
      "sharqia_plan_start", "sharqia_plan_stop", "sharqia_is_late"],
          { limit: 200, order: "id desc" }))
          .filter((t) => stages.byId.get(t.stage_id && t.stage_id[0]) !== "done")
          .map((t) => ({ ...schedTaskOut(t, stages),
            progress: Number(t.sharqia_progress || 0) }));
        // المتأخّرُ: ما مضى موعدُه ولم ينتهِ — يُعرض فوق الأسبوع
        const late = tasks
          .filter((t) => dayOf(t.date_deadline) < iso(d0)
            && stages.byId.get(t.stage_id && t.stage_id[0]) !== "done")
          .map((t) => ({ ...schedTaskOut(t, stages),
            progress: Number(t.sharqia_progress || 0) }));
        return { from: iso(d0), to: iso(new Date(d7.getTime() - 864e5)),
          days, late, undated };
      },
      async () => ({ days: [], late: [], undated: [] }),
      { emptyOnError: () => ({ days: [], late: [], undated: [], unavailable: true }) }
    );
  },
};

export async function runAction(action, params = {}, ctx = {}) {
  const fn = actions[action];
  if (!fn) throw new Error(`إجراء غير معروف: ${action}`);
  return fn(params, ctx);
}

export const ACTION_NAMES = Object.keys(actions);
