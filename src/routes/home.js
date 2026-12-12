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
import { runAction, PORTAL_ROLES, ROLE_LABEL_AR } from "../odooActions.js";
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
const LAST = new Map();                       // «login|قسم» ⇒ { data, at }
const LAST_TTL = 24 * 60 * 60 * 1000;
const LAST_MAX = 4000;                        // سقفٌ للذاكرة لا أكثر

function remember(key, data) {
  if (LAST.has(key)) LAST.delete(key);        // يُعاد إلى آخر الصفّ
  else if (LAST.size >= LAST_MAX) LAST.delete(LAST.keys().next().value);
  LAST.set(key, { data, at: Date.now() });
}

/** قسمٌ من الإقلاع: يُردّ آخرُ ناجحٍ (أو بديلُه) عند التعذّر ولا يُسقط الباقي. */
function makePart(login, flags) {
  return async function part(label, fallback, fn) {
    const key = `${login}|${label}`;
    try {
      const out = await fn();
      remember(key, out);
      return out;
    } catch (e) {
      console.warn(`⚠️ /api/home — تعذّر «${label}»:`, e.message);
      flags.partial.push(label);
      const last = LAST.get(key);
      if (last && Date.now() - last.at < LAST_TTL) {
        flags.stale.push(label);
        return last.data;
      }
      return fallback;
    }
  };
}

router.get("/home", async (req, res, next) => {
  try {
    const user = req.user;
    const role = String(user?.role || "employee");
    const t0 = Date.now();
    const act = (name, params = {}) => runAction(name, params, { user });
    const flags = { partial: [], stale: [] };
    const part = makePart(String(user?.login || user?.id || "?"), flags);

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
      // الفريقُ لمن له فريق. والموظفُ العاديُّ لا مرؤوسين له، فالقراءةُ عنه لغو.
      role === "employee" ? EMPTY
        : part("team", EMPTY, async () => (await act("team.list")).data),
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

    res.setHeader("Cache-Control", "private, no-store");
    res.json({
      employee, requests, inbox, notifications, leaveBalance, announcements,
      custody, leaves, team, attendanceLog, attendanceMonitor,
      attendanceLocations, users, leaveTypes,
      // أقسامٌ تعذّرت في هذه الدورة، وأقسامٌ رُدَّت من آخرِ ناجحٍ لها.
      // الواجهةُ تُعيد المحاولةَ إن كان `partial` غيرَ فارغ.
      partial: flags.partial, stale: flags.stale,
      ms: Date.now() - t0,
    });
  } catch (e) { next(e); }
});

export default router;
