// ===========================================================================
// auth.js — حارس الجلسة: يتحقق من كوكي JWT ويحمّل المستخدم في req.user
//   requireAuth: يمنع الوصول بدون جلسة صالحة.
//   requireRole: يقصر المسار على أدوار معيّنة.
// ===========================================================================
import { verifyToken, COOKIE_NAME } from "../lib/jwt.js";
import { findById } from "../lib/users.js";
import { unauthorized, forbidden } from "../lib/errors.js";

// ⚠️ حاجزُ الكلمة الأوليّة — وهو هنا لا في كلِّ مسارٍ على حدة.
//
//    الكلمةُ الأوليّةُ للحسابات المفتوحةِ دفعةً هي الرقمُ الوظيفيُّ نفسُه،
//    أي أنّ كلَّ من يعرف رقمَ زميلٍ يدخل بحسابه حتى يُغيّرها ذاك. فلا يصحُّ
//    أن تُستعمل البوابةُ بها: لا قراءةَ راتبٍ ولا رفعَ طلبٍ ولا بصمة.
//
//    ووضعُه في `requireAuth` يُغلق كلَّ المسارات دفعةً واحدة — ولو وُضع في
//    كلِّ مسارٍ على حدة لنُسي واحدٌ منها، وواحدٌ يكفي.
//
//    والمسموحُ ثلاثةٌ لا غير: قراءةُ الملفّ (يعرف منها التطبيقُ أنّ الحاجزَ
//    قائم فيعرض الشاشة)، وتغييرُ الكلمة، والخروج.
const PASSWORD_GATE_OPEN = new Set([
  "/api/me", "/api/change-password", "/api/logout",
]);

function gateBlocks(req) {
  const path = (req.originalUrl || "").split("?")[0].replace(/\/+$/, "") || "/";
  return !PASSWORD_GATE_OPEN.has(path);
}

export function requireAuth(req, res, next) {
  const token = req.cookies?.[COOKIE_NAME];
  const payload = token ? verifyToken(token) : null;
  if (!payload) return next(unauthorized("الجلسة غير صالحة أو منتهية"));

  // جلسة مستخدم التطبيق: تحقق من السجل المتزامن من Odoo
  const user = findById(payload.sub);
  if (!user || user.status !== "active") return next(unauthorized("الحساب غير فعّال"));
  if (user.mustChangePassword && gateBlocks(req)) {
    const err = forbidden("غيّر كلمة المرور الأولية قبل استخدام البوابة");
    err.code = "PASSWORD_CHANGE_REQUIRED";
    return next(err);
  }
  const { passwordHash, ...safe } = user;
  req.user = safe;
  next();
}

export const requireRole = (...roles) => (req, res, next) => {
  if (!req.user) return next(unauthorized());
  if (!roles.includes(req.user.role)) return next(forbidden("هذه الصفحة تتطلب صلاحية أعلى"));
  next();
};
