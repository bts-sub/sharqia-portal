// ===========================================================================
// sales.js — واجهة تطبيق المبيعات (pos.sharqiaa-tech.net) مع Odoo
//
//   كلّه تحت /api/sales/*. الأمان ثلاث طبقات:
//     1) host-gate في server.js: نطاق pos لا يصل إلا /api/sales/*.
//     2) مفتاح X-Sales-Key يحقنه Nginx الأمامي (لا يظهر في جافاسكربت العميل).
//     3) جلسة البائع: يدخل باسمه ورمزه السرّي (أدون «تطبيق المبيعات» في أودو — sharqia_sales_app)،
//        وكل طلبٍ يحمل رمز جلسته (Bearer). الصلاحيات تُفرض في أودو نفسه (sales.app.api)،
//        وهنا فقط ما لا يمرّ بها (عروض الأسعار).
//   يعيد استخدام عميل Odoo الجاهز (اعتماد البوابة) — لا سرّ للفرونت إطلاقًا.
// ===========================================================================
import { Router } from "express";
import { searchRead, create, callButton, unlink, execKw } from "../lib/odooClient.js";
import { badRequest, forbidden, tooMany, unauthorized, upstream } from "../lib/errors.js";

const r = Router();
const KEY = (process.env.SALES_API_KEY || "").trim();
// رابط بوّابة Odoo الذي يُبنى عليه لينك عرض السعر (نفس web.base.url على السيرفر)
const ODOO_BASE = (process.env.ODOO_PORTAL_BASE || process.env.ODOO_URL || "https://test.sharqiaa-tech.net").replace(/\/+$/, "");
const APP = "sales.app.api";
const MF = "myfatoorah.payment";

const pathOf = (req) => req.originalUrl.split("?")[0];
const m2o = (v) => (Array.isArray(v) ? { id: v[0], name: v[1] } : null);
const num = (v, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d; };

// أخطاء أودو ← حالة مناسبة (الرسالة نفسها عربية للبائع)
function odooError(e) {
  const m = String((e && e.message) || "");
  if (/انتهت الجلسة/.test(m)) return Object.assign(unauthorized(m), { auth: true });
  if (/لا صلاحية/.test(m)) return forbidden(m);
  if (/sales\.app\.api|doesn't exist|does not exist/i.test(m)) return upstream("أدون «تطبيق المبيعات» غير مثبّت في أودو بعد");
  if (/Odoo|الاتصال|خادم/.test(m)) return upstream(m);
  return badRequest(m);
}
const run = (fn) => async (req, res, next) => {
  try { await fn(req, res); } catch (e) { const err = e.status ? e : odooError(e); if (err.auth) sessions.delete(req.appToken); next(err); }
};

// ── طبقة 2: مفتاح Nginx ──
r.use("/api/sales", (req, res, next) => {
  if (pathOf(req) === "/api/sales/health") return next();
  if (!KEY) return res.status(503).json({ error: "خدمة المبيعات غير مُهيّأة على الخادم (SALES_API_KEY مفقود)" });
  if ((req.get("x-sales-key") || "") !== KEY) return res.status(401).json({ error: "غير مصرّح" });
  next();
});

// ── طبقة 3: جلسة البائع ──
// ورابط الدفع الذي يصل العميل (/pay/<رمز> ← /api/sales/pay/<رمز>): عامٌّ بلا جلسة، ورمزه العشوائي هو حمايته
const PUBLIC = [/^\/api\/sales\/health$/, /^\/api\/sales\/login$/, /^\/api\/sales\/products\/\d+\/image$/,
  /^\/api\/sales\/pay\/[A-Za-z0-9_-]{16,64}$/];
const sessions = new Map();          // رمز ← {user, at}: كاش 3 دقائق كي لا يُسأل أودو مع كل طلب
// (كانت دقيقة؛ أودو على السحابة يقبل نحو طلبٍ في الثانية، وكل بائعٍ نشِط كان فحصًا كل دقيقة — 2026-12-07)
const SESSION_TTL = 180_000;
const tokenOf = (req) => String(req.get("authorization") || "").replace(/^Bearer\s+/i, "").trim();

async function sessionUser(token) {
  if (!token) return null;
  const hit = sessions.get(token);
  if (hit && Date.now() - hit.at < SESSION_TTL) return hit.user;
  const out = await execKw(APP, "app_check", [token]);
  if (!out || !out.ok) { sessions.delete(token); return null; }
  sessions.set(token, { user: out.user, at: Date.now() });
  if (sessions.size > 1000) sessions.delete(sessions.keys().next().value);
  return out.user;
}

r.use("/api/sales", async (req, res, next) => {
  const p = pathOf(req);
  if (PUBLIC.some((rx) => rx.test(p))) return next();
  try {
    const token = tokenOf(req);
    const user = await sessionUser(token);
    if (!user) return res.status(401).json({ error: "سجّل الدخول من جديد", auth: true });
    req.appUser = user;
    req.appToken = token;
    // أي تغييرٍ من هذا الجهاز يمسح قراءاته المحفوظة (عند بدء الطلب وعند انتهائه): ما يفعله البائع يراه فورًا
    if (req.method !== "GET") { forgetReads(token); res.on("finish", () => forgetReads(token)); }
    next();
  } catch (e) { next(odooError(e)); }
});

// ⚠️ قوائم الطلبات وعدّاداتها واللوحة تُطلب مع كل فتح شاشةٍ من كل جوال، وأودو على السحابة يقبل نحو طلبٍ في الثانية
//    بلا طلباتٍ متوازية: ردّ «طلبات كثيرة» (429) على البيع نفسه — 15 مرّةً رآها البائعون في ساعة (2026-12-07).
//    فتُحفظ لكل جلسة 15 ثانية (READ_TTL_MS)، والطلبات المتزامنة للقراءة نفسها طلبٌ واحد. وما يأتي من غيره (طلبٌ
//    حُوِّل إليه، عدّاد الكاشير) قد يتأخّر حتى 15 ثانية — قرار المالك.
const READ_TTL = Math.max(0, Number(process.env.SALES_READ_TTL_MS) || 15_000), READ_MAX = 1000;
const reads = new Map();             // `${رمز}|${مفتاح}` ← {at, data}
const readsPending = new Map();      // `${رمز}|${مفتاح}` ← {gen, p}
const readGen = new Map();           // رمز ← رقم إصدار يزيد مع كل تغيير: قراءةٌ بدأت قبله لا تُحفظ بعده
function forgetReads(token) {
  if (!token) return;
  readGen.set(token, (readGen.get(token) || 0) + 1);
  if (readGen.size > READ_MAX * 2) readGen.delete(readGen.keys().next().value);
  for (const k of reads.keys()) if (k.startsWith(token + "|")) reads.delete(k);
  for (const k of readsPending.keys()) if (k.startsWith(token + "|")) readsPending.delete(k);
}
function cachedRead(req, key, fn) {
  const token = req.appToken, k = token + "|" + key, gen = readGen.get(token) || 0;
  const hit = reads.get(k);
  if (hit && Date.now() - hit.at < READ_TTL) return Promise.resolve(hit.data);
  const pending = readsPending.get(k);
  if (pending && pending.gen === gen) return pending.p;
  const p = fn().then((data) => {
    if ((readGen.get(token) || 0) === gen) {
      reads.delete(k); reads.set(k, { at: Date.now(), data });
      while (reads.size > READ_MAX) reads.delete(reads.keys().next().value);
    }
    return data;
  }).finally(() => { if (readsPending.get(k)?.p === p) readsPending.delete(k); });
  readsPending.set(k, { gen, p });
  return p;
}
const perm = (name) => (req, res, next) =>
  (req.appUser && req.appUser.perms && req.appUser.perms[name]) ? next() : next(forbidden("لا صلاحية لك لهذا الإجراء"));

r.get("/api/sales/health", (req, res) => res.json({ ok: true, odooBase: ODOO_BASE }));

// ───────────────────────── الدخول ─────────────────────────
// حدٌّ لكل عنوان IP فوق قفل أودو لكل بائع: يصدّ تجريب أسماء دخولٍ كثيرة.
function hitLimited(map, key, max) {
  const now = Date.now(), win = 10 * 60_000;
  const hits = (map.get(key) || []).filter((t) => now - t < win);
  hits.push(now); map.set(key, hits);
  if (map.size > 5000) map.delete(map.keys().next().value);
  return hits.length > max;
}
const loginHits = new Map();
const loginLimited = (ip) => hitLimited(loginHits, ip, 20);

r.post("/api/sales/login", run(async (req, res) => {
  const { login, pin, device } = req.body || {};
  if (!login || !pin) throw badRequest("اكتب اسم الدخول والرمز");
  if (loginLimited(req.ip)) throw tooMany("محاولات دخول كثيرة — انتظر 10 دقائق");
  const out = await execKw(APP, "app_login", [String(login), String(pin), String(device || req.get("user-agent") || "").slice(0, 120)]);
  if (!out || !out.ok) return res.status(401).json({ error: (out && out.error) || "تعذّر الدخول" });
  sessions.set(out.token, { user: out.user, at: Date.now() });
  res.json({ token: out.token, user: out.user });
}));

// ?fresh=1: من أودو لا من الذاكرة — بعد انتقال البائع لفرعٍ آخر أو رجوعه تتغيّر نقطة بيعه
r.get("/api/sales/me", run(async (req, res) => {
  if (req.query.fresh) {
    sessions.delete(req.appToken);
    // انتهت بين الفحصين (رمزٌ جديد عُيِّن له مثلًا): 401 فيُخرجه التطبيق لشاشة الدخول — لا null يوقفه على «me.name»
    const fresh = await sessionUser(req.appToken);
    if (!fresh) return res.status(401).json({ error: "سجّل الدخول من جديد", auth: true });
    return res.json(fresh);
  }
  res.json(req.appUser);
}));

r.post("/api/sales/logout", run(async (req, res) => {
  await execKw(APP, "app_logout", [req.appToken]);
  sessions.delete(req.appToken);
  res.json({ ok: true });
}));

// «حسابي» ← تغيير الرمز السرّي: الحالي ثم الجديد. أودو يعدّ الحالي الخاطئ كالدخول الخاطئ (قفلٌ بعد 5)، ويُخرج كل
// الأجهزة ويعيد لهذا الجهاز جلسةً جديدة؛ والأجهزة الأخرى تخرج هنا خلال 3 دقائق الكاش (SESSION_TTL).
const pinHits = new Map();
r.post("/api/sales/me/pin", run(async (req, res) => {
  const { old_pin, new_pin } = req.body || {};
  if (!old_pin || !new_pin) throw badRequest("اكتب الرمز الحالي والجديد");
  if (hitLimited(pinHits, req.ip, 20)) throw tooMany("محاولاتٌ كثيرة — انتظر قليلًا");
  const out = await execKw(APP, "app_change_pin", [req.appToken, String(old_pin).slice(0, 32), String(new_pin).slice(0, 32)]);
  if (!out || !out.ok) return res.status(400).json({ error: (out && out.error) || "تعذّر تغيير الرمز" });
  sessions.delete(req.appToken);
  sessions.set(out.token, { user: req.appUser, at: Date.now() });
  res.json({ token: out.token });
}));

// ───────────────────────── المنتجات ─────────────────────────
const PRODUCT_FIELDS = ["name", "default_code", "barcode", "list_price", "qty_available", "is_storable", "uom_id"];
// أسعار شاملة الضريبة من أودو؛ وإن تعذّر: فارغة (الواجهة تعرض السعر الأساسي).
async function mfPrices(ids) {
  if (!ids.length) return {};
  try { return (await execKw(MF, "mf_app_prices", [ids])) || {}; } catch { return {}; }
}
async function productsOut(rows) {
  const incl = await mfPrices(rows.map((p) => p.id));
  return rows.map((p) => ({
    id: p.id, name: p.name, code: p.default_code || "", barcode: p.barcode || "",
    price: p.list_price, qty: p.qty_available, stock: !!p.is_storable, uom: m2o(p.uom_id)?.name || "",
    price_incl: incl[String(p.id)] ?? null,     // ما يدفعه العميل في لينك ماي فاتورة
  }));
}

r.get("/api/sales/products", run(async (req, res) => {
  const q = String(req.query.q || "").trim();
  const limit = Math.min(num(req.query.limit, 40), 100);
  const offset = Math.max(num(req.query.offset, 0), 0);
  const stock = req.query.stock === "1";            // المتوفر فقط
  const categ = num(req.query.categ, 0);            // تصنيف نقطة البيع بفروعه
  // ?scope=pos: منتجات نقطة بيع الموظف بكميات مخزونها (أودو يحدّد نقطته من جلسته)
  if (req.query.scope === "pos") {
    return res.json(await execKw(APP, "app_pos_products", [req.appToken, q, limit, offset, stock],
      categ ? { categ_id: categ } : {}));          // لا يُرسل بلا تصنيف: أودو قبل 19.0.1.4.0 لا يعرفه
  }
  const domain = [["sale_ok", "=", true], ["type", "!=", "service"]];
  if (q) domain.push("|", "|", ["name", "ilike", q], ["default_code", "ilike", q], ["barcode", "ilike", q]);
  if (stock) domain.push("|", ["is_storable", "=", false], ["qty_available", ">", 0]);   // ما لا يُتتبّع متاحٌ دائمًا
  if (categ) domain.push(["pos_categ_ids", "child_of", categ]);
  const rows = await searchRead("product.product", domain, PRODUCT_FIELDS,
    { limit, offset, order: q ? "name" : "id desc" });   // بلا بحث: الأحدث أولًا
  res.json(await productsOut(rows));
}));

// تصنيفات شريط التصفية كشاشة نقطة البيع: تصنيفات نقطة الموظف (?scope=pos) أو كلّها للعميل الخارجي
r.get("/api/sales/categories", run(async (req, res) => {
  res.json(await execKw(APP, "app_pos_categories", [req.appToken, req.query.scope === "pos" ? "pos" : false]));
}));

// منتجٌ بالباركود أو الكود (مسح كاميرا الجوال) — مطابقة تامّة
r.get("/api/sales/products/by-code/:code", run(async (req, res) => {
  const code = String(req.params.code || "").trim();
  if (!code) throw badRequest("الكود فارغ");
  if (req.query.scope === "pos") return res.json(await execKw(APP, "app_pos_product_by_code", [req.appToken, code]));
  const rows = await searchRead("product.product",
    [["sale_ok", "=", true], "|", ["barcode", "=", code], ["default_code", "=", code]], PRODUCT_FIELDS, { limit: 2 });
  if (!rows.length) return res.status(404).json({ error: `لا منتج بهذا الكود: ${code}` });
  const [p] = await productsOut([rows[0]]);
  res.json({ ...p, more: rows.length > 1 });
}));

// استعلام زرّ «باركود»: القطعة في كل فرعٍ لحظيًا — في المخزن، والمحجوز في طلبات التطبيق التي لم تُدفع، والمتاح
r.get("/api/sales/stock/:code", run(async (req, res) => {
  const code = String(req.params.code || "").trim();
  if (!code) throw badRequest("الكود فارغ");
  res.json(await execKw(APP, "app_stock_inquiry", [req.appToken, code]));
}));

// العمل في فرعٍ آخر: البائع يطلب، ومشرف فرعه الأصلي يوافق أو يرفض، والبائع يرجع (أو مشرف أحد الفرعين يُنهيه).
// كلٌّ يُرجع الحالة كاملة؛ ونقطة بيع البائع تتغيّر، فتُمسح جلسته من الذاكرة ليقرأها التطبيق من أودو.
const visitOut = (req, out) => { sessions.delete(req.appToken); return out; };
r.get("/api/sales/visits", run(async (req, res) => {
  res.json(await cachedRead(req, "visits", () => execKw(APP, "app_visit_status", [req.appToken])));
}));
r.post("/api/sales/visits", run(async (req, res) => {
  const { config_id, note } = req.body || {};
  res.json(await execKw(APP, "app_visit_request", [req.appToken, num(config_id), note ? String(note).slice(0, 500) : false]));
}));
r.post("/api/sales/visits/:id/cancel", run(async (req, res) => {
  res.json(await execKw(APP, "app_visit_cancel", [req.appToken, num(req.params.id)]));
}));
r.post("/api/sales/visits/:id/decide", run(async (req, res) => {
  const { approve, reason } = req.body || {};
  res.json(await execKw(APP, "app_visit_decide", [req.appToken, num(req.params.id), !!approve, reason ? String(reason).slice(0, 200) : false]));
}));
r.post("/api/sales/visits/end", run(async (req, res) => {
  const { visit_id } = req.body || {};
  res.json(visitOut(req, await execKw(APP, "app_visit_end", [req.appToken, num(visit_id) || false])));
}));
// «كل الفروع» لمدير الفروع: بطاقة لكل فرع (مبيعات كاشيره في الفترة، وطلباته، وموظفوه، وما ينتظره). أودو يتحقق أنه مدير
r.get("/api/sales/manager", run(async (req, res) => {
  const period = ["today", "week", "month"].includes(req.query.period) ? req.query.period : "today";
  res.json(await execKw(APP, "app_manager_overview", [req.appToken, period]));
}));
// مدير الفروع يبدّل الفرع الذي يعمل فيه بين فروعه بلا موافقة (أودو يتحقق أنه مديرٌ وأن الفرع من فروعه)
r.post("/api/sales/branch", run(async (req, res) => {
  const { config_id } = req.body || {};
  res.json(visitOut(req, await execKw(APP, "app_branch_switch", [req.appToken, num(config_id)])));
}));

// طلبات البضاعة: الموظف يطلب صنفًا لفرعه من فرعٍ آخر أو المخزن، ومدير الفروع يوافق فيُنشأ تحويلٌ مخزني. أودو يتحقق
// من الصلاحية والفروع في كل خطوة.
r.get("/api/sales/stock-requests", run(async (req, res) => {
  res.json(await execKw(APP, "app_stock_request_list", [req.appToken]));
}));
r.post("/api/sales/stock-requests", run(async (req, res) => {
  const { product_id, qty, source_location_id, note } = req.body || {};
  res.json(await execKw(APP, "app_stock_request_create", [req.appToken, num(product_id), Number(qty) || 0,
    num(source_location_id), note ? String(note).slice(0, 300) : false]));
}));
r.post("/api/sales/stock-requests/:id/cancel", run(async (req, res) => {
  res.json(await execKw(APP, "app_stock_request_cancel", [req.appToken, num(req.params.id)]));
}));
r.post("/api/sales/stock-requests/:id/decide", run(async (req, res) => {
  const { approve, reason } = req.body || {};
  res.json(await execKw(APP, "app_stock_request_decide", [req.appToken, num(req.params.id), !!approve,
    reason ? String(reason).slice(0, 200) : false]));
}));
// موافقات مدير الفروع (البضاعة والعمل في فرعٍ آخر في فروعه كلها)، وعدّادها لأيقونة التطبيق
r.get("/api/sales/approvals", run(async (req, res) => {
  res.json(await execKw(APP, "app_manager_approvals", [req.appToken]));
}));
r.get("/api/sales/approvals/count", run(async (req, res) => {
  res.json(await execKw(APP, "app_approvals_count", [req.appToken]));
}));
// مدير الفروع يشغّل صلاحيات موظفي فروعه ويقفلها (الصلاحيات وحدها؛ أودو يرفض ما سواها)
r.get("/api/sales/staff", run(async (req, res) => {
  res.json(await execKw(APP, "app_staff_list", [req.appToken]));
}));
r.post("/api/sales/staff/:id", run(async (req, res) => {
  const perms = (req.body && typeof req.body.perms === "object" && req.body.perms) || {};
  res.json(await execKw(APP, "app_staff_set", [req.appToken, num(req.params.id), perms]));
}));
// إشعارات الجوال (Web Push): مفتاح VAPID من أودو، واشتراك الجوال للموظف
r.get("/api/sales/push/key", run(async (req, res) => {
  res.json(await execKw(APP, "app_push_key", [req.appToken]));
}));
r.post("/api/sales/push/subscribe", run(async (req, res) => {
  const { endpoint, keys, device } = req.body || {};
  const k = keys && typeof keys === "object" ? { p256dh: String(keys.p256dh || ""), auth: String(keys.auth || "") } : {};
  res.json(await execKw(APP, "app_push_subscribe", [req.appToken, String(endpoint || "").slice(0, 1000), k,
    String(device || req.get("user-agent") || "").slice(0, 120)]));
}));
r.post("/api/sales/push/unsubscribe", run(async (req, res) => {
  res.json(await execKw(APP, "app_push_unsubscribe", [req.appToken, String((req.body || {}).endpoint || "").slice(0, 1000)]));
}));
r.post("/api/sales/push/test", run(async (req, res) => {
  res.json(await execKw(APP, "app_push_test", [req.appToken]));
}));
// إعدادات مدير الفروع (قواعد الشركة: العميل إجباري في الطلبات، وجواله عند إضافته). أودو يتحقق أنه مدير فروع.
// الجلسات المحفوظة هنا (60 ث) تقرأ القواعد الجديدة عند انتهائها، وأودو يفرضها فورًا.
r.post("/api/sales/settings", run(async (req, res) => {
  const rules = (req.body && typeof req.body.rules === "object" && req.body.rules) || {};
  const clean = {};
  for (const k of ["require_customer", "require_phone", "return_open", "return_approval", "return_manager_free", "staff_sale"]) {
    if (k in rules) clean[k] = !!rules[k];
  }
  // بيع الموظفين: من يبيع لهم، ونسبتا الخصم (0–100) وقسط الاستقطاع الشهري
  if ("staff_who" in rules) {
    if (!["manager", "boss", "perm"].includes(rules.staff_who)) throw badRequest("اختر من يبيع للموظفين");
    clean.staff_who = rules.staff_who;
  }
  for (const k of ["staff_cash_discount", "staff_payroll_discount", "staff_installment"]) {
    if (!(k in rules)) continue;
    const v = rules[k] === "" || rules[k] == null ? 0 : Number(rules[k]);
    if (!Number.isFinite(v) || v < 0 || (k !== "staff_installment" && v > 100)) throw badRequest("نسبة الخصم بين 0 و100، والقسط رقمٌ موجب");
    clean[k] = v;
  }
  // أيام الاسترجاع والاستبدال: أعدادٌ صحيحة موجبة، وأودو يرفض الاستبدال أقلّ من الاسترجاع
  for (const k of ["return_days", "exchange_days"]) {
    if (!(k in rules)) continue;
    const v = Number(rules[k]);
    if (!Number.isInteger(v) || v < 0 || v > 3650) throw badRequest("الأيام عددٌ صحيح من 0");
    clean[k] = v;
  }
  // حدود مبلغ الشحن: فارغٌ = صفر (بلا حدٍّ أعلى)، وأودو يرفض الأدنى فوق الأعلى
  for (const k of ["shipping_min", "shipping_max"]) {
    if (!(k in rules)) continue;
    const v = rules[k] === "" || rules[k] == null ? 0 : Number(rules[k]);
    if (!Number.isFinite(v) || v < 0) throw badRequest("حدود مبلغ الشحن أرقامٌ موجبة");
    clean[k] = v;
  }
  res.json(visitOut(req, await execKw(APP, "app_settings_set", [req.appToken, clean])));
}));

// صورة المنتج (بروكسي من Odoo — image_256). عامّة: الوسم <img> لا يحمل رمز الجلسة، وصور المنتجات
// منشورة أصلًا في المتجر.
// ⚠️ صور المنتجات من ذاكرة البوابة نصف ساعة — والمنتج بلا صورة أيضًا. كانت كل قائمة منتجات في كل جوال تسأل أودو
//    عن كل صورة (والـ404 لا يُخزَّن في الجوال): نحو 380 طلبًا في 20 دقيقة، وأودو على السحابة يقبل نحو طلبٍ في
//    الثانية فردّ «طلبات كثيرة» (429) على البيع نفسه (2026-12-07). الطلبات المتزامنة للصورة نفسها تنتظر طلبًا واحدًا.
const IMG_TTL = 30 * 60_000, IMG_MAX_BYTES = 12 * 1024 * 1024, IMG_MAX_ITEMS = 6000;
const imgCache = new Map();          // رقم المنتج ← {at, buf|null, ct}
const imgPending = new Map();        // رقم المنتج ← وعدُ طلبٍ جارٍ لأودو
let imgBytes = 0;
function imgDrop(id) {
  const h = imgCache.get(id);
  if (h) { imgBytes -= h.buf ? h.buf.length : 0; imgCache.delete(id); }
}
function imgPut(id, buf, ct) {
  imgDrop(id);
  imgCache.set(id, { at: Date.now(), buf, ct });
  imgBytes += buf ? buf.length : 0;
  while ((imgBytes > IMG_MAX_BYTES || imgCache.size > IMG_MAX_ITEMS) && imgCache.size) imgDrop(imgCache.keys().next().value);
}
async function productImage(id) {
  const hit = imgCache.get(id);
  if (hit && Date.now() - hit.at < IMG_TTL) return hit;
  if (imgPending.has(id)) return imgPending.get(id);
  const p = (async () => {
    const rows = await searchRead("product.product", [["id", "=", id]], ["image_256"]);
    const b64 = rows[0] && rows[0].image_256;
    if (!b64) { imgPut(id, null, ""); return imgCache.get(id); }
    const ct = b64.startsWith("/9j/") ? "image/jpeg"
      : b64.startsWith("R0lGOD") ? "image/gif"
      : b64.startsWith("UklGR") ? "image/webp" : "image/png";
    imgPut(id, Buffer.from(b64, "base64"), ct);
    return imgCache.get(id);
  })().finally(() => imgPending.delete(id));
  imgPending.set(id, p);
  return p;
}
r.get("/api/sales/products/:id/image", async (req, res, next) => {
  try {
    const img = await productImage(num(req.params.id));
    if (!img.buf) { res.set("Cache-Control", "public, max-age=1800"); return res.status(404).end(); }
    res.set("Content-Type", img.ct);
    res.set("Cache-Control", "public, max-age=86400");
    res.send(img.buf);
  } catch (e) { next(e); }
});

// ───────────────────────── العملاء ─────────────────────────
// أودو يقصر القائمة: الخارجي يراه بائعه فقط، والداخلي (زبون المعرض) لا يكشف عملاء بائعٍ آخر.
r.get("/api/sales/customers", run(async (req, res) => {
  const q = String(req.query.q || "").trim();
  const limit = Math.min(num(req.query.limit, 30), 100);
  const scope = req.query.scope === "internal" ? "internal" : "external";
  res.json(await execKw(APP, "app_customers", [req.appToken, q, scope, limit]));
}));

// بيانات الجواز تصل نصًّا: الصورة تُقرأ في /passport/read ولا تُحفظ.
r.post("/api/sales/customers", run(async (req, res) => {
  const { name, phone, email, city, passport_no, nationality, birthdate, passport_expiry, gender, scope } = req.body || {};
  if (!name || !String(name).trim()) throw badRequest("اسم العميل مطلوب");
  res.json(await execKw(APP, "app_create_customer", [req.appToken,
    { name, phone, email, city, passport_no, nationality, birthdate, passport_expiry, gender },
    scope === "internal" ? "internal" : "external"]));
}));

// ───────────────────────── قراءة جواز السفر ─────────────────────────
//   صورةٌ مصغّرة من جوال البائع ← أودو يقرؤها (خدمة OCR + أرقام تحقّق MRZ) ويعيد البيانات. الصورة لا تُحفظ.
//   كل قراءة تستهلك من حصّة خدمة OCR (500 يوميًا في المجانية): حدٌّ لكل بائع كي لا يستنزفها أحد.
const passportHits = new Map();
r.post("/api/sales/passport/read", perm("create_customer"), run(async (req, res) => {
  const image = String((req.body || {}).image || "");
  if (!image) throw badRequest("صوّر صفحة بيانات الجواز");
  if (image.length > 1_500_000) throw badRequest("الصورة كبيرة — أعد التصوير");
  if (hitLimited(passportHits, req.appUser.id, 30)) throw tooMany("قراءات كثيرة — انتظر قليلًا أو اكتب البيانات يدويًا");
  // ⚠️ أودو قد يسأل خدمة OCR مرّتين: مهلةٌ أطول من المعتاد وأقصر من قطع nginx عند 60 ثانية
  res.json(await execKw(APP, "app_read_passport", [req.appToken, image], {}, { timeoutMs: 55_000 }));
}));

// ───────────────────────── الشحن ─────────────────────────
r.get("/api/sales/carriers", run(async (req, res) => {
  res.json(await execKw(APP, "app_carriers", [req.appToken]));
}));
// «استلام من المعرض»: المعارض التي يختار منها البائع أين يستلم العميل
r.get("/api/sales/pickup-branches", run(async (req, res) => {
  res.json(await execKw(APP, "app_pickup_branches", [req.appToken]));
}));

// ───────────────────────── فواتير ولينكات دفع ماي فاتورة ─────────────────────────
//   الفاتورة تُنشأ في أودو بمنتجاتها (وشحنها) باسم البائع، فيصل العميلَ رابطُنا الثابت (pos…/pay/<رمز>) يحوّله
//   لصفحة ماي فاتورة بالأصناف والمبلغ. وبعد الدفع: قيد الإيراد وأمر التسليم من المخزن في أودو تلقائيًا.
//   ⚠️ ماي فاتورة لا تلغي فاتورةً ولا تغيّر مبلغها، فرابطنا هو ما يُلغى («إلغاء الفاتورة») ويفتح الفاتورة الجديدة بعد
//   «تعديل الفاتورة» — فلا يصل العميلَ لينكُ ماي فاتورة نفسه. ولينكات ما قبله (بلا رمز) تبقى لينك ماي فاتورة.
const PAY_BASE = (process.env.SALES_PAY_BASE || `https://${process.env.POS_HOST || "pos.sharqiaa-tech.net"}`).replace(/\/+$/, "");
// أودو يعطي الفاتورة رمز الرابط الثابت فقط لما نطلبه هنا (البوابة القديمة كانت ترسل لينك ماي فاتورة نفسه)؛ وأودو قبل
// 19.0.1.12.0 يتجاهل مفتاح السياق فلا ينكسر شيء
const FIXED_LINK = { context: { sales_app_fixed_link: true } };
const payUrl = (inv) => (inv && inv.pay_token ? `${PAY_BASE}/pay/${inv.pay_token}` : (inv && inv.url) || "");
function mfMessage(inv, edited) {
  const items = (inv.lines || []).map((l) => `• ${l.name} × ${l.qty} = ${Number(l.subtotal).toFixed(2)} ر.س`).join("\n");
  return `السلام عليكم ${inv.partner || ""}\n`
    + (edited ? `تم تعديل فاتورتكم من بيت العباءة الشرقية (رقم ${inv.invoice_id}):\n` : `فاتورتكم من بيت العباءة الشرقية رقم ${inv.invoice_id}:\n`)
    + `${items}\n`
    + `الإجمالي: ${Number(inv.amount).toFixed(2)} ر.س (شامل الضريبة)\n`
    + (inv.pickup ? `الاستلام من: ${inv.pickup}\n` : "")
    + `للدفع الآمن عبر ماي فاتورة (مدى، فيزا، أبل باي):\n${inv.url}`;
}
// الفاتورة للتطبيق: url رابط العميل (لا لينك ماي فاتورة)، ورسالته — «تم تعديل فاتورتكم» لما عُدّل
function linkOut(inv) {
  // fixed_link: عند العميل رابطنا الثابت (فالتعديل لا يحتاج إرسالًا جديدًا)؛ وإلا فلينك ماي فاتورة من قبله
  const out = { ...inv, url: payUrl(inv), fixed_link: !!(inv && inv.pay_token) };
  delete out.pay_token;
  out.message = mfMessage(out, !!inv.previous);
  return out;
}
// أصناف اللينك وشحنه كما يرسلها التطبيق (إنشاءً وتعديلًا)
const linkLines = (lines) => (Array.isArray(lines) ? lines : []).map((l) => ({
  product_id: num(l.product_id), qty: Math.max(1, num(l.qty, 1)),
  price_unit: l.price_unit == null || l.price_unit === "" ? null : num(l.price_unit),
}));
// طريقة الشحن إجبارية (أودو يرفض بدونها): «استلام من المعرض» بمعرضه، وغيرها بمبلغٍ يكتبه البائع
const linkShipping = (shipping) => (shipping && shipping.carrier_id
  ? { carrier_id: num(shipping.carrier_id), price: shipping.price == null || shipping.price === "" ? null : num(shipping.price),
      pickup_config_id: shipping.pickup_config_id ? num(shipping.pickup_config_id) : false }
  : null);
// «يدفع ويستلم من المعرض»: بلا لينك، رسالةٌ للعميل بالمعرض وأصنافه، ويفتح المعرض طلبه بجواله
function pickupMessage(o) {
  const items = (o.lines || []).map((l) => `• ${l.name} × ${l.qty} = ${Number(l.subtotal).toFixed(2)} ر.س`).join("\n");
  return `السلام عليكم ${(o.partner && o.partner.name) || ""}\n`
    + `طلبكم من بيت العباءة الشرقية محجوزٌ لكم في ${o.branch}، تدفعون وتستلمون هناك:\n${items}\n`
    + `الإجمالي: ${Number(o.amount).toFixed(2)} ر.س (شامل الضريبة)\n`
    + `عند الوصول أخبروا الموظف برقم جوالكم ${(o.partner && o.partner.phone) || ""}`;
}

r.post("/api/sales/mf-links", run(async (req, res) => {
  const { partner_id, lines, note, shipping } = req.body || {};
  if (!partner_id) throw badRequest("اختر العميل");
  if (!Array.isArray(lines) || !lines.length) throw badRequest("أضف منتجًا واحدًا على الأقل");
  const inv = await execKw(APP, "app_create_link",
    [req.appToken, num(partner_id), linkLines(lines), linkShipping(shipping), note ? String(note) : false], FIXED_LINK);
  res.json(linkOut(inv));
}));

// «يدفع ويستلم من المعرض» (صلاحية يفتحها مدير الفروع): الطلب يصل «الوارد» في المعرض المختار بلا لينك دفع
r.post("/api/sales/pickup-orders", run(async (req, res) => {
  const { partner_id, lines, note, config_id } = req.body || {};
  if (!partner_id) throw badRequest("اختر العميل");
  if (!config_id) throw badRequest("اختر المعرض الذي يستلم منه العميل");
  if (!Array.isArray(lines) || !lines.length) throw badRequest("أضف منتجًا واحدًا على الأقل");
  const clean = lines.map((l) => ({
    product_id: num(l.product_id), qty: Math.max(1, num(l.qty, 1)),
    price_unit: l.price_unit == null || l.price_unit === "" ? null : num(l.price_unit),
  }));
  const o = await execKw(APP, "app_pickup_order_create",
    [req.appToken, num(partner_id), clean, num(config_id), note ? String(note) : false]);
  res.json({ ...o, message: pickupMessage(o) });
}));

r.get("/api/sales/mf-links", run(async (req, res) => {
  const limit = Math.min(num(req.query.limit, 30), 100);
  res.json(await cachedRead(req, "mf-links:" + limit, () => execKw(APP, "app_list", [req.appToken, limit])));
}));

// تفاصيل الفاتورة؛ ?refresh=1 يحدّث حالة الدفع من ماي فاتورة الآن (قراءة فقط)
r.get("/api/sales/mf-links/:id", run(async (req, res) => {
  const inv = await execKw(APP, "app_get", [req.appToken, num(req.params.id), req.query.refresh === "1"]);
  res.json(linkOut(inv));
}));

// «إلغاء الفاتورة» و«تعديل الفاتورة» قبل الدفع: أودو يسأل ماي فاتورة أنها لم تُدفع أولًا. ورفضه {ok:false, error, paid}:
// 409 لما دفع العميل في الأثناء (يعيد التطبيق فتحها مدفوعة)، و400 لغيره
function linkRefused(res, out, fallback) {
  return res.status(out && out.paid ? 409 : 400).json({ error: (out && out.error) || fallback, paid: !!(out && out.paid) });
}
r.post("/api/sales/mf-links/:id/cancel", run(async (req, res) => {
  const { reason } = req.body || {};
  const out = await execKw(APP, "app_link_cancel", [req.appToken, num(req.params.id), reason ? String(reason).slice(0, 200) : false]);
  if (!out || !out.ok) return linkRefused(res, out, "تعذّر إلغاء الفاتورة");
  res.json(linkOut(out));
}));
r.post("/api/sales/mf-links/:id/edit", run(async (req, res) => {
  const { lines, note, shipping } = req.body || {};
  if (!Array.isArray(lines) || !lines.length) throw badRequest("أضف منتجًا واحدًا على الأقل");
  const out = await execKw(APP, "app_link_edit",
    [req.appToken, num(req.params.id), linkLines(lines), linkShipping(shipping), note ? String(note) : false], FIXED_LINK);
  if (!out || !out.ok) return linkRefused(res, out, "تعذّر تعديل الفاتورة");
  res.json(linkOut(out));
}));

// ───────────────────────── رابط الدفع الذي يصل العميل ─────────────────────────
//   pos…/pay/<رمز> (حاوية التطبيق تحوّله إلى هنا) ← صفحة ماي فاتورة لأحدث فاتورةٍ بالرمز، أو صفحةٌ صغيرة بحالتها:
//   أُلغيت، دُفعت، انتهت. بلا جلسة؛ والرمز 96 بت عشوائية، وحدٌّ لكل IP يصدّ التجريب. لا يُخزَّن التحويل في المتصفح:
//   الرابط نفسه يفتح الفاتورة الجديدة بعد التعديل.
const PAY_PAGE = {
  canceled: ["أُلغيت هذه الفاتورة", "لم يعد رابط الدفع صالحًا. للاستفسار تواصلوا مع البائع.",
    "This invoice has been cancelled", "This payment link is no longer valid. Please contact the seller."],
  paid: ["تم دفع هذه الفاتورة", "شكرًا لكم.", "This invoice has been paid", "Thank you."],
  expired: ["انتهت صلاحية رابط الدفع", "اطلبوا رابطًا جديدًا من البائع.",
    "This payment link has expired", "Please ask the seller for a new link."],
  unknown: ["رابط الدفع غير صحيح", "تأكّدوا من الرابط أو تواصلوا مع البائع.",
    "Invalid payment link", "Please check the link or contact the seller."],
  busy: ["محاولاتٌ كثيرة", "انتظروا قليلًا ثم افتحوا الرابط من جديد.",
    "Too many attempts", "Please wait a moment and open the link again."],
  error: ["تعذّر فتح رابط الدفع الآن", "أعيدوا المحاولة بعد قليل.",
    "We couldn't open this payment link right now", "Please try again shortly."],
};
const PAY_ICON = { paid: "✓", canceled: "✕" };
function payPage(res, code, state) {
  const [title, text, titleEn, textEn] = PAY_PAGE[state] || PAY_PAGE.unknown;
  const tone = state === "paid" ? "good" : state === "canceled" ? "bad" : "warn";
  res.status(code).type("html").send(`<!doctype html>
<html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><meta name="theme-color" content="#14121A">
<title>${title} — بيت العباءة الشرقية</title>
<style>
*{box-sizing:border-box}body{margin:0;min-height:100vh;background:#F6F3EB;color:#1C1A15;
font-family:"Segoe UI",Tahoma,"Noto Sans Arabic",system-ui,sans-serif;display:flex;flex-direction:column;align-items:center}
header{width:100%;background:#14121A;display:flex;justify-content:center;padding:18px 16px}header img{height:46px;width:auto}
main{width:min(440px,calc(100% - 32px));margin:28px 0;background:#fff;border:1px solid #ECE5D5;border-radius:18px;
padding:28px 22px;text-align:center;box-shadow:0 6px 24px rgba(20,18,26,.06)}
.mark{width:64px;height:64px;border-radius:50%;margin:0 auto 14px;display:flex;align-items:center;justify-content:center;
font-size:30px;font-weight:800}.good{background:#E2F4E9;color:#1C9A52}.bad{background:#FBE4E4;color:#D24242}
.warn{background:#FCF0DA;color:#B26E06}h1{font-size:21px;margin:0 0 8px}p{margin:0;color:#7A7262;line-height:1.7}
.en{direction:ltr;margin-top:18px;padding-top:16px;border-top:1px solid #ECE5D5}.en h2{font-size:16px;margin:0 0 6px}
</style></head><body>
<header><img src="/static/logo.png" alt="بيت العباءة الشرقية — Abaya Sharqiaa"></header>
<main><div class="mark ${tone}">${PAY_ICON[state] || "!"}</div><h1>${title}</h1><p>${text}</p>
<div class="en" lang="en"><h2>${titleEn}</h2><p>${textEn}</p></div></main>
</body></html>`);
}
// لينك ماي فاتورة وحده يُحوَّل إليه (لا تحويلٌ مفتوح لأي عنوان لو عُبث بالفاتورة في أودو)
const MF_URL = /^https:\/\/([a-z0-9-]+\.)*myfatoorah\.com\//i;
const payHits = new Map();
r.get("/api/sales/pay/:token", async (req, res) => {
  res.set({ "Cache-Control": "no-store", "X-Robots-Tag": "noindex, nofollow", "Referrer-Policy": "no-referrer" });
  const token = String(req.params.token || "");
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(token)) return payPage(res, 404, "unknown");
  if (hitLimited(payHits, req.ip, 60)) return payPage(res, 429, "busy");
  let out;
  try { out = await execKw(APP, "app_pay_resolve", [token]); } catch (e) { return payPage(res, 503, "error"); }
  const state = (out && out.state) || "unknown";
  if (state === "pay" && MF_URL.test(String(out.url || ""))) return res.redirect(302, out.url);
  return payPage(res, state === "unknown" || state === "pay" ? 404 : 200, state === "pay" ? "unknown" : state);
});

// ───────────────────────── طلبات عملاء المعرض (إلى كاشير نقطة البيع) ─────────────────────────
//   أودو يفرض كل شيء من جلسة الموظف: نقطته، وأقسام فرعه، وأصنافه هو فقط.
const orderLines = (lines) => (Array.isArray(lines) ? lines : []).map((l) => ({
  product_id: num(l.product_id), qty: Math.max(1, num(l.qty, 1)),
  price_unit: l.price_unit == null || l.price_unit === "" ? null : num(l.price_unit),
}));

r.get("/api/sales/pos-orders", run(async (req, res) => {
  const box = String(req.query.box || "open"), limit = Math.min(num(req.query.limit, 40), 100);
  res.json(await cachedRead(req, `orders:${box}:${limit}`, () => execKw(APP, "app_order_list", [req.appToken, box, limit])));
}));
r.get("/api/sales/pos-orders/counts", run(async (req, res) => {
  res.json(await cachedRead(req, "order-counts", () => execKw(APP, "app_order_counts", [req.appToken])));
}));
// سائحٌ يسترد الضريبة (Global Blue): العلامة وباركود تطبيقه، وأودو يفحص استحقاقه من جوازه
const taxFreeKw = (body, out = {}) => {
  if (body.tax_free !== undefined) out.tax_free = !!body.tax_free;
  if (body.gb_shopper_id !== undefined) out.gb_shopper_id = String(body.gb_shopper_id || "").trim().slice(0, 64);
  // بيع لموظف (أدون sharqia_sales_app_staff): الموظف وسداده، أو false لإلغائه. يُرسله التطبيق حين يكون مثبّتًا فقط
  if (body.staff !== undefined) {
    out.staff = body.staff && body.staff.employee_id
      ? { employee_id: num(body.staff.employee_id), pay: body.staff.pay === "payroll" ? "payroll" : "cash" } : false;
  }
  return out;
};
// بيع الموظفين: موظفو الموارد البشرية بالاسم أو الرقم الوظيفي، و«أرسل للموارد البشرية» سلفةً بالاستقطاع من الراتب
r.get("/api/sales/staff-employees", run(async (req, res) => {
  res.json(await execKw(APP, "app_staff_employees", [req.appToken, String(req.query.q || "").slice(0, 80)]));
}));
r.post("/api/sales/pos-orders/:id/staff-hr", run(async (req, res) => {
  res.json(await execKw(APP, "app_order_staff_hr", [req.appToken, num(req.params.id)]));
}));
// حفظ طلب المعرض (id: تعديله، وبلا id: إنشاؤه). ومع send: true هو «إرسال للكاشير» من شاشة الطلب: الحفظ والإرسال طلبٌ
// واحد لأودو (app_order_send، أودو sharqia_sales_app_pos 19.0.1.43.0)، والردّ الطلبُ كاملًا بـsent فلا يقرؤه التطبيق ثانيةً.
// كان التطبيق يحفظ ثم يرسل ثم يقرأ: ثلاث رحلاتٍ متتابعة، كلٌّ منها ينتظر دوره عند أودو (3.171.0).
// أودو أقدم: تحفظ البوابة ثم ترسل (طلبان لأودو، ورحلةٌ واحدة من الجوال)، ولا تسأله عن الدالة ثانيةً عشر دقائق.
// وبوابةٌ أقدم تتجاهل send فيرجع الطلب بلا sent، فيرسله التطبيق بنفسه كما كان.
const SEND_RETRY_MS = 10 * 60_000;
let sendMissingUntil = 0;
const sendMissing = (e) => /app_order_send\b/.test(String((e && e.message) || ""))
  && /does not exist|doesn't exist|has no attribute/i.test(String((e && e.message) || ""));
async function saveOrder(req, id) {
  const b = req.body || {};
  const { partner_id, lines, note, phone } = b;
  const save = id
    ? { method: "app_order_save", order_id: id, partner_id: partner_id === undefined ? null : (num(partner_id) || false),
        note: note === undefined ? null : String(note || ""), kw: taxFreeKw(b, phone === undefined ? {} : { phone: String(phone || "") }) }
    : { method: "app_order_create", order_id: false, partner_id: num(partner_id) || false,
        note: note ? String(note) : false, kw: taxFreeKw(b, phone ? { phone: String(phone) } : {}) };
  const args = id ? [req.appToken, id, orderLines(lines), save.partner_id, save.note]
    : [req.appToken, save.partner_id, orderLines(lines), save.note];
  if (b.send !== true) return execKw(APP, save.method, args, save.kw);
  if (Date.now() >= sendMissingUntil) {
    try {
      const o = await execKw(APP, "app_order_send", [req.appToken], {
        order_id: save.order_id, lines: orderLines(lines), partner_id: save.partner_id, note: save.note, ...save.kw });
      return { ...o, sent: true };
    } catch (e) {
      if (!sendMissing(e)) throw e;
      sendMissingUntil = Date.now() + SEND_RETRY_MS;
      console.warn("⚠️ app_order_send غير موجودة في أودو بعد — الحفظ ثم الإرسال (حدّث sharqia_sales_app_pos)");
    }
  }
  const o = await execKw(APP, save.method, args, save.kw);
  try {
    return { ...(await execKw(APP, "app_order_send_cashier", [req.appToken, o.id])), sent: true };
  } catch (e) {
    // حُفظ ولم يُرسل: يعود محفوظًا بسبب الرفض (send_error) فيعرف التطبيق رقمه، والضغطة التالية تعدّله لا تنشئ غيره
    const err = e.status ? e : odooError(e);
    if (err.auth) throw err;
    return { ...o, sent: false, send_error: err.message };
  }
}
r.post("/api/sales/pos-orders", run(async (req, res) => {
  res.json(await saveOrder(req, 0));
}));
r.get("/api/sales/customers/:id/tourist", run(async (req, res) => {
  res.json(await execKw(APP, "app_tourist_check", [req.appToken, num(req.params.id)]));
}));
r.post("/api/sales/pos-orders/:id/tax-free-form", run(async (req, res) => {
  res.json(await execKw(APP, "app_order_tax_free_form", [req.appToken, num(req.params.id), String((req.body || {}).form || "").slice(0, 64)]));
}));
// السائح يطلب استرداد الضريبة بعدما دفع عند الكاشير: تصير فاتورته فاتورة سائح بعميلها من جوازه
r.post("/api/sales/pos-orders/:id/tax-free", run(async (req, res) => {
  const b = req.body || {};
  res.json(await execKw(APP, "app_order_tax_free_after", [req.appToken, num(req.params.id), num(b.partner_id) || false,
    String(b.gb_shopper_id || "").trim().slice(0, 64)]));
}));
// عميلٌ بدأ طلبه مع زميل: يفتحه الموظف بكوده اليومي أو بجواله فينتقل إليه ويكمل عليه
r.post("/api/sales/pos-orders/claim", run(async (req, res) => {
  res.json(await execKw(APP, "app_order_claim", [req.appToken, String((req.body || {}).key || "")]));
}));
r.get("/api/sales/pos-orders/:id", run(async (req, res) => {
  res.json(await execKw(APP, "app_order_get", [req.appToken, num(req.params.id)]));
}));
// إيصال الكاشير للطلب المدفوع: HTML جاهز من أودو (موديول إيصال العباءة الشرقية) بتنسيقه وصوره
r.get("/api/sales/pos-orders/:id/receipt", run(async (req, res) => {
  res.json(await execKw(APP, "app_order_receipt", [req.appToken, num(req.params.id)]));
}));
r.put("/api/sales/pos-orders/:id", run(async (req, res) => {
  const id = num(req.params.id);
  if (!id) throw badRequest("الطلب غير صحيح");
  res.json(await saveOrder(req, id));
}));
// إجراءات الطلب: كل واحدٍ يقابل دالة في أودو تتحقّق من الصلاحية بنفسها
const ORDER_ACTIONS = { open: "app_order_open", release: "app_order_release", receive: "app_order_receive",
  cashier: "app_order_send_cashier", recall: "app_order_recall" };
r.post("/api/sales/pos-orders/:id/:action(open|release|receive|cashier|recall)", run(async (req, res) => {
  res.json(await execKw(APP, ORDER_ACTIONS[req.params.action], [req.appToken, num(req.params.id)]));
}));
r.post("/api/sales/pos-orders/:id/transfer", run(async (req, res) => {
  res.json(await execKw(APP, "app_order_transfer", [req.appToken, num(req.params.id), num((req.body || {}).pos_config_id)]));
}));
r.post("/api/sales/pos-orders/:id/cancel", run(async (req, res) => {
  const reason = String((req.body || {}).reason || "").trim();
  res.json(await execKw(APP, "app_order_cancel", [req.appToken, num(req.params.id), reason || false]));
}));

// ── المرتجع والاستبدال: فاتورة الفرع برقمها أو بباركود إيصالها، ثم طلبٌ يمرّ للكاشير كأي طلب ──
//   أودو يفرض المدة (الاسترجاع ثم الاستبدال) وما بقي من كل صنف، وفرع الموظف.
r.get("/api/sales/returns/lookup", run(async (req, res) => {
  res.json(await execKw(APP, "app_return_lookup", [req.appToken, String(req.query.key || "")]));
}));
r.post("/api/sales/returns", run(async (req, res) => {
  const { origin_id, returns, lines, note, phone } = req.body || {};
  const back = (Array.isArray(returns) ? returns : []).map((x) => ({ line_id: num(x.line_id), qty: Math.floor(num(x.qty)) }))
    .filter((x) => x.line_id && x.qty > 0);
  res.json(await execKw(APP, "app_return_create", [req.appToken, num(origin_id), back, orderLines(lines), note ? String(note) : false],
    phone ? { phone: String(phone) } : {}));
}));
// فاتورةٌ خارج مدتها: البائع يطلب موافقة مدير الفروع (استرجاعًا أو استبدالًا)، والمدير يقرّر من «الموافقات»
r.post("/api/sales/returns/request", run(async (req, res) => {
  const { origin_id, kind, reason } = req.body || {};
  if (kind !== "return" && kind !== "exchange") throw badRequest("اختر: استرجاع أو استبدال");
  res.json(await execKw(APP, "app_return_request", [req.appToken, num(origin_id), kind, reason ? String(reason).slice(0, 200) : false]));
}));
r.post("/api/sales/return-requests/:id/decide", run(async (req, res) => {
  const { approve, reason } = req.body || {};
  res.json(await execKw(APP, "app_return_request_decide", [req.appToken, num(req.params.id), !!approve,
    reason ? String(reason).slice(0, 200) : false]));
}));

// ───────────────────────── التفصيل والتعديل (طلبية خاصة / تقصير وتعديل) ─────────────────────────
//   الفرع يفتح الطلب (المقاسات على الكروكي، والعربون للكاشير) ويسلّمه، والمصنع يستلمه ويجهّزه. أودو يفرض من يرى ماذا
//   ومن يفعل ماذا (sharqia_sales_app_tailor)، والمصنع لا يصله سعر.
const TAILOR_ACTIONS = "factory_receive|factory_ready|branch_receive|deliver|deposit_send|cancel";
function tailorVals(b) {
  const s = (v, n = 300) => (v == null ? "" : String(v)).slice(0, n);
  const measures = {};
  Object.entries(b.measures && typeof b.measures === "object" ? b.measures : {}).forEach(([k, v]) => {
    if (/^[a-z_]{3,20}$/.test(k)) measures[k] = num(v);
  });
  const ship = b.ship && typeof b.ship === "object" ? b.ship : {};
  return {
    kind: s(b.kind, 10), partner_id: num(b.partner_id) || false, phone: s(b.phone, 40),
    product_id: num(b.product_id) || false, color_code: s(b.color_code, 40), with_scarf: !!b.with_scarf,
    note: s(b.note), origin_id: num(b.origin_id) || false, abaya: s(b.abaya, 120),
    merge_order_id: num(b.merge_order_id) || false,
    service_ids: (Array.isArray(b.service_ids) ? b.service_ids : []).map((x) => num(x)).filter(Boolean).slice(0, 20),
    measures, due_date: s(b.due_date, 10), due_time: s(b.due_time, 5), delivery: b.delivery === "ship" ? "ship" : "branch",
    // فرع الاستلام (من فروع المدينة ومكة) أو شركة الشحن من شركات التطبيق
    pickup_config_id: num(b.pickup_config_id) || false, carrier_id: num(b.carrier_id) || false,
    ship: { country: s(ship.country, 120), city: s(ship.city, 120), zip: s(ship.zip, 20), address: s(ship.address, 120) },
    ship_fee: num(b.ship_fee), cost: num(b.cost), deposit: num(b.deposit),
    // الصور مصغّرةٌ في الجوال (data:image/jpeg) — ست على الأكثر
    photos: (Array.isArray(b.photos) ? b.photos : []).filter((p) => typeof p === "string" && p.length < 7_000_000).slice(0, 6),
  };
}
r.get("/api/sales/tailor/setup", run(async (req, res) => {
  res.json(await execKw(APP, "app_tailor_setup", [req.appToken]));
}));
r.get("/api/sales/tailor/counts", run(async (req, res) => {
  res.json(await cachedRead(req, "tailor-counts", () => execKw(APP, "app_tailor_counts", [req.appToken])));
}));
// باركود التذكرة (TL…) أو رقمها (SO 0124) أو جوال العميل
r.get("/api/sales/tailor/find", run(async (req, res) => {
  res.json(await execKw(APP, "app_tailor_find", [req.appToken, String(req.query.key || "").slice(0, 60)]));
}));
// آخر مقاسات تفصيلٍ للعميل: تُملأ لوحدها ويراجعها البائع
r.get("/api/sales/tailor/measures/:partner(\\d+)", run(async (req, res) => {
  res.json(await execKw(APP, "app_tailor_measures", [req.appToken, num(req.params.partner)]));
}));
// طلبات شراء العميل المفتوحة اليوم: عربون التعديل يُضاف لإحداها فيحاسب بكودها نفسه
r.get("/api/sales/tailor/open-orders", run(async (req, res) => {
  res.json(await execKw(APP, "app_tailor_open_orders", [req.appToken, num(req.query.partner)]));
}));
// فاتورة العباية التي تُعدَّل (رقم الإيصال أو باركوده)
r.get("/api/sales/tailor/invoice", run(async (req, res) => {
  res.json(await execKw(APP, "app_tailor_invoice", [req.appToken, String(req.query.key || "").slice(0, 60)]));
}));
r.get("/api/sales/tailor", run(async (req, res) => {
  res.json(await execKw(APP, "app_tailor_list", [req.appToken, String(req.query.box || ""), String(req.query.q || "").slice(0, 60)]));
}));
r.get("/api/sales/tailor/:id(\\d+)", run(async (req, res) => {
  res.json(await execKw(APP, "app_tailor_get", [req.appToken, num(req.params.id)]));
}));
// التذكرة HTML للطباعة: a5 أو 80 (مم)، ونسخة العميل أو المصنع أو الاثنتان
r.get("/api/sales/tailor/:id(\\d+)/ticket", run(async (req, res) => {
  const size = req.query.size === "80" ? "80" : "a5";
  const copies = ["customer", "factory"].includes(req.query.copies) ? req.query.copies : "both";
  res.json(await execKw(APP, "app_tailor_ticket", [req.appToken, num(req.params.id), size, copies]));
}));
r.post("/api/sales/tailor", run(async (req, res) => {
  res.json(await execKw(APP, "app_tailor_create", [req.appToken, tailorVals(req.body || {})]));
}));
r.post(`/api/sales/tailor/:id(\\d+)/:action(${TAILOR_ACTIONS})`, run(async (req, res) => {
  const reason = String((req.body || {}).reason || "").trim().slice(0, 200);
  res.json(await execKw(APP, "app_tailor_action", [req.appToken, num(req.params.id), req.params.action, reason || false]));
}));

// ───────────────────────── لوحة مبيعات الموظف ─────────────────────────
r.get("/api/sales/dashboard", run(async (req, res) => {
  const period = String(req.query.period || "month"), user = num(req.query.user) || false;
  res.json(await cachedRead(req, `dashboard:${period}:${user}`, () => execKw(APP, "app_dashboard", [req.appToken, period, user])));
}));

// ───────────────────────── استلام مخزن الفرع واعتماد الجودة (المشرف) ─────────────────────────
r.get("/api/sales/receipts", run(async (req, res) => {
  res.json(await execKw(APP, "app_receipts", [req.appToken]));
}));
r.get("/api/sales/receipts/:id", run(async (req, res) => {
  res.json(await execKw(APP, "app_receipt_get", [req.appToken, num(req.params.id)]));
}));
r.post("/api/sales/receipts/:id/approve", run(async (req, res) => {
  const { lines, note, close } = req.body || {};
  if (!Array.isArray(lines) || !lines.length) throw badRequest("راجع الأصناف أولًا");
  const clean = lines.map((l) => ({ move_id: num(l.move_id), received: num(l.received), rejected: num(l.rejected), note: String(l.note || "") }));
  res.json(await execKw(APP, "app_receipt_approve", [req.appToken, num(req.params.id), clean, note ? String(note) : false, !!close]));
}));

// ───────────────────────── جرد المخزون بالكاميرا ─────────────────────────
//   الجوال يعدّ (كل ملصقٍ قطعة) ويرسل عدّ الموظف كاملًا؛ أودو يحدّث أسطره هو فقط في جرد الموقع.
r.get("/api/sales/counts", run(async (req, res) => {
  res.json(await execKw(APP, "app_count_locations", [req.appToken]));
}));
r.get("/api/sales/counts/lookup", run(async (req, res) => {
  const codes = String(req.query.codes || "").split(",").map((c) => c.trim()).filter(Boolean).slice(0, 50);
  res.json(codes.length ? await execKw(APP, "app_count_lookup", [req.appToken, codes]) : {});
}));
r.post("/api/sales/counts", run(async (req, res) => {
  res.json(await execKw(APP, "app_count_start", [req.appToken, num((req.body || {}).location_id)]));
}));
r.get("/api/sales/counts/:id(\\d+)", run(async (req, res) => {
  res.json(await execKw(APP, "app_count_get", [req.appToken, num(req.params.id)]));
}));
r.put("/api/sales/counts/:id(\\d+)", run(async (req, res) => {
  const { lines } = req.body || {};
  if (!Array.isArray(lines)) throw badRequest("العدّ مفقود");
  const clean = lines.slice(0, 5000).map((l) => ({ code: String((l && l.code) || "").trim().slice(0, 64), qty: Math.max(0, Math.floor(num(l && l.qty))) }))
    .filter((l) => l.code && l.qty);
  res.json(await execKw(APP, "app_count_save", [req.appToken, num(req.params.id), clean]));
}));
r.post("/api/sales/counts/:id(\\d+)/close", run(async (req, res) => {
  res.json(await execKw(APP, "app_count_close", [req.appToken, num(req.params.id)]));
}));

// ───────────────────────── عروض الأسعار (أودو) — لمن له صلاحيتها ─────────────────────────
const quote = perm("create_quotation");

// عرض السعر لا يمرّ بأودو، فتُفرض هنا قاعدة لينك الدفع نفسها: التعديل بصلاحية، والخصم بحدّه الأقصى.
async function checkQuotePrices(lines, perms) {
  const ids = [...new Set(lines.map((l) => num(l.product_id)))];
  const rows = await searchRead("product.product", [["id", "in", ids]], ["display_name", "list_price"]);
  const byId = new Map(rows.map((p) => [p.id, p]));
  for (const l of lines) {
    if (l.price_unit == null || l.price_unit === "") continue;
    const p = byId.get(num(l.product_id));
    if (!p) throw badRequest("منتجٌ غير متاح للبيع في الطلب");
    const price = num(l.price_unit);
    if (price < 0) throw badRequest(`سعر «${p.display_name}» لا يكون سالبًا`);
    if (Math.abs(price - p.list_price) < 0.006) continue;   // الواجهة تقرّب السعر لرقمين
    if (!perms.edit_price) throw forbidden(`لا صلاحية لك لتعديل سعر «${p.display_name}»`);
    const floor = Math.round(p.list_price * (1 - perms.max_discount / 100) * 100) / 100;
    if (price < floor - 0.006) {
      throw badRequest(`أقصى خصمٍ مسموح لك ${perms.max_discount}% — أقل سعر لـ«${p.display_name}» هو ${floor}`);
    }
  }
}

// البائع يرى عروضه فقط، ومن يرى الكل عروض شيفته: أودو يحدّد القائمة، ويُسأل قبل فتح عرضٍ أو تأكيده أو رابطه أو حذفه
const ownQuote = (req, id) => execKw(APP, "app_quote_access", [req.appToken, id]);

r.get("/api/sales/orders", quote, run(async (req, res) => {
  res.json(await execKw(APP, "app_quotes", [req.appToken, Math.min(num(req.query.limit, 25), 50)]));
}));

r.get("/api/sales/orders/:id", quote, run(async (req, res) => {
  const id = num(req.params.id);
  await ownQuote(req, id);
  const o = (await searchRead("sale.order", [["id", "=", id]],
    ["name", "partner_id", "state", "amount_total", "amount_tax", "amount_untaxed", "date_order"]))[0];
  if (!o) return res.status(404).json({ error: "الطلب غير موجود" });
  const lines = await searchRead("sale.order.line", [["order_id", "=", id], ["display_type", "=", false]],
    ["product_id", "name", "product_uom_qty", "price_unit", "price_subtotal", "price_total"], { order: "sequence,id" });
  res.json({
    id: o.id, name: o.name, partner: m2o(o.partner_id), state: o.state,
    amount_total: o.amount_total, amount_tax: o.amount_tax, amount_untaxed: o.amount_untaxed, date: o.date_order,
    lines: lines.map((l) => ({ id: l.id, product: m2o(l.product_id), name: l.name, qty: l.product_uom_qty, price: l.price_unit, subtotal: l.price_subtotal, total: l.price_total })),
  });
}));

// إنشاء عرض سعر (مسودّة) — آمن: لا يؤكّد الطلب تلقائيًا
r.post("/api/sales/orders", quote, run(async (req, res) => {
  const { partner_id, lines, note } = req.body || {};
  if (!partner_id) throw badRequest("اختر العميل");
  if (!Array.isArray(lines) || !lines.length) throw badRequest("أضف منتجًا واحدًا على الأقل");
  await checkQuotePrices(lines, req.appUser.perms);
  const order_line = lines.map((l) => {
    const vals = { product_id: num(l.product_id), product_uom_qty: num(l.qty, 1) || 1 };
    if (l.price_unit != null && l.price_unit !== "") vals.price_unit = num(l.price_unit);
    return [0, 0, vals];
  });
  const vals = { partner_id: num(partner_id), order_line, require_payment: true, sales_app_user_id: req.appUser.id };
  vals.note = [note ? String(note) : "", `من تطبيق المبيعات — ${req.appUser.name}`].filter(Boolean).join("\n");
  res.json({ id: await create("sale.order", vals) });
}));

r.post("/api/sales/orders/:id/confirm", quote, run(async (req, res) => {
  await ownQuote(req, num(req.params.id));
  await callButton("sale.order", "action_confirm", [num(req.params.id)]);
  res.json({ ok: true });
}));

// لينك المعاينة/الدفع في بوّابة أودو (نفس زرار Preview في أمر البيع)
r.get("/api/sales/orders/:id/payment-link", quote, run(async (req, res) => {
  const id = num(req.params.id);
  await ownQuote(req, id);
  const rel = await execKw("sale.order", "get_portal_url", [[id]]);
  const o = (await searchRead("sale.order", [["id", "=", id]], ["name", "amount_total", "state", "partner_id"]))[0];
  if (!o) return res.status(404).json({ error: "الطلب غير موجود" });
  let phone = "";
  if (o.partner_id) {
    const p = (await searchRead("res.partner", [["id", "=", o.partner_id[0]]], ["phone"]))[0];
    phone = (p && p.phone) || "";
  }
  res.json({ url: ODOO_BASE + rel, amount_total: o.amount_total, name: o.name, state: o.state, partner: m2o(o.partner_id), phone });
}));

// حذف مسودّة (لا يحذف طلبًا مؤكَّدًا). أودو يقصر الحذف على مدير المبيعات، ومستخدم الخدمة قد يكون
// مندوبًا: عندها يُلغى العرض بدل حذفه.
r.delete("/api/sales/orders/:id", quote, run(async (req, res) => {
  const id = num(req.params.id);
  await ownQuote(req, id);
  const o = (await searchRead("sale.order", [["id", "=", id]], ["state"]))[0];
  if (!o) return res.status(404).json({ error: "الطلب غير موجود" });
  if (!["draft", "sent", "cancel"].includes(o.state)) throw badRequest("لا يمكن حذف طلب مؤكَّد — ألغِه من أودو");
  if (await execKw("sale.order", "has_access", [[id], "unlink"])) {
    await unlink("sale.order", [id]);
    return res.json({ ok: true });
  }
  await callButton("sale.order", "action_cancel", [id]);
  res.json({ ok: true, canceled: true });
}));

export default r;
