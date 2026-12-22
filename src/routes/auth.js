// ===========================================================================
// routes/auth.js — تسجيل الدخول/الخروج والملف الشخصي (مصادقة محلية)
//   POST /api/login   { login, password } → يضبط كوكي الجلسة + يرجّع الملف
//   POST /api/logout  → يمسح الكوكي
//   GET  /api/me      → الملف الشخصي للمستخدم الحالي
// ===========================================================================
import { Router } from "express";
import { findByLogin, verifyPassword, touchLastLogin, setPassword } from "../lib/users.js";
import { signToken, setSessionCookie, clearSessionCookie } from "../lib/jwt.js";
import { requireAuth } from "../middleware/auth.js";
import { loginLimiter } from "../middleware/rateLimit.js";
import { badRequest, unauthorized } from "../lib/errors.js";
import { notifyOdooUserEvent } from "../lib/odooBridge.js";
import { syncRoleFromOdoo } from "../lib/roleSync.js";
import { userPerms, isoDate } from "../lib/permissions.js";
import * as odoo from "../lib/odooClient.js";
import crypto from "crypto";

const router = Router();

// ══ تجزئةُ كلمة المرور لواجهة أودو ═══════════════════════════════════
// ⚠️ تطبيقُ الجوّال يُصادق على أودو مباشرةً (/sharqia_portal/api/login)،
//    وأودو لا يملك كلمةَ المرور العاملة: نسختُه (app_password) يكتبها
//    موظّفُ الموارد البشرية ولا تتبدّل حين يُغيّرها الموظّفُ من التطبيق
//    — فتبقى القديمةُ صالحةً هناك إلى الأبد. فتُدفع التجزئةُ من هنا عند
//    كلِّ دخولٍ ناجح، فهي صورةُ الكلمة العاملة لا صورةُ ما كُتب يومًا.
//
// ⚠️ وتُدفع التجزئةُ لا الكلمة: لا يمرّ نصٌّ صريحٌ على السلك ولا يُخزَّن.
// ⚠️ وبصيغة pbkdf2-sha512 نفسِها التي يقرؤها أودو (٢٦٠ ألف دورة، ٦٤
//    بايت) — وأيُّ اختلافٍ في الدورات أو الطول يجعلها لا تتحقّق أبدًا.
// ⚠️ وبعد الردّ لا قبلَه: الاشتقاقُ مئاتُ المللي ثانية، ولو انتُظر
//    لتأخّر دخولُ كلِّ موظّفٍ بقدره. وإخفاقُه لا يمسّ الدخول.
const PBKDF2_ROUNDS = 260000;
function pushApiHash(login, password) {
  const salt = crypto.randomBytes(16);
  crypto.pbkdf2(password, salt, PBKDF2_ROUNDS, 64, "sha512", (err, dk) => {
    if (err) return;
    const h = "pbkdf2_sha512$" + PBKDF2_ROUNDS + "$"
      + salt.toString("hex") + "$" + dk.toString("hex");
    odoo.execKw("sharqia.portal.user", "portal_api_set_hash", [login, h])
      .catch((e) => console.warn("⚠️ تعذّر دفعُ تجزئة التطبيق:", e.message));
  });
}

// ══ القفلُ بعد المحاولات الفاشلة ══════════════════════════════════════
//
// ⚠️ حالةُ القفل في أودو لا هنا، وهذا مقصود: البابان اثنان — تطبيقُ البوابة
//    يُصادق على هذا الخادم، وتطبيقُ الجوّال يُصادق على أودو مباشرةً. فلو
//    عُدّت المحاولاتُ هنا وحدَها لَجرّب المخمِّنُ من الباب الآخر بلا عدّ.
//
// ⚠️ وتعذُّرُ أودو يفتح لا يَقفِل: انقطاعُ أودو لا يصحُّ أن يَقفِل البابَ على
//    كلِّ الموظفين. ومحدِّدُ المعدّل (rateLimit.js) قائمٌ على كلّ حال، وهو
//    لا يعتمد على أودو إطلاقًا — فالحمايةُ لا تسقط كلُّها بسقوط واحدة.
const LOCK_MODEL = "sharqia.portal.user";

async function loginLocked(login) {
  try {
    const gate = await odoo.execKw(LOCK_MODEL, "portal_login_gate", [String(login || "")]);
    return !!(gate && gate.locked);
  } catch (e) {
    console.warn("⚠️ تعذّرت قراءةُ حالة القفل:", e.message);
    return false;                      // يفتح لا يَقفِل — انظر أعلاه
  }
}

function noteLoginFailed(login) {
  odoo.execKw(LOCK_MODEL, "portal_login_failed", [String(login || "")])
    .catch((e) => console.warn("⚠️ تعذّر عدُّ المحاولة الفاشلة:", e.message));
}

function noteLoginOk(login) {
  odoo.execKw(LOCK_MODEL, "portal_login_ok", [String(login || "")])
    .catch((e) => console.warn("⚠️ تعذّر محوُ عدِّ المحاولات:", e.message));
}

/** استثناءاتُ صاحب الجلسة من أودو — وتعذّرُها لا يمنع الدخول. */
async function sessionPerms(login) {
  try {
    return await userPerms(login, (m, meth, a) => odoo.execKw(m, meth, a)) || {};
  } catch (e) {
    console.warn("⚠️ تعذّرت قراءة صلاحيات", login, e.message);
    return {};
  }
}

// ⚠️ قواعدُ الإجازات تُعرض للموظف قبل أن يصطدم بها: موسمُ الحجّ يتبدّل كلَّ
// سنةٍ وتكتبه الموارد البشرية، فنصٌّ ثابتٌ في التطبيق يكذب بعد أشهر. ويُقرأ
// من أودو مرّةً كلّ عشر دقائق لا مع كلّ تحديث جلسة.
let RULES = { at: 0, val: null };
async function sessionRules() {
  if (RULES.val && Date.now() - RULES.at < 600000) return RULES.val;
  const val = { hajjFrom: "", hajjTo: "", sickCertHours: 72 };
  try {
    const [f, t] = await Promise.all([
      odoo.execKw("ir.config_parameter", "get_param", ["sharqia_portal.hajj_from"]),
      odoo.execKw("ir.config_parameter", "get_param", ["sharqia_portal.hajj_to"]),
    ]);
    val.hajjFrom = isoDate(f);
    val.hajjTo = isoDate(t);
  } catch (e) {
    console.warn("⚠️ تعذّرت قراءة قواعد الإجازات:", e.message);
  }
  RULES = { at: Date.now(), val };
  return val;
}

router.post("/login", loginLimiter, async (req, res, next) => {
  try {
    const { login, password } = req.body || {};
    if (!login || !password) throw badRequest("يرجى إدخال اسم المستخدم وكلمة المرور");
    // ⚠️ القفلُ يُسأل عنه قبل التحقّق من الكلمة: التحقّقُ نفسُه اشتقاقٌ
    //    بطيءٌ (bcrypt)، وسؤالُ المقفولِ عنه إنفاقٌ بلا طائل. ومصدرُ القفل
    //    أودو لا هذا الخادم — فالبابان يقرآن حالةً واحدة.
    if (await loginLocked(login)) {
      throw unauthorized(
        "الحساب مقفول مؤقتًا بعد محاولات دخول فاشلة. حاول بعد قليل أو راجع الموارد البشرية.");
    }
    let user = findByLogin(login);
    const ok = user && user.status === "active" && (await verifyPassword(user, password));
    if (!ok) {
      noteLoginFailed(login);          // بلا await — لا يؤخّر الردّ
      throw unauthorized("بيانات الدخول غير صحيحة");
    }
    // الدور والموظف المرتبط من Odoo (مصدر الحقيقة) — يجعل ترقية موظف إلى
    // «مدير قسم» في Odoo تسري عند أول دخول بلا انتظار مزامنة يدوية.
    user = (await syncRoleFromOdoo(login, { force: true })) || user;
    touchLastLogin(user.id);
    notifyOdooUserEvent(user.login);   // بلا await — لا يؤخّر الرد ولا يُفشله
    noteLoginOk(user.login);           // يمحو عدَّ المحاولات في أودو
    // ⚠️ ولا تُدفَع التجزئةُ ما دام الحاجزُ قائمًا. التجزئةُ هي مفتاحُ
    //    الباب الثاني (تطبيقُ الجوّال يُصادق على أودو)، فلو دُفعت تجزئةُ
    //    الكلمة الأوليّة لاستطاع صاحبُها الدخولَ من الجوّال وتخطّي الحاجز
    //    كلَّه — وهو الطريقُ الذي جاء الحاجزُ ليُغلقه.
    if (!user.mustChangePassword) {
      pushApiHash(user.login, password); // تجزئةُ واجهة أودو — انظر أعلاه
    }
    const token = signToken({ sub: user.id, role: user.role, login: user.login });
    setSessionCookie(res, token);
    const { passwordHash, ...safe } = user;
    safe.permissions = await sessionPerms(user.login);
    safe.rules = await sessionRules();
    res.json({ ok: true, user: safe });
  } catch (e) { next(e); }
});

router.post("/logout", (req, res) => {
  clearSessionCookie(res);
  res.json({ ok: true });
});

router.get("/me", requireAuth, async (req, res) => {
  // يوائم الدور مع Odoo مرة كل 5 دقائق كحدّ أقصى — فتغيير الدور يسري على
  // الجلسة الجارية عند أول تحديث للتطبيق، بلا إعادة تسجيل دخول.
  const fresh = await syncRoleFromOdoo(req.user.login);
  const user = { ...(fresh || req.user) };
  // ⚠️ والاستثناءاتُ تُرسَل مع كلّ تحديث لا عند الدخول وحده: الموظفُ يبقى
  // أيامًا بجلسةٍ واحدة، فلو حُملت مرّةً لبقي ما غيّرَته الموارد البشرية
  // اليومَ معطَّلًا حتى يخرج ويدخل — وهو لا يدري أنّ عليه ذلك.
  user.permissions = await sessionPerms(req.user.login);
  user.rules = await sessionRules();
  res.json({ user });
});


// POST /api/change-password { current, next } → يغيّرها الموظف بنفسه
//   كان زرّ «تغيير كلمة المرور» في التطبيق يعرض رسالةً ولا يفعل شيئًا، فلا
//   سبيل للموظف إلى تغيير كلمةٍ وصلته في رسالة إلا أن يطلب من الموارد
//   البشرية تصفيرها — فتبقى الكلمة المرسَلة عاملةً إلى الأبد.
router.post("/change-password", requireAuth, async (req, res, next) => {
  try {
    const current = String(req.body?.current || "");
    const nextPw = String(req.body?.next || "");
    if (!current || !nextPw) throw badRequest("أدخل كلمة المرور الحالية والجديدة.");
    if (nextPw.length < 8) throw badRequest("كلمة المرور الجديدة أقصر من ثمانية أحرف.");
    if (nextPw === current) throw badRequest("كلمة المرور الجديدة مطابقة للحالية.");

    const user = findByLogin(req.user.login);
    if (!user) throw unauthorized("الجلسة لم تعد صالحة.");
    // ⚠️ ولا تكون الجديدةُ هي الرقمَ الوظيفيَّ ولا اسمَ الدخول: الكلمةُ
    //    الأوليّةُ هي الرقمُ نفسُه، فمن «غيّرها» إليه لم يُغيّر شيئًا —
    //    ويظنّ أنّه فعل، ويبقى حسابُه مفتوحًا لكلِّ من يعرف رقمه.
    //    والمقارنةُ بلا حساسيّةٍ للحالة: «b5001» و«B5001» كلمةٌ واحدة.
    const same = (a, b) => !!a && !!b
      && String(a).trim().toLowerCase() === String(b).trim().toLowerCase();
    if (same(nextPw, user.login) || same(nextPw, user.empNo)) {
      throw badRequest("لا تصلح كلمةً جديدةً: هذه هي كلمتك الأولية (رقمك الوظيفي). اختر كلمة أخرى.");
    }
    // التحقّق من الحالية شرط: بلا هذا يغيّرها من جلس على جهازٍ مفتوح.
    if (!(await verifyPassword(user, current))) throw badRequest("كلمة المرور الحالية غير صحيحة.");

    // ⚠️ والحاجزُ يُرفع مع الكلمة في كتابةٍ واحدة: لو رُفع بنداءٍ ثانٍ
    //    وانقطع ما بينهما لبقي الموظفُ محبوسًا خلف حاجزٍ بكلمةٍ غيّرها
    //    فعلًا — فيُعيد تغييرَها ولا ينفتح له شيء.
    await setPassword(user.login, nextPw, { mustChange: false });
    // أودو يحتفظ بنسخةٍ من الكلمة لتُرسَل للموظف عند الحاجة، فتُخطَر
    // بالتغيير — وإلا أرسلت الموارد البشرية لاحقًا كلمةً لم تعد تعمل.
    // وهو كذلك ما يرفع الحاجزَ ويمحو عدَّ المحاولات في أودو.
    notifyOdooUserEvent(user.login, "password_changed");
    // ⚠️ وتُدفَع التجزئةُ الآن: دخولُ الحاجز لم يدفعها عمدًا (لئلّا يُفتح
    //    بابُ الجوّال بالكلمة الأوليّة)، فلولا دفعُها هنا لَبقي بابُ
    //    الجوّال مغلقًا على من غيّر كلمتَه حتى يدخل من البوابة مرّةً أخرى.
    pushApiHash(user.login, nextPw);
    res.json({ ok: true });
  } catch (e) { next(e); }
});

export default router;
