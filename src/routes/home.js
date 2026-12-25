// ===========================================================================
// routes/home.js — GET /api/home: إقلاعُ الشاشة في نداءٍ واحد
//
// ⚠️ كانت الواجهةُ تُقلع بأربعةَ عشرَ نداءً متوازيًا، وتُعيدها **كلَّها كلَّ
//    ثلاثين ثانية** ما دامت الشاشةُ مفتوحة. فالجوّالُ على شبكةٍ متوسّطةٍ يدفع
//    أربعةَ عشرَ مصافحةً وأربعةَ عشرَ جلسةَ تحقّقٍ من الكوكي في كلِّ دورة،
//    والخادمُ يقرأ أودو مرّاتٍ لا داعيَ لتوازيها عبر الشبكة — القياسُ كان
//    من نصف ثانيةٍ إلى ثانيتين للنداء الواحد (التعاميمُ ١٫٨ والطلباتُ ١٫١).
//
// فصار النداءُ واحدًا، والتوازي يبقى حيث يجب أن يكون: **داخل الخادم**، بينه
// وبين أودو. وكلُّ قسمٍ معزولٌ بـcatch خاصٍّ به، فقسمٌ يتعذّر لا يُسقط
// الإقلاعَ كلَّه — وهذا بالضبط ما كانت تضمنه النداءاتُ المنفصلة، فلا يُفقَد.
//
// وما لا يخصُّ صاحبَ الجلسة لا يُقرأ أصلًا: قائمةُ المستخدمين كانت تُطلب في
// كلِّ إقلاعٍ من كلِّ موظّفٍ فتُردُّ ٤٠٣ — طلبٌ محسومُ الرفض يتكرّر إلى الأبد.
// ===========================================================================
import { Router } from "express";
import { requireAuth } from "../middleware/auth.js";
import { runAction, PORTAL_ROLES, ROLE_LABEL_AR, flowMapForClient } from "../odooActions.js";
import { config } from "../config.js";
// الإشعارات: نفسُ ما يردّه GET /api/notifications — مخزنُ الخادم وإشعارُ
// «أنت في إجازة» المشتقّ. بدالّةٍ واحدةٍ لا بنداءٍ شبكيٍّ لنفسنا.
import { myNotifications } from "./notifications.js";

const router = Router();
router.use(requireAuth);

const EMPTY = { records: [] };

// ══ القسمُ المتعذِّرُ لا يُعرَض كأنّه «لا شيء» ═══════════════════════════════
// الشكوى (٢٠٢٦-١٢-١٣، مديرٌ مباشر): «فريقي» تقول مافي فريق، و«طلباتي»
// و«طلبات فريقي» فارغتان، والإشعاراتُ تصل عادي.
//
// والسبب — أُعيد إنتاجُه في متصفّحٍ حقيقيّ: أودو يردّ 429 («طلباتٌ كثيرة»)
// فيُرمى الخطأُ بعد الإعادات، فيردّ هذا القسمُ بديلَه **الفارغ** بحالة 200.
// فتقول الشاشةُ «لا يوجد موظفون مرتبطون بإدارتك» و«لا توجد طلبات» — وهو
// كلامٌ عن الحقيقة لا عن العطل. والإشعاراتُ تصل لأنّها من مخزن الخادم لا
// من أودو، فيبدو العطلُ «نقصًا في بياناتي» لا «أودو مشغول».
//
// فصار لكلِّ قسمٍ لكلِّ مستخدمٍ **آخرُ قراءةٍ ناجحة**: إن تعذّر القسمُ رُدَّت
// (معلومٌ أنّها قديمة) بدل الفراغ، وأُعلن اسمُه في `partial` — فتُعاد
// المحاولةُ من الواجهة بدل أن تستقرَّ على فراغٍ كاذب.
//
// ⚠️ ثمّ تبيّن أنّ الفراغَ يقع بلا عطلٍ أصلًا: الإقلاعُ نفسُه يطول حتى
//    يتجاوز مهلةَ المتصفّح. فصار الطازجُ يُردّ في الحال ويُجدَّد في
//    الخلفية — وتفصيلُه في lib/homeCache.js.
import { keyOf, cached, stale, remember, refreshSoon, setWarmer }
  from "../lib/homeCache.js";

/** قسمٌ من الإقلاع: مخزونٌ في الحال، وإلّا قراءةٌ، وإلّا آخرُ ناجحٍ لا فراغ. */
function makePart(userId, flags) {
  return async function part(label, fallback, fn) {
    const key = keyOf(userId, label);
    // ⚠️ أيُّ مخزونٍ عمرُه أقلُّ من ٤٥ دقيقةً يُردّ **في الحال**: الانتظارُ
    //   ستَّ عشرةَ ثانيةً يعني ألّا يصل شيءٌ إلى جهازٍ يقطع النداء (499).
    const hit = cached(key);
    if (hit) {
      flags.cached.push(label);
      if (hit.stale) flags.stale.push(label);
      if (hit.revalidate) refreshSoon(key, fn);   // لا يُنتظر ولا يُعطّل الردّ
      return hit.data;
    }
    try {
      const out = await fn();
      remember(key, out);
      return out;
    } catch (e) {
      console.warn(`⚠️ /api/home — تعذّر «${label}»:`, e.message);
      flags.partial.push(label);
      const old = stale(key);
      if (old !== null) { flags.stale.push(label); return old; }
      return fallback;
    }
  };
}

/** أقسامُ الإقلاع كلُّها — يشترك فيها نداءُ الشاشة والتسخينُ بعد الإقلاع. */
async function buildHome(user, flags) {
  const role = String(user?.role || "employee");
  const act = (name, params = {}) => runAction(name, params, { user });
  const part = makePart(String(user?.id || user?.login || "?"), flags);
  const [employee, requests, inbox, notifications, leaveBalance, announcements,
      custody, leaves, team, attendanceLog, attendanceMonitor,
      attendanceLocations, users, leaveTypes] = await Promise.all([
      part("employee", null, async () => {
        const { data, source, warning } = await act("employee.me");
        return { ...(data || {}), appVersion: config.version, source,
          ...(warning ? { warning } : {}) };
      }),
      part("requests", EMPTY, async () => (await act("request.list", { scope: "mine" })).data),
      part("inbox", EMPTY, async () => (await act("request.list", { scope: "inbox" })).data),
      // الإشعاراتُ تُقرأ من مخزن الخادم عبر مساره هو — لا فعلَ لها في أودو
      part("notifications", EMPTY, async () => ({ records: await myNotifications(user) })),
      part("leaveBalance", null, async () => (await act("leave.balance")).data),
      part("announcements", EMPTY, async () => (await act("announcement.list")).data),
      part("custody", EMPTY, async () => (await act("custody.list")).data),
      part("leaves", EMPTY, async () => (await act("leave.list", { onlyApproved: false })).data),
      // ⚠️ والفريقُ يُقرأ لكلِّ دور: كثيرٌ ممّن يُدير قسمًا حسابُه بدور
      //   «موظف»، وكان الإقلاعُ يتخطّى قراءةَ فريقه فتخرج الشاشةُ فارغةً
      //   وفيها رجالُه. والنطاقُ هو الحارس (teamDomain): من لا فريقَ له
      //   يرجع له فارغًا بقراءةٍ واحدةٍ رخيصة.
      part("team", EMPTY, async () => (await act("team.list")).data),
      part("attendanceLog", EMPTY, async () => (await act("attendance.log")).data),
      ["hr", "hrm", "admin"].includes(role)
        ? part("attendanceMonitor", EMPTY, async () => (await act("attendance.monitor")).data)
        : EMPTY,
      part("attendanceLocations", EMPTY, async () => (await act("location.list")).data),
      // ⚠️ ولا تُطلب قائمةُ المستخدمين إلا لمن يملكها: كانت تُطلب دائمًا
      //   وتُردّ ٤٠٣ لكلِّ موظّف، ثم تُخزَّن على جهازه إن وصلت.
      ["admin", "hr"].includes(role)
        ? part("users", EMPTY, async () => {
          const { data } = await act("portalUser.list");
          return { ...(data || EMPTY),
            roles: PORTAL_ROLES.map((key) => ({ key, label: ROLE_LABEL_AR[key] })) };
        })
        : EMPTY,
      part("leaveTypes", EMPTY, async () => (await act("leaveType.list")).data),
    ]);
  // ⚠️ مسارُ الاعتماد يُرسَل مع الإقلاع: الواجهةُ كانت تحمل جدولَها الخاصَّ
  //    بلا مرحلة «مدير الموارد البشرية»، فتعرض في معاينة الطلب قبل إرساله
  //    مسارًا ناقصًا ثمّ يُحاسَب صاحبُه على غيره. والمصدرُ أودو، وهذا نقلُه.
  const flows = flowMapForClient();
  return { employee, requests, inbox, notifications, leaveBalance, announcements,
    custody, leaves, team, attendanceLog, attendanceMonitor,
    attendanceLocations, users, leaveTypes, flows };
}

// ⚠️ مسارٌ خفيفٌ مستقلٌّ عن الإقلاع: الواجهةُ تحتاج خريطةَ المسار قبل أن
//    تُرسَم شاشةُ إنشاء الطلب، وانتظارُ /api/home كلِّه لأجلها إسرافٌ —
//    وقد يُخدَم الإقلاعُ من المخزون فلا تصل الخريطةُ أصلًا.
router.get("/flows", (req, res) => {
  res.set("Cache-Control", "no-store");
  res.json(flowMapForClient());
});

router.get("/home", async (req, res, next) => {
  try {
    const t0 = Date.now();
    const flags = { partial: [], stale: [], cached: [] };
    const out = await buildHome(req.user, flags);
    res.setHeader("Cache-Control", "private, no-store");
    res.json({
      ...out,
      // أقسامٌ تعذّرت في هذه الدورة، وأقسامٌ رُدَّت من آخرِ ناجحٍ لها.
      // الواجهةُ تُعيد المحاولةَ إن كان `partial` غيرَ فارغ.
      partial: flags.partial, stale: flags.stale, cached: flags.cached,
      ms: Date.now() - t0,
    });
  } catch (e) { next(e); }
});

// ══ تسخينٌ بعد إقلاع الخادم ═════════════════════════════════════════════
// الخزنُ في الذاكرة، فكلُّ نشرةٍ تُفرغه. وأوّلُ فتحةٍ بعدها تكلّف صاحبَها
// عشرين ثانيةً أو أكثر — وهو بالضبط ما يراه المديرُ فيظنّ شاشتَه فارغة.
// فيُسخَّن إقلاعُ آخرِ مَن دخلوا، واحدًا بعد واحدٍ وبمهلٍ بينهم، فلا يُحمَّل
// أودو دفعةً. والخطأُ هنا لا يُسقط شيئًا: هو عملٌ استباقيٌّ لا أكثر.
// ⚠️ ويُسخَّن إقلاعُ صاحبِ أيِّ حدثٍ خلفَه لا أمامه: كتابةٌ منه أو إشعارٌ
//    إليه يُبطل خزنَه، فلولا هذا دفع أوّلُ فتحةٍ بعده ستَّ عشرةَ ثانية.
setWarmer(async (userId) => {
  const { findById } = await import("../lib/users.js");
  const u = findById(userId);
  if (!u || u.status !== "active" || !u.odooEmployeeId) return;
  const flags = { partial: [], stale: [], cached: [] };
  const t0 = Date.now();
  await buildHome(u, flags);
  console.log(`🔥 تسخينٌ خلفَ حدثٍ لـ«${u.login}» — ${Date.now() - t0}ms`);
});

export async function warmRecent({ count = 5, gapMs = 9000, sinceDays = 7 } = {}) {
  const { listUsers } = await import("../lib/users.js");
  const cutoff = Date.now() - sinceDays * 864e5;
  const recent = (listUsers() || [])
    .filter((u) => u.status === "active" && u.lastLogin
      && Date.parse(u.lastLogin) > cutoff && u.odooEmployeeId)
    .sort((a, b) => String(b.lastLogin).localeCompare(String(a.lastLogin)))
    .slice(0, count);
  for (const u of recent) {
    const flags = { partial: [], stale: [], cached: [] };
    const t0 = Date.now();
    try {
      await buildHome(u, flags);
      console.log(`🔥 تسخينُ إقلاع «${u.login}» — ${Date.now() - t0}ms`
        + (flags.partial.length ? ` (تعذّر: ${flags.partial.join("، ")})` : ""));
    } catch (e) { console.warn("⚠️ تعذّر تسخينُ", u.login, e.message); }
    await new Promise((r) => setTimeout(r, gapMs));
  }
}

export default router;
