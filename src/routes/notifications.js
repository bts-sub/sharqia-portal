// routes/notifications.js — إشعارات المستخدم الحالي
import { Router } from "express";
import { requireAuth } from "../middleware/auth.js";
import { readAll, writeAll } from "../lib/store.js";
import { runAction } from "../odooActions.js";

const router = Router();
router.use(requireAuth);

// التعاميم (من Odoo)
router.get("/announcements", async (req, res, next) => {
  try {
    const { data } = await runAction("announcement.list", {}, { user: req.user });
    res.json(data);
  } catch (e) { next(e); }
});

// إشعار حالة (لا يُخزَّن): يظهر ما دام الموظف في إجازة معتمدة سارية، ويختفي
// وحده بعد عودته. أُضيف كإشعار لأن الواجهة تعرض الإشعارات في الرئيسية
// وفي تبويب الإشعارات معًا — فيصل التنبيه بلا تعديل في الواجهة.
// الإشعار المشتقّ ليس سجلًّا في notifs، فلا مكان لحفظ «قُرئ» عليه. مفتاحه
// (الإجازة نفسها) يُحفظ في مجموعة مستقلة، وإلا بقي غير مقروء إلى الأبد
// يتصدّر القائمة مهما ضغط عليه الموظف.
const noticeKey = (data) => `on-leave:${data.from}:${data.to}`;
const noticeIsRead = (userId, key) =>
  readAll("noticeReads").some((r) => r.userId === userId && r.key === key);

// ⚠️ «هل أنا في إجازةٍ الآن؟» كان يُقرأ من أودو في كلِّ دورةِ إشعاراتٍ —
//    أي كلَّ دقيقتين لكلِّ جهازٍ مفتوح. والجوابُ لا يتغيّر إلّا بتغيُّر اليوم
//    أو باعتماد إجازة. وهذا من روافد ردود 429 التي أفرغت شاشاتِ الطلبات
//    والفريق (٢٠٢٦-١٢-١٣). فيُحفظ عشرَ دقائقَ لكلِّ مستخدم.
const LEAVE_TTL = 10 * 60 * 1000;
const leaveCache = new Map();                 // userId ⇒ { data, at }

async function leaveNow(user) {
  const hit = leaveCache.get(user.id);
  if (hit && Date.now() - hit.at < LEAVE_TTL) return hit.data;
  const { data } = await runAction("leave.current", {}, { user });
  if (leaveCache.size > 4000) leaveCache.clear();
  leaveCache.set(user.id, { data, at: Date.now() });
  return data;
}

async function onLeaveNotice(user) {
  try {
    const data = await leaveNow(user);
    if (!data?.onLeave) return null;
    const tail = data.daysLeft > 0
      ? `تبقّى ${data.daysLeft} ${data.daysLeft === 1 ? "يوم" : "يومًا"} — العودة للعمل ${data.returnOn}`
      : "آخر يوم في الإجازة — العودة للعمل غدًا";
    return {
      id: "on-leave",
      type: "system",
      title: `أنت حاليًا في ${data.type}`,
      body: `من ${data.from} إلى ${data.to} · ${tail}`,
      read: noticeIsRead(user.id, noticeKey(data)),
      at: new Date().toISOString(),
      noticeKey: noticeKey(data),
    };
  } catch { return null; }
}

function markNoticeRead(user, key) {
  if (!key || noticeIsRead(user.id, key)) return;
  const all = readAll("noticeReads");
  all.unshift({ userId: user.id, key, at: new Date().toISOString() });
  writeAll("noticeReads", all);
}

/** إشعاراتُ صاحب الجلسة — يُشارِكها `/api/home` فلا يُنادي الخادمُ نفسَه. */
export async function myNotifications(user) {
  const mine = readAll("notifs").filter((n) => n.userId === user.id);
  const notice = await onLeaveNotice(user);
  return notice ? [notice, ...mine] : mine;
}

router.get("/notifications", async (req, res, next) => {
  try {
    res.json({ records: await myNotifications(req.user) });
  } catch (e) { next(e); }
});

// POST /api/announcements/:id/read → تسجيل قراءة التعميم لهذا الموظف
router.post("/announcements/:id/read", async (req, res, next) => {
  try {
    const { data } = await runAction("announcement.markRead",
      { id: req.params.id, ack: !!req.body?.ack }, { user: req.user });
    res.json(data);
  } catch (e) { next(e); }
});

// إبلاغ Odoo بالقراءة — بلا انتظار: تعليم الإشعار مقروءًا في التطبيق يجب
// ألّا يتأخر أو يفشل لأن أودو بطيء أو متوقف. الإخفاق يُسجَّل ولا يُرى.
function reportRead(user, notif) {
  if (!notif) return;
  runAction("notification.markRead",
    { title: notif.title || "", reqId: notif.reqId || notif.requestName || "" },
    { user })
    .catch((e) => console.warn("⚠️ تعذّر إبلاغ أودو بقراءة الإشعار:", e.message));
}

router.post("/notifications/:id/read", async (req, res, next) => {
  try {
    if (req.params.id === "on-leave") {
      const notice = await onLeaveNotice(req.user);
      markNoticeRead(req.user, notice?.noticeKey);
      return res.json({ ok: true });
    }
    const all = readAll("notifs");
    const n = all.find((x) => String(x.id) === req.params.id && x.userId === req.user.id);
    if (n) { n.read = true; writeAll("notifs", all); reportRead(req.user, n); }
    res.json({ ok: true });
  } catch (e) { next(e); }
});

router.post("/notifications/read-all", async (req, res, next) => {
  try {
    const all = readAll("notifs");
    const mineUnread = all.filter((n) => n.userId === req.user.id && !n.read);
    writeAll("notifs", all.map((n) => (n.userId === req.user.id ? { ...n, read: true } : n)));
    for (const n of mineUnread) reportRead(req.user, n);
    const notice = await onLeaveNotice(req.user);
    markNoticeRead(req.user, notice?.noticeKey);
    res.json({ ok: true });
  } catch (e) { next(e); }
});

export default router;
