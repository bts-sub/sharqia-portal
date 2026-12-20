// ===========================================================================
// workflow.js — محرّك الطلبات ومسارات الموافقة (مصدر الحقيقة في الـ backend)
//   يخزّن الطلبات في data/requests.json ويطبّق نفس منطق مسارات الواجهة:
//   CREATE / APPROVE / REJECT / COMMENT / CANCEL مع سجل تدقيق وإشعارات.
//   عند بلوغ الطلب مرحلة "done" لبعض الأنواع، يُزامَن للنتيجة إلى Odoo (hook).
// ===========================================================================
import { readAll, writeAll, insert, updateById, findById } from "./store.js";
import { touchUser } from "./homeCache.js";

// مسارات الموافقة و SLA حسب التصنيف (مطابقة للواجهة)
export const FLOW = {
  leave: { flow: ["manager", "hr", "hrm", "done"], sla: 3 },
  attend: { flow: ["manager", "hr", "hrm", "done"], sla: 3 },
  finance: { flow: ["manager", "hr", "hrm", "finance", "done"], sla: 3 },
  custody: { flow: ["manager", "it", "finance", "done"], sla: 3 },
  transfer: { flow: ["manager", "hr", "hrm", "done"], sla: 3 },
  personal: { flow: ["hr", "hrm", "done"], sla: 3 },
  letters: { flow: ["hr", "hrm", "done"], sla: 3 },
  training: { flow: ["manager", "hr", "hrm", "done"], sla: 3 },
  insurance: { flow: ["hr", "hrm", "done"], sla: 3 },
  complaint: { flow: ["hr", "hrm", "done"], sla: 3 },
  offboard: { flow: ["manager", "hr", "hrm", "done"], sla: 3 },
  general: { flow: ["manager", "hr", "hrm", "done"], sla: 3 },
};
// مسار خاص بخدمة بعينها — يتقدّم على مسار تصنيفها.
//   التصنيف وحدةٌ خشنة: «الدوام والحضور» يضمّ تصحيح بصمة تحتاجه الموارد
//   البشرية، ويضمّ استئذان ساعتين لا يعرف أثره إلا مديرٌ يرى جدول فريقه.
export const SERVICE_FLOW = {
  // تبديل التوقيع المحفوظ — تقنية المعلومات وحدها
  "تعديل التوقيع": { flow: ["it", "done"], sla: 2 },
  "مهمة عمل": { flow: ["manager", "hr", "done"], sla: 2 },
  // تعديل الراتب يرفعه المدير لموظفه — فمرحلة «المدير المباشر» تجعله يعتمد
  // طلبه بنفسه: خطوةٌ لا تراجع فيها. يبدأ من الموارد البشرية مباشرةً.
  "تعديل راتب": { flow: ["hr", "finance", "done"], sla: 3 },
  // الاسم الجديد للخدمة نفسها. القديم يبقى: طلباتٌ رُفعت به ما زالت في
  // الدورة، ولو سقط لورثت مسار تصنيفها فبدأت بالمدير من جديد.
  "زيادة راتب": { flow: ["hr", "finance", "done"], sla: 3 },
  // المكافأة صرفٌ لمرة واحدة لا تدخل الراتب الأساسي، لكن مسارها واحد:
  // مديرٌ يرفعها لموظفه، فالموارد البشرية، فالمالية تصرف.
  "مكافأة": { flow: ["hr", "finance", "done"], sla: 3 },
  // الإجازة السنوية تمرّ بالمالية: رصيدُها التزامٌ ماليّ على المنشأة.
  "إجازة سنوية": { flow: ["manager", "hr", "finance", "done"], sla: 3 },
  "استئذان بالساعات": { flow: ["manager", "done"], sla: 3 },
  "ترقية": { flow: ["manager", "done"], sla: 3 },
  // شهاداتٌ تُصدرها الموارد البشرية من ملفّ الموظف: لا رأيَ لمديره فيها ولا
  // للمالية. وهي مصنَّفة في التطبيق ضمن «الطلبات المالية» فورثت مسارها
  // (مدير ← موارد ← مالية)، فكانت تصل مدير القسم ولا شأن له بها وتقف عند
  // المالية بلا سبب. والتصنيف لا يُغيَّر — تقوم عليه شاشاتٌ أخرى — بل يُخصّ
  // كلُّ خدمةٍ بمسارها.
  "تعريف راتب": { flow: ["hr", "done"], sla: 2 },
  "تعريف بالراتب": { flow: ["hr", "done"], sla: 2 },
  "كشف راتب": { flow: ["hr", "done"], sla: 2 },
  // المخالصة: المدير يقرّ ترك العامل، والموارد البشرية تحسب المستحق وتحرّر
  // الخطاب بالمبلغ، والمالية تعتمد الصرف، ثم يقرّ العامل بالمبلغ بنفسه قبل
  // أن يعود الطلب للموارد البشرية للإغلاق.
  "مستحقات نهاية الخدمة": {
    flow: ["manager", "hr", "finance", "employee", "hr", "done"], sla: 3,
  },
  // «مخالصة» بنصّ الإدارة: العامل يطلبها، ومديره يقرّ تركه العمل، والموارد
  // البشرية تحسب المستحق، والمالية تؤكّد الصرف، ثم يوقّعها العامل بنفسه
  // فتعود إلى الموارد البشرية للإغلاق.
  "مخالصة": {
    flow: ["manager", "hr", "finance", "employee", "done"], sla: 3,
  },
};

// خدمات لا تغادر مرحلة الموارد البشرية قبل تسجيل المبلغ المستحق
const AMOUNT_REQUIRED = new Set(["مستحقات نهاية الخدمة", "مخالصة"]);

const flowOf = (cat, service) =>
  SERVICE_FLOW[String(service || "").trim()] || FLOW[cat] || FLOW.general;

const STATUS_AR = {
  submitted: "تم الإرسال", manager: "بانتظار المدير المباشر", hr: "بانتظار الموارد البشرية",
  finance: "بانتظار الإدارة المالية", it: "بانتظار تقنية المعلومات",
  employee: "بانتظار إقرار الموظف",
  approved: "تمت الموافقة", rejected: "تم الرفض", cancelled: "تم الإلغاء", done: "تم التنفيذ",
};

let SEQ = 250;
function nextId() {
  const all = readAll("requests");
  const max = all.reduce((m, r) => Math.max(m, +String(r.id).replace(/\D/g, "").slice(-5) || 0), SEQ);
  SEQ = max + 1;
  return `HR-REQ-${String(SEQ).padStart(5, "0")}`;
}

function notify(userId, notif) {
  const n = { id: Date.now() + Math.floor(Math.random() * 1000), read: false, at: new Date().toISOString(), ...notif };
  insert("notifs", { ...n, userId });
  // ⚠️ ومَن وصله إشعارٌ لا يُردّ له خزنُ إقلاعٍ أقدمُ منه: المديرُ يُشعَر
  //    بطلب موظفه، فلولا هذا ظهر الإشعارُ وبقيت «طلبات فريقي» كما كانت.
  try { touchUser(userId); } catch (e) { /* الخزنُ ليس شرطًا للإشعار */ }
  return n;
}

// أي دور يعتمد المرحلة الحالية
const roleForStage = (stage) => ({ manager: "manager", hr: "hr", finance: "finance", it: "it" }[stage] || null);

export function canActOnStage(user, req) {
  // ⚠️ و«admin_done» مغلقٌ كـ«done»: خدمةٌ إداريةٌ اعتُمدت وانتهت.
  if (!req || ["done", "admin_done", "rejected", "cancelled"].includes(req.status)) return false;
  const stage = req.flow[req.stageIndex];
  // إقرار الموظف لا ينوب عنه فيه أحد — ولا الأدمن. لو ناب عنه أحدٌ لفقد
  // الإقرارُ معناه كلَّه، وهو الغرض الوحيد من وجود هذه المرحلة.
  if (stage === "employee") return req.empId === user.id;
  if (user.role === "admin") return true;
  return roleForStage(stage) === user.role;
}

// المبلغ يصل داخل extra بأحد مرادفاته — نفس ما تقرأه odooActions.js
const amountOf = (req) => {
  const e = req.extra || {};
  const raw = e.amount ?? e.settlement ?? e.value ?? req.amount;
  const n = Number(String(raw ?? "").replace(/[^\d.-]/g, ""));
  return Number.isFinite(n) ? n : 0;
};

/** المخالصة لا تغادر الموارد البشرية بلا مبلغ.
 *
 *  المالية تعتمد صرفًا والموظف يقرّ برقم — فإن مرّ الطلب بلا مبلغ فما الذي
 *  يعتمده هذا ويقرّ به ذاك؟ الإلزام في الخادم لا في الواجهة: المسار يُقاد
 *  من هنا، والواجهة قد تُتجاوَز.
 */
function assertAmountReady(req) {
  if (!AMOUNT_REQUIRED.has(String(req.service || "").trim())) return;
  if (req.flow[req.stageIndex] !== "hr") return;
  if (!amountOf(req)) {
    throw new Error("سجّل مبلغ المستحقات قبل تحويل المخالصة إلى الإدارة المالية");
  }
}

export function createRequest({ user, payload }) {
  const category = payload.category || "general";
  const f = flowOf(category, payload.service);
  const id = nextId();
  const now = new Date().toISOString();
  const req = {
    id, service: payload.service, category,
    title: payload.title || `طلب ${payload.service}`, desc: payload.desc || "",
    empName: user.name, empId: user.id, odooEmployeeId: user.odooEmployeeId || null,
    priority: payload.priority || "عادية", confidential: !!payload.confidential,
    onBehalf: !!payload.onBehalf, requesterName: payload.onBehalf ? user.name : null,
    beneficiaryId: payload.beneficiaryId || user.id,
    flow: f.flow, stageIndex: 0, sla: f.sla, createdAt: now,
    status: f.flow[0] === "done" ? "done" : "submitted",
    comments: [], attachments: payload.attachments || [], extra: payload.extra || {},
    audit: [{ user: user.name, action: "إنشاء الطلب", from: "-", to: "تم الإرسال", at: now, note: "" }],
  };
  insert("requests", req);
  notify(user.id, { type: "request", title: "تم إنشاء الطلب بنجاح", body: `${req.title} — رقم ${req.id}`, reqId: req.id });
  return req;
}

export async function approveRequest({ user, id, note = "", onSyncToOdoo }) {
  const req = findById("requests", id);
  if (!req) throw new Error("الطلب غير موجود");
  if (!canActOnStage(user, req)) throw new Error("لا تملك صلاحية اعتماد هذه المرحلة");
  assertAmountReady(req);
  const idx = Math.min(req.stageIndex + 1, req.flow.length - 1);
  const to = req.flow[idx];
  const status = to === "done" ? "done" : to;
  const wasEmployeeAck = req.flow[req.stageIndex] === "employee";
  const updated = updateById("requests", id, (r) => ({
    ...r, stageIndex: idx, status,
    audit: [...r.audit, {
      user: user.name, action: wasEmployeeAck ? "إقرار الموظف بالمبلغ" : "موافقة",
      from: STATUS_AR[r.flow[r.stageIndex]] || "-", to: STATUS_AR[status],
      at: new Date().toISOString(), note,
    }],
  }));
  // مرحلة «إقرار الموظف» يكون فيها صاحب الطلب هو المعتمِد نفسه، فلا معنى
  // لإشعاره بأن طلبه تقدّم — يُشعَر حين يحين دوره لا حين ينتهي.
  if (to === "employee") {
    notify(updated.empId, {
      type: "approval", title: "مخالصتك بانتظار إقرارك",
      body: `${updated.title} — المبلغ: ${amountOf(updated)}`, reqId: updated.id,
    });
  } else {
    notify(updated.empId, {
      type: "approval",
      title: status === "done" ? "تم تنفيذ طلبك وإغلاقه" : "تمت الموافقة على مرحلة من طلبك",
      body: `${updated.title} — رقم ${updated.id}`, reqId: updated.id,
    });
  }
  // مزامنة النتيجة النهائية إلى Odoo عند الاكتمال (مثلاً إنشاء إجازة معتمدة)
  if (status === "done" && typeof onSyncToOdoo === "function") {
    try { updated.odooSync = await onSyncToOdoo(updated); updateById("requests", id, { odooSync: updated.odooSync }); }
    catch (e) { updateById("requests", id, { odooSyncError: e.message }); }
  }
  return updated;
}

export function rejectRequest({ user, id, note = "" }) {
  const req = findById("requests", id);
  if (!req) throw new Error("الطلب غير موجود");
  if (!canActOnStage(user, req)) throw new Error("لا تملك صلاحية رفض هذه المرحلة");
  const updated = updateById("requests", id, (r) => ({
    ...r, status: "rejected",
    audit: [...r.audit, { user: user.name, action: "رفض", from: STATUS_AR[r.flow[r.stageIndex]] || "-", to: STATUS_AR.rejected, at: new Date().toISOString(), note }],
  }));
  notify(updated.empId, { type: "approval", title: "تم رفض طلبك", body: `${updated.title} — السبب: ${note}`, reqId: updated.id });
  return updated;
}

export function commentRequest({ user, id, text }) {
  const req = findById("requests", id);
  if (!req) throw new Error("الطلب غير موجود");
  return updateById("requests", id, (r) => ({
    ...r,
    comments: [...r.comments, { by: user.name, text, at: new Date().toISOString() }],
    audit: [...r.audit, { user: user.name, action: "إضافة تعليق", from: "-", to: "-", at: new Date().toISOString(), note: text }],
  }));
}

export function cancelRequest({ user, id }) {
  const req = findById("requests", id);
  if (!req) throw new Error("الطلب غير موجود");
  if (req.empId !== user.id && user.role !== "admin") throw new Error("يمكن فقط لصاحب الطلب إلغاؤه");
  return updateById("requests", id, (r) => ({
    ...r, status: "cancelled",
    audit: [...r.audit, { user: user.name, action: "إلغاء الطلب", from: STATUS_AR[r.status] || "-", to: STATUS_AR.cancelled, at: new Date().toISOString(), note: "" }],
  }));
}

// قوائم حسب الدور: الموظف يرى طلباته؛ المعتمِد يرى ما ينتظر مرحلته؛ الأدمن/HR يرى الكل
export function listRequests(user, scope = "mine") {
  const all = readAll("requests");
  if (scope === "all" && (user.role === "admin" || user.role === "hr")) return all;
  if (scope === "inbox") return all.filter((r) => canActOnStage(user, r));
  return all.filter((r) => r.empId === user.id);
}
export const getRequest = (id) => findById("requests", id);
