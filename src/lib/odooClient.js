// ===========================================================================
// odooClient.js — عميل Odoo عبر JSON-RPC (/jsonrpc) مع كاش للـ uid
//   بيانات الاتصال تأتي من odooCreds (الواجهة أولًا ثم .env). لا يُرسَل أي سرّ للفرونت.
// ===========================================================================
import { AsyncLocalStorage } from "node:async_hooks";
import { getEffectiveCreds } from "./odooCreds.js";
import { config } from "../config.js";

let uidCache = { uid: null, at: 0, key: "" };
let lastStatus = { connected: false, checkedAt: null, odooVersion: null, error: null };

export function connectionStatus() {
  return { ...lastStatus };
}

// أخطاء الشبكة من fetch تصل كـ "fetch failed" بلا أي دلالة — نترجمها لسبب واضح
// (السبب الحقيقي مدفون في e.cause، وأشهر حالة: تغيّر رابط بِلد Odoo.sh)
const NET_ERRORS = {
  ENOTFOUND: "اسم النطاق غير موجود — تحقّق من ODOO_URL (روابط Odoo.sh للاستيدج تتغيّر مع كل بِلد)",
  EAI_AGAIN: "تعذّر حلّ اسم النطاق (مشكلة DNS مؤقتة)",
  ECONNREFUSED: "الخادم رفض الاتصال — تحقّق من العنوان والمنفذ",
  ECONNRESET: "قُطع الاتصال من الخادم أثناء الطلب",
  ETIMEDOUT: "انتهت مهلة الاتصال بالخادم",
  UND_ERR_CONNECT_TIMEOUT: "انتهت مهلة الاتصال بالخادم",
  CERT_HAS_EXPIRED: "شهادة SSL للخادم منتهية",
  DEPTH_ZERO_SELF_SIGNED_CERT: "شهادة SSL موقّعة ذاتيًا وغير موثوقة",
  UNABLE_TO_VERIFY_LEAF_SIGNATURE: "تعذّر التحقق من شهادة SSL للخادم",
};

function describeNetError(e, url) {
  const code = e?.cause?.code || e?.code || "";
  const why = NET_ERRORS[code] || e?.cause?.message || e?.message || "سبب غير معروف";
  return new Error(`تعذّر الوصول إلى خادم Odoo (${url}): ${why}${code ? ` [${code}]` : ""}`);
}

// ⚠️ كل ردٍّ ليس 200 من JSON-RPC خطأٌ يُرمى — لا «نتيجة فارغة». كان 4xx (كـ429 «طلبات كثيرة» من أودو أونلاين/
//    Odoo.sh) يمرّ صامتًا فيرجع undefined، فيقرؤه فحصُ جلسة تطبيق المبيعات (app_check) «جلسةً منتهية»: يخرج البائع
//    من التطبيق، أو يرجع /me?fresh=1 بـnull فيتوقّف التطبيق على «null is not an object (me.name)»، أو يُرفض دخولٌ
//    برمزٍ صحيح (2026-12-07). و429 يعني أن الطلب لم يُنفَّذ: يُعاد حتى 3 مرّات بانتظارٍ يتضاعف.
//
// ⚠️ وأودو على السحابة يقبل نحو طلبٍ في الثانية بلا طلباتٍ متوازية، وكل الفروع تكلّمه من هذا الخادم وحده:
//    فلا يخرج إليه أكثر من ODOO_MAX_INFLIGHT طلبًا معًا، والباقي ينتظر دوره هنا بدل أن يُردّ بـ429.
//
// ⚠️ و429 ليس «هذا الطلبُ زائد» بل «أودو يحجب هذا الخادم ثوانيَ» (2026-12-08: «تعذّر الجلب — أودو مشغول» عند تحديث
//    قائمة الطلبات بعد 3 إعادات). كان كلُّ طلبٍ يُعيد وحده والطلباتُ الجديدة تخرج في أثناء الحجب فتُطيله. الآن أوّلُ 429
//    يوقف كلَّ ما يخرج لأودو (المبيعات وبوابة الموظفين) مهلةً واحدة، تطول إن ردّ 429 بعدها (1 ← 2 ← 4 ثوانٍ) وترجع
//    لأوّلها مع أوّل ردٍّ سليم؛ والطلب يُعاد حتى 4 مرّات (نحو 11 ثانية) قبل أن يرى البائع «أودو مشغول».
//
// ⚠️ والكتابة قبل القراءة (3.171.0): «حفظ العميل» و«إرسال للكاشير» كانا ينتظران في الطابور نفسه خلف تحديث القوائم
//    والعدّادات والصور من جوالات كل الفروع، والبائع واقفٌ على زرٍّ معلّق. ما يأتي من طلبٍ غير GET (urgentLane في
//    server.js) يخرج قبل كل قراءةٍ منتظرة، والقراءة لا تأخذ آخر مكان (READ_CAP) فيبقى دائمًا مكانٌ لكتابةٍ تصل.
//    العدد الكلي لا يزيد (ODOO_MAX_INFLIGHT)، فلا يزيد ما يحجبه أودو.
// نداءاتُ قراءةٍ لا أثرَ لها: إعادتُها آمنةٌ متى سقط جسدُ الردّ في الطريق.
// وما ليس هنا لا يُعاد — ولو كان قراءةً — فالأصلُ المنعُ لا الإذن.
const READ_METHODS = new Set([
  "search_read", "read", "search", "search_count", "read_group",
  "fields_get", "name_search", "name_get", "default_get", "web_search_read",
]);
const COOL_MS = [1000, 2000, 4000];
const MAX_429_RETRIES = 4;
let coolUntil = 0, coolStep = 0, coolSetAt = 0;
const MAX_INFLIGHT = Math.max(1, Number(process.env.ODOO_MAX_INFLIGHT) || 4);
const READ_CAP = MAX_INFLIGHT > 1 ? MAX_INFLIGHT - 1 : 1;
const lane = new AsyncLocalStorage();
let inflight = 0;
const urgentQ = [], readQ = [];
// ما يجري داخلها (وما ينتظره من await) يخرج لأودو قبل القراءات المنتظرة
export const urgentLane = (fn) => lane.run({ urgent: true }, fn);
const isUrgent = () => !!lane.getStore()?.urgent;
function pump() {
  for (;;) {
    if (urgentQ.length && inflight < MAX_INFLIGHT) { inflight++; urgentQ.shift()(); continue; }
    if (readQ.length && inflight < READ_CAP) { inflight++; readQ.shift()(); continue; }
    return;
  }
}
function acquireSlot() {
  return new Promise((ok) => { (isUrgent() ? urgentQ : readQ).push(ok); pump(); });
}
function releaseSlot() {
  inflight--;
  pump();
}
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
async function waitCool() {
  let w;
  while ((w = coolUntil - Date.now()) > 0) await sleep(w + Math.floor(Math.random() * 400));
}
function noteBusy(sentAt) {
  // طلبٌ خرج قبل بدء المهلة الحالية لا يُطيلها (كانت أربعةٌ في الطريق معًا)؛ أمّا ما خرج بعدها فأودو ما زال يحجب
  if (sentAt < coolSetAt) return;
  coolSetAt = Date.now();
  coolUntil = Math.max(coolUntil, coolSetAt + COOL_MS[Math.min(coolStep, COOL_MS.length - 1)]);
  coolStep++;
}

async function rpcTo(url, service, method, args, timeoutMs, attempt = 0) {
  if (!url) throw new Error("عنوان خادم Odoo غير مضبوط");
  let res, data, sentAt, raw = "";
  await acquireSlot();
  try {
    await waitCool();
    sentAt = Date.now();
    try {
      res = await fetch(url + "/jsonrpc", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", method: "call", params: { service, method, args }, id: Date.now() }),
        signal: AbortSignal.timeout(timeoutMs || config.odoo.timeoutMs || 20000),
      });
    } catch (e) {
      throw describeNetError(e, url);
    }
    // جسم ردّ 429 يُقرأ ويُرمى (لا يبقى الاتصال معلّقًا)
    //
    // ⚠️ ويُقرأ نصًّا ثمّ يُحلَّل، لا `res.json()` مباشرةً: حين يصل ردٌّ غير
    //    مقروء كان يُرمى بلا أثر، فلا يُعرف أفارغٌ هو أم صفحةُ HTML من
    //    البوّابة أم جسدٌ مقطوع. والآن يُسجَّل طرفُه في السجلّ، فيُعرف
    //    السببُ من أوّل مرّة بدل تخمينِه.
    if (res.status === 429) {
      await res.text().catch(() => "");
      data = null;
    } else {
      raw = await res.text().catch(() => "");
      try { data = JSON.parse(raw); } catch { data = null; }
    }
  } finally {
    releaseSlot();
  }
  if (res.status === 429) {
    noteBusy(sentAt);
    if (attempt < MAX_429_RETRIES) {
      console.warn("⚠️ ODOO_HTTP " + JSON.stringify({ status: 429, service, method: args?.[4] ? `${args[3]}.${args[4]}` : method, retry: attempt + 1 }));
      return rpcTo(url, service, method, args, timeoutMs, attempt + 1);
    }
  } else if (res.ok) coolStep = 0;
  if (!res.ok && !(data && data.error)) {
    console.warn("⚠️ ODOO_HTTP " + JSON.stringify({ status: res.status, service, method: args?.[4] ? `${args[3]}.${args[4]}` : method }));
    throw new Error(res.status === 429
      ? "أودو مشغول (طلبات كثيرة) — حاول بعد لحظات"
      : `خادم Odoo ردّ بخطأ ${res.status} — تحقّق من حالة البِلد على Odoo.sh`);
  }
  if (!data || typeof data !== "object" || (!data.error && !("result" in data))) {
    console.warn("⚠️ ODOO_HTTP " + JSON.stringify({
      status: res.status, service,
      call: args?.[4] ? `${args[3]}.${args[4]}` : method,
      unreadable: true, bytes: raw.length,
      head: raw.slice(0, 200).replace(/\s+/g, " "),
    }));
    // ⚠️ والقراءةُ وحدَها تُعاد — مرّةً واحدة. ردٌّ ٢٠٠ بجسدٍ لا يُحلَّل يعني
    //    أنّ الطلب وصل وتُرك جوابُه في الطريق، والقراءةُ لا تغيّر شيئًا
    //    فإعادتُها بلا أثر. أمّا الكتابةُ فلا تُعاد أبدًا: قد تكون نُفِّذت،
    //    فإعادتُها تعتمد مرحلتين أو تفتح عهدتين. حكمُها للسجلّ لا للردّ
    //    (requestMovedFrom في odooActions.js).
    if (attempt < 1 && READ_METHODS.has(String(args?.[4] || ""))) {
      console.warn("↻ إعادةُ قراءةٍ سقط ردُّها: " + String(args?.[3] || "") + "." + String(args[4]));
      return rpcTo(url, service, method, args, timeoutMs, attempt + 1);
    }
    throw new Error("لم يصل ردٌّ مقروء من أودو — حاول مرة أخرى");
  }
  if (data.error) {
    // ⚠️ رسالةُ أودو تُنقّى قبل أن تُعرض: قد تأتي أثرًا كاملًا
    //    (traceback) ينتهي بـ«odoo.exceptions.ValidationError: النصّ»،
    //    فكان المستخدمُ يرى صفحاتِ بايثون مكانَ سببٍ يفهمه.
    let msg = data.error?.data?.message || data.error?.message || "خطأ من Odoo";
    msg = String(msg).trim();
    const m = msg.match(/(?:ValidationError|UserError|AccessError|Warning)\s*:\s*([\s\S]+)$/);
    if (m) msg = m[1].trim();
    if (/Traceback|File "|odoo\.(exceptions|tools)/.test(msg)) {
      const lines = msg.split("\n").map((s) => s.trim()).filter(Boolean);
      const last = lines[lines.length - 1] || "";
      msg = /[؀-ۿ]/.test(last) ? last
        : "تعذّر تنفيذُ العملية — راجع مسؤولَ النظام";
    }
    throw new Error(msg.split("\n")[0].slice(0, 300));
  }
  return data.result;
}

export async function getUid(force = false) {
  const c = getEffectiveCreds();
  const key = `${c.url}|${c.db}|${c.user}`;
  const fresh = uidCache.uid && uidCache.key === key && Date.now() - uidCache.at < config.odoo.uidTtlMs;
  if (fresh && !force) return uidCache.uid;
  const uid = await rpcTo(c.url, "common", "authenticate", [c.db, c.user, c.password, {}]);
  if (!uid) throw new Error("فشلت مصادقة المستخدم مع Odoo (تحقق من قاعدة البيانات/المستخدم/كلمة المرور)");
  uidCache = { uid, at: Date.now(), key };
  return uid;
}

export async function execKw(model, method, args = [], kwargs = {}, { timeoutMs } = {}) {
  const c = getEffectiveCreds();
  const uid = await getUid();
  return rpcTo(c.url, "object", "execute_kw", [c.db, uid, c.password, model, method, args, kwargs], timeoutMs);
}

export const searchRead = (model, domain = [], fields = [], opts = {}) =>
  execKw(model, "search_read", [domain, fields], opts);
export const create = (model, values) => execKw(model, "create", [values]);
export const write = (model, ids, values) => execKw(model, "write", [Array.isArray(ids) ? ids : [ids], values]);
export const unlink = (model, ids) => execKw(model, "unlink", [Array.isArray(ids) ? ids : [ids]]);
export const callButton = (model, method, ids, kwargs = {}) => execKw(model, method, [Array.isArray(ids) ? ids : [ids]], kwargs);

// اختبار بيانات اتصال مُعيّنة (قبل الحفظ)
export async function testCreds({ url, db, user, password }) {
  const clean = (url || "").replace(/\/+$/, "");
  const ver = await rpcTo(clean, "common", "version", []);
  const uid = await rpcTo(clean, "common", "authenticate", [db, user, password, {}]);
  if (!uid) throw new Error("بيانات الدخول غير صحيحة (لم تُقبل من Odoo)");
  return { ok: true, uid, odooVersion: ver?.server_version || "unknown" };
}

export async function testConnection() {
  try {
    const c = getEffectiveCreds();
    const ver = await rpcTo(c.url, "common", "version", []);
    await getUid(true);
    lastStatus = { connected: true, checkedAt: new Date().toISOString(), odooVersion: ver?.server_version || "unknown", error: null };
    return { ok: true, odooVersion: lastStatus.odooVersion };
  } catch (e) {
    lastStatus = { connected: false, checkedAt: new Date().toISOString(), odooVersion: null, error: e.message };
    throw e;
  }
}

export function clearUidCache() { uidCache = { uid: null, at: 0, key: "" }; }
