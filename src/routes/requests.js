// ===========================================================================
// routes/requests.js — إنشاء/متابعة/اعتماد الطلبات (محرّك الموافقات)
//   POST   /api/requests                 إنشاء طلب (توافق createRequest)
//   GET    /api/requests?scope=mine|inbox|all
//   GET    /api/requests/:id
//   POST   /api/requests/:id/approve     { note }
//   POST   /api/requests/:id/reject      { note }
//   POST   /api/requests/:id/comment     { text }
//   POST   /api/requests/:id/cancel
//   PATCH  /api/requests/:model/:id      (توافق updateRequest — تحديث عام)
// ===========================================================================
import { Router } from "express";
import { requireAuth } from "../middleware/auth.js";
import * as wf from "../lib/workflow.js";
import { dropUser } from "../lib/homeCache.js";
import { runAction, managerStageIsVacant, stageRoleIsVacant, ownsStageByDepartment, isLineManagerOf, approveCategoriesFor } from "../odooActions.js";

// أسماءُ أبواب الطلبات — بالرموز نفسها التي في أودو، لتخرج الرسالةُ بما
// يقرؤه المعتمِد لا برمزٍ داخليّ.
const CAT_AR = {
  leave: "الإجازات", attend: "الحضور", finance: "الطلبات المالية",
  custody: "العهد", transfer: "النقل", personal: "البيانات الشخصية",
  letters: "الخطابات", training: "التدريب", insurance: "التأمين",
  complaint: "الشكاوى", offboard: "إنهاء الخدمة", general: "طلب عام",
};
import { isTestMode, profileGateMode, generalGateOpen } from "../lib/settings.js";
import { badRequest, notFound, forbidden } from "../lib/errors.js";

const router = Router();
router.use(requireAuth);

// ⚠️ قواعدُ العمل تُردّ ٤٠٠ لا ٥٠٠: «لديك طلبٌ يتداخل»، و«الاضطرارية ليومها»،
// و«الاعتماد من داخل الموقع» — هذه رسائلُ للموظف لا أعطالُ خادم. وكانت تخرج
// ٥٠٠، فتختلط في السجلّ بالأعطال الحقيقية ويقرؤها التطبيقُ فشلًا غامضًا.
// وما كان عطلَ اتصالٍ بأودو يبقى ٥٠٠ كما هو — فلا يضيع إنذارُه.
const TRANSPORT = /ECONN|ETIMEDOUT|EAI_AGAIN|socket hang up|fetch failed|timeout|getaddrinfo|502|503|504|429/i;
function ruleError(e) {
  if (!e || e.status) return e;
  const msg = String(e.message || "");
  if (!msg || TRANSPORT.test(msg)) return e;
  return badRequest(msg);
}

// عند اكتمال طلب إجازة: أنشئ hr.leave في Odoo (مزامنة النتيجة)
async function syncToOdoo(reqObj, user) {
  if (reqObj.category === "leave" && reqObj.extra?.from && reqObj.extra?.to) {
    const r = await runAction("leave.create", {
      from: reqObj.extra.from, to: reqObj.extra.to,
      leaveTypeId: reqObj.extra.leaveTypeId || 1, reason: reqObj.title,
    }, { user });
    return { model: "hr.leave", ...r.data };
  }
  // الطلبات المالية (سلفة/مصروف) → hr.expense عند الاعتماد
  if (reqObj.category === "finance" && reqObj.extra?.amount) {
    const r = await runAction("expense.create", {
      title: reqObj.title, amount: reqObj.extra.amount, productId: reqObj.extra.productId,
    }, { user });
    return r.data;
  }
  return null; // بقية الأنواع تبقى في الـ backend (خطابات/عهد/تعاميم…) أو تُضاف لاحقًا
}

// ---------------------------------------------------------------------------
// لا طلبات قبل اكتمال الملف (100%): أساسية + شخصية + عهد. «تحديث البيانات»
// وحده مفتوح دائمًا — هو طريق الإكمال. ومن يرفع طلبًا عن غيره (المدير عن
// عضو فريقه) لا يُحاسَب بملفه هو.
// ---------------------------------------------------------------------------
const COMPLETION_EXEMPT = new Set(["تحديث البيانات"]);
async function assertProfileComplete(user, p) {
  if (profileGateMode() !== "block") return;
  if (COMPLETION_EXEMPT.has(String(p.service || "").trim())) return;
  // ⚠️ والطلبُ العامّ بابُ السؤال عن النقص نفسِه: أكثرُ ما ينقص الملفّاتَ
  //   بيدِ الموارد البشرية لا بيدِ الموظف (المدير المباشر، القسم، الرصيد)،
  //   فحبسُه عن هذا الباب حبسٌ بما لا يملك إصلاحه. والإعدادُ يُغلقه إن أرادت
  //   الإدارة: POST /api/settings/general-gate.
  if (String(p.category || "") === "general" && generalGateOpen()) return;
  const self = String(user.odooEmployeeId || "");
  const ben = String(p.beneficiaryId || "").replace(/^E/, "");
  if (ben && self && ben !== self) return;
  // ⚠️ قراءةٌ حيّة لا من الذاكرة المؤقتة: من أكمل بياناته قبل لحظةٍ يجب أن
  //   تُفتح له الطلبات الآن، لا بعد دقيقةٍ يظنّ فيها أن المنع لم يرتفع.
  const { data } = await runAction("employee.completion", { fresh: true }, { user });
  if (data?.complete) return;
  const missing = (data?.sections || []).flatMap((s) => s.missing).slice(0, 4);
  const err = forbidden(
    `ملفك مكتمل بنسبة ${data?.percent ?? 0}% — أكمله إلى 100% لتقديم الطلبات. `
    + (missing.length ? `الناقص: ${missing.join("، ")}. ` : "")
    + "حدّث بياناتك من «حسابي ← تحديث البيانات».");
  err.code = "PROFILE_INCOMPLETE";
  throw err;
}

router.post("/requests", async (req, res, next) => {
  try {
    const p = req.body || {};
    if (!p.service) throw badRequest("service مطلوب");
    // الإجازة السنوية وحدها تُخصم من الرصيد. والحارس هنا لا في الواجهة
    // فقط: من يرسل الطلب بغير الشاشة يتجاوز تحقّقها، والرصيد حقٌّ ماليّ
    // لا يُترك لأمانة المتصفّح.
    //
    // ونوعٌ بلا مخصَّص رصيدُه «بلا سقف» لا صفر (remaining = null)، فلا
    // يُمنع عليه شيء — وإلا رُفضت كل إجازةٍ سنوية قبل توزيع الأرصدة.
    if (/سنوي/.test(String(p.service || "") + " " + String(p.extra?.leaveType || p.leaveType || ""))) {
      const days = Number(p.extra?.days ?? p.days ?? 0);
      if (days > 0) {
        const { data } = await runAction("leave.balanceByType", {}, { user: req.user });
        const row = (data?.records || []).find((r) => /سنوي/.test(String(r.name || "")));
        const left = row && !row.unlimited && row.remaining != null ? Number(row.remaining) : null;
        if (left != null && days > left) {
          throw badRequest(
            `الرصيد غير كافٍ: المطلوب ${days} يوم والمتاح ${left}. ` +
            `الإجازة السنوية وحدها تُخصم من الرصيد.`);
        }
      }
    }
    // Odoo مصدر الحقيقة: في الوضع الحقيقي يُنشأ الطلب في Odoo؛ في الاختبار محليًا
    if (!isTestMode()) {
      await assertProfileComplete(req.user, p);
      const { data } = await runAction("request.create", p, { user: req.user });
      // كتابةٌ نجحت: لا يُردّ لصاحبها خزنُ إقلاعٍ أقدمُ منها.
      dropUser(req.user?.id);
      return res.status(201).json({ odooId: data.odooId, ...data });
    }
    const created = wf.createRequest({ user: req.user, payload: { ...p, idempotencyKey: undefined } });
    res.status(201).json({ odooId: created.id, ...created });
  } catch (e) { next(ruleError(e)); }
});

// أدوار مسموح لها بالاعتماد
const APPROVER_ROLES = ["manager", "hr", "hrm", "finance", "it", "admin"];

// النطاق يُشتق من الدور: الموظف يرى طلباته فقط مهما أرسل في الاستعلام.
//   all   = كل طلبات المنشأة (موارد بشرية/أدمن فقط)
//   inbox = ما ينتظر إجراء صاحب الجلسة (كل الأدوار المعتمِدة)
function allowedScope(user, asked) {
  if (asked === "all") return ["hr", "hrm", "admin"].includes(user.role) ? "all" : "mine";
  // صندوق الوارد مفتوح لكل دور: النطاق في odooActions هو الحارس، وهو يضع
  // في وارد الموظف العادي شيئًا واحدًا — مخالصته حين تبلغ مرحلة إقراره.
  if (asked === "inbox") return "inbox";
  return "mine";
}

// ⚠️ لا «نطاقَ» في القراءة المفردة بعد اليوم. كانت الدالّةُ هنا تمنح
// `scope=all` لكلِّ دورٍ يعتمد شيئًا — والنطاقُ «all» يُلغي شرطَ الملكية في
// أودو — فصار مديرُ قسمٍ يقرأ كلَّ طلبٍ في المنشأة بتبديل الرقم في الرابط.
// والإذنُ الآن يُحسَب من الطلب نفسِه (canReadRequest في odooActions): صاحبُه،
// أو مرافقٌ فيه، أو الموارد البشرية، أو معتمِدٌ في مرحلةٍ جاريةٍ أو مضت.

// ---------------------------------------------------------------------------
// فرض المرحلة على الخادم قبل تمرير الاعتماد إلى Odoo.
//   ⚠️ Odoo ينفّذ كل الاعتمادات بحساب الخدمة الواحد، و_can_act_current_stage
//   هناك تبدأ بـ (إن كان أدمن → اسمح) — فحساب الخدمة يتجاوزها دائمًا.
//   ⇒ هذا هو الحارس الحقيقي الوحيد. وصندوق الوارد نفسه مصدر الصلاحية:
//   ما لا يظهر في inbox لا يجوز اعتماده.
// ---------------------------------------------------------------------------
async function assertCanAct(user, id, verb = "الاعتماد", expectStage = null) {
  // المرحلة تُقرأ من الطلب نفسه لا من صندوق وارد المستخدم. كانت تُستنتج من
  // الوارد، فمن ليس الطلب في وارده تصير مرحلته null — ثم يمرّ الأدمن بلا
  // فحص إطلاقًا. وبها اعتمد شخصٌ واحد المراحلَ الثلاث: مرحلته، ومرحلة
  // الإدارة المالية، وإقرار الموظف بنفسه.
  const { data: rec } = await runAction("request.stage", { id }, { user });
  const stage = rec.stage;

  // ⚠️ الطلب المنتهي يُردّ برسالةٍ تقول ما جرى: كان يمرّ إلى أودو فيرفضه
  // بـ«لا يمكن اعتماد طلب في حالته الحالية» (خطأ ٥٠٠ غامض)، أو يُردّ بـ«تحرّك
  // الطلب» — وكلاهما لا يخبر المعتمِد أن اعتماده نجح أصلًا. فكان يعيد الضغط
  // ويظنّ التطبيق معلّقًا: وقع فعلًا في HR-REQ-00397، ضُغط الزرّ إحدى عشرة مرّة
  // بعد اعتمادٍ ناجح صدر به خطابه.
  const FINAL = { done: "اكتمل", rejected: "مرفوض", cancelled: "ملغى" };
  if (FINAL[rec.state])
    throw badRequest(`هذا الطلب ${FINAL[rec.state]} بالفعل — لا يحتاج ${verb} مرّةً أخرى.`);

  // ⚠️ تحصينٌ ضد الضغط المتكرّر: الواجهة ترسل المرحلة التي عرضتها، فإن كان
  // الطلب قد تحرّك بينهما رُدَّ الطلب. بدونه تُحوّل كل ضغطةٍ مرحلةً كاملة،
  // ويعبر الطلبُ مساره في ثوانٍ بيدٍ واحدة.
  if (expectStage != null && String(expectStage) !== String(rec.stageIndex))
    throw badRequest("تحرّك الطلب منذ أن فُتحت الشاشة — حدّثها وأعد المحاولة.");

  if (stage === "employee") {
    // إقرارٌ شخصي لا ينوب فيه أحد عن صاحبه — ولا الأدمن. وهو توقيعُ إبراء
    // ذمّة: من يوقّعه عن غيره يُسقط حقًّا ليس له.
    if (rec.empId && rec.empId === "E" + user.odooEmployeeId) return rec;
    throw forbidden("هذه المرحلة إقرارٌ شخصي لصاحب الطلب وحده");
  }

  // ⚠️ ومن يُدير الرجلَ فعلًا يعتمد مرحلةَ مديره مهما كان دورُه المسجَّل:
  //    كثيرٌ ممّن يُدير قسمًا أو فريقًا حسابُه بدور «موظف»، فشاشةُ «فريقي»
  //    ووارِدُه يعرضان له طلبات من تحته — ثمّ يُردّ عند الزرّ بـ«لا تملك
  //    صلاحية الاعتماد»، فيقف الطلبُ على مكتبٍ لا زرَّ فيه. والأدونُ يقبله
  //    أصلًا (`_actor_is_line_manager` يقرأ سلسلةَ الإدارة وإدارةَ القسم لا
  //    الدور)، فكان الخادمُ وحدَه يردّه.
  const isApprover = APPROVER_ROLES.includes(user.role);
  const standInManager = stage === "manager" && !isApprover
    && String(rec.empId) !== "E" + user.odooEmployeeId
    && await isLineManagerOf(user.odooEmployeeId, rec.empId);
  if (!isApprover && !standInManager) throw forbidden(`لا تملك صلاحية ${verb}`);
  // ⚠️ والبابُ من نطاقه لا من دوره: الدورُ يعطيه المرحلة، والنطاقُ يعطيه
  //   البابَ. فثلاثةٌ يحملون «موارد بشرية» يعتمد كلُّ واحدٍ منهم كلَّ شيء ما
  //   لم تُقسَّم الأبوابُ بينهم. وفارغٌ = بلا قصر، وهو الأصل.
  const myCats = await approveCategoriesFor(user.login);
  if (myCats.length && rec.category && !myCats.includes(rec.category))
    throw forbidden(
      `صلاحيتُك مقصورةٌ على: ${myCats.map((c) => CAT_AR[c] || c).join("، ")}`
      + ` — وهذا الطلب من باب «${CAT_AR[rec.category] || rec.category}».`);
  // ⚠️ كان هنا «إن كان أدمن فاسمح» — تجاوزٌ لكل ما تحته. والأدمن دورٌ تقنيّ
  // لا صاحبُ كل مرحلة: مرورُه من مرحلة الإدارة المالية يعني اعتمادَ مبلغٍ
  // بلا مراجعة من يملكها. فصار يخضع لقواعد الموارد البشرية نفسها: مرحلته
  // أو مرحلةٌ لا صاحب لها.
  if (stage === "manager") {
    // مديرُه فعلًا — سلسلةُ الإدارة أو إدارةُ قسمه — مهما كان دورُه المسجَّل
    if (standInManager) return rec;
    if (user.role === "manager") {
      if (String(rec.empId) === "E" + user.odooEmployeeId) throw forbidden("لا يمكنك اعتماد طلبك بنفسك");
      // ⚠️ ومديرًا لهذا الموظف بعينه لا لأيّ موظف: كان دورُ «مدير» وحده
      //   يكفي، فمديرُ المبيعات يعتمد مرحلةَ المدير لموظفٍ في التصنيع.
      //   والشاشةُ لا تعرض له إلا فريقه، لكنّ المنعَ في الشاشة ليس منعًا —
      //   ورقمُ الطلب يُرسل بغيرها.
      if (!(await isLineManagerOf(user.odooEmployeeId, rec.empId)))
        throw forbidden("هذا الطلب بانتظار المدير المباشر لصاحبه، ولست مديرًا له.");
      return rec;
    }
    // ⚠️ ومديرُ الموارد البشرية ينوب عن المدير المباشر لكلِّ موظّف — بقرارِ
    //    صاحبِ النظام (٢٤ ديسمبر ٢٠٢٦)، وشاشةُ «فريقي» تعرض له المنشأةَ
    //    كلَّها لذلك. ونيابتُه تُكتب في سجلّ الطلب باسمه، فيُعرف من اعتمد.
    //
    //    وثمنُها معلوم: رأيُ المدير المباشر في طلب موظفه هو سببُ وجود هذه
    //    المرحلة، فمن اعتمدها عنه أسقطها. فلتبقَ استثناءً يُستعمل عند
    //    الحاجة لا طريقًا معتادًا.
    //
    //    ولا ينوب عن أحدٍ في طلبِ نفسِه: النيابةُ عن المدير الغائب، ولا
    //    مديرَ يغيب عن صاحب الطلب إلّا وهو هو. والأدونُ يردّه كذلك،
    //    لكنّه يردّه برسالةٍ غامضة — فيُقال له هنا بصراحة.
    if (user.role === "hrm") {
      if (String(rec.empId) === "E" + user.odooEmployeeId)
        throw forbidden("لا يمكنك اعتماد طلبك بنفسك");
      return rec;
    }
    // مرحلةٌ بلا صاحب (الموظف بلا مدير، أو مديره بلا حساب يعتمد) تحبس الطلب
    // إلى الأبد: صاحبه لا يعتمد لنفسه وغيره ليست مرحلته. الموارد البشرية
    // والإدارة يفكّان الاحتباس — وهما من يقع عليهما البديل تنظيميًّا.
    if (["hr", "hrm", "admin"].includes(user.role) && await managerStageIsVacant(rec.empId)) return rec;
    throw forbidden("هذا الطلب بانتظار المدير المباشر");
  }
  if (user.role !== stage) {
    // ⚠️ ومديرُ الموارد البشرية يعتمد مرحلةَ «الموارد البشرية» كما يعتمد
    //    مرحلتَه: مصفوفةُ المراحل في الأدون تمنحه الاثنتين
    //    (STAGE_ROLES.hr = hr, hrm, admin)، وكان الخادمُ يقارن الدورَ
    //    بالمرحلة حرفًا بحرف فيردّه — فيرى الطلبَ في صندوقه ولا يعتمده.
    if (user.role === "hrm" && stage === "hr") return rec;
    // ومديرُ القسم صاحبِ المرحلة يعتمدها ولو لم يحمل دورَها: قرّرت الإدارة
    // أن اعتماد مرحلة التقنية عند مدير قسم تقنية المعلومات، ودورُه في
    // البوابة «مدير» لفريقه — ولا يحمل حسابٌ دورين.
    if (await ownsStageByDepartment(user.odooEmployeeId, stage)) return rec;
    // مرحلةٌ لا يحمل دورَها أحد (لا مستخدم مالية مثلًا) تحبس الطلب كما
    // تحبسه مرحلة المدير الشاغرة — والموارد البشرية والإدارة يفكّانها.
    if (["hr", "hrm", "admin"].includes(user.role) && await stageRoleIsVacant(stage)) return rec;
    throw forbidden(`هذا الطلب في مرحلة «${stage}» وليست مرحلتك`);
  }
  return rec;
}

router.get("/requests", async (req, res, next) => {
  try {
    const scope = allowedScope(req.user, req.query.scope);
    if (!isTestMode()) {
      const { data } = await runAction("request.list", { scope }, { user: req.user });
      return res.json(data);
    }
    res.json({ records: wf.listRequests(req.user, scope) });
  } catch (e) { next(e); }
});

router.get("/requests/:id", async (req, res, next) => {
  try {
    // Odoo مصدر الحقيقة: اقرأ منه أولًا (يقبل رقم Odoo أو رقم الطلب النصي)
    if (!isTestMode()) {
      const { data } = await runAction("request.read",
        { id: req.params.id }, { user: req.user });
      if (data) return res.json(data);
      // ⚠️ «غير موجود» لا «ممنوع»: رمزُ ٤٠٣ يُثبت للمجرِّب أنّ الرقمَ صحيحٌ
      //    فيَعُدّ ويجمع، و٤٠٤ لا يفرّق بين طلبٍ لغيره وطلبٍ لا وجود له.
      throw notFound("الطلب غير موجود");
    }
    const r = wf.getRequest(req.params.id);
    if (!r) throw notFound("الطلب غير موجود");
    res.json(r);
  } catch (e) { next(e); }
});

// ---------------------------------------------------------------------------
// الاسمُ هو التوقيع
//
// ⚠️ كان هنا حارسان يمنعان الاعتماد بلا صورة توقيعٍ محفوظة: واحدٌ لما يُصدر
//    خطابًا رسميًّا، وآخرُ لإقرار العامل على مخالصته. وقرّر صاحبُ النظام
//    (٢٥ ديسمبر ٢٠٢٦) إلغاءَ التوقيع المرسوم كلِّه: **اسمُ الموظف الكاملُ
//    هو توقيعُه** في كلِّ ما يُعتمد، وفي الخطابات كذلك.
//
// ⚠️ ولا شيءَ يضيع من السجلّ: الأدونُ يختم في خانة كلِّ مرحلةٍ اسمَ من
//    اعتمدها وتاريخَه ودخولَه (`_stamp_stage_signature`) منذ البداية،
//    والصورةُ وحدَها كانت تُضاف إليها. والمستنداتُ تطبع الاسمَ أصلًا
//    (`*_signed_by` في قوالب التقارير)، فلا تخرج ورقةٌ بخانةٍ فارغة.
//
// ⚠️ والصورُ المحفوظةُ لمن رسمها قبل اليوم تبقى كما هي ولا تُمحى — تُطبع
//    فوق الاسم إن وُجدت. فالإلغاءُ للإلزام لا للبيانات.
// ---------------------------------------------------------------------------


// ---------------------------------------------------------------------------
// ضغطةٌ واحدةٌ تصل أودو
//
// ⚠️ الاعتمادُ يمرّ بأودو على السحابة، وقد يتأخّر ثوانيَ: فيظنّ المعتمِدُ
//    الزرَّ معلّقًا ويضغطه ثانيةً وثالثة. وحارسُ `expectStage` يردّ الضغطةَ
//    الثانيةَ متى وصلت بعد أن تحرّك الطلب — لكنّ ضغطتين تخرجان معًا قبل أن
//    يتحرّك شيءٌ تمرّان كلتاهما، فتعبر مرحلتان بضغطةٍ واحدةٍ في النيّة.
//
// ⚠️ فالطلبُ الواحد لا يُعالَج إلّا مرّةً في آن: ما يصل في أثناء إجراءٍ جارٍ
//    يأخذ نتيجةَ ذلك الإجراء نفسِه — نجاحَه أو خطأه — ولا يخرج إلى أودو.
//    وبعد أن يستقرّ، تُقبل محاولةٌ جديدة: المنعُ على التزامن لا على الإعادة.
// ---------------------------------------------------------------------------
const actingOn = new Map();

function onceOnRequest(id, run) {
  const key = String(id || "");
  const running = actingOn.get(key);
  if (running) return running;
  const p = Promise.resolve().then(run)
    .finally(() => { if (actingOn.get(key) === p) actingOn.delete(key); });
  actingOn.set(key, p);
  return p;
}

router.post("/requests/:id/approve", async (req, res, next) => {
  try {
    if (!isTestMode()) {
      const data = await onceOnRequest(req.params.id, () => approveOnce(req));
      return res.json(data);
    }
    const r = await wf.approveRequest({
      user: req.user, id: req.params.id, note: req.body?.note || "",
      onSyncToOdoo: (obj) => syncToOdoo(obj, req.user),
    });
    res.json(r);
  } catch (e) { next(ruleError(e)); }
});

async function approveOnce(req) {
  // ⚠️ فحصُ المرحلة يُعيد سجلّ الطلب فيُستعمل بعده: كان فحصا التوقيع
  // يقرآن الطلب كاملًا من أودو، كلٌّ على حدة — قراءتان متطابقتان تكلّفان
  // نحو ثانيةٍ ونصف قِيست، قبل اعتمادٍ لا يكلّف ربعها. فكان المستخدم
  // يضغط «اعتماد» ويظنّه معلّقًا. وما يحتاجه الفحصان هو الخدمة والتصنيف
  // والحالة، وثلاثتها في سجلّ المرحلة أصلًا.
  const rec = await assertCanAct(req.user, req.params.id, "الاعتماد",
    req.body?.expectStage);
  // ⚠️ وصورةُ التوقيع تُقبَل ولا تُطلَب: من أرسلها من جهازٍ لم يُحدَّث بعد
  //    تُحفظ له كما كانت، ومن لم يُرسلها يمضي اعتمادُه — الاسمُ هو التوقيع.
  //    وتُحفظ قبل الاعتماد لا بعده: الخطاب يُولَّد داخل الاعتماد نفسه.
  if (req.body?.signature) {
    try {
      await runAction("me.signature", { image: req.body.signature }, { user: req.user });
    } catch (e) {
      // توقيعٌ لم يُحفظ لا يوقف اعتمادًا: صار زينةً لا شرطًا
      console.warn("⚠️ تعذّر حفظُ صورة التوقيع:", e?.message || e);
    }
  }
  // الموقعُ يمرّ كما أرسله الجهاز: الفحصُ في odooActions على الخادم.
  // و«before» حالُ الطلب قبل النداء — به يُعرف أتمَّ الاعتمادُ أم لا متى
  // سقط ردُّ أودو في الطريق (requestMovedFrom في odooActions).
  const { data } = await runAction("request.approve", {
    id: Number(req.params.id),
    before: { state: rec.state, stageIndex: rec.stageIndex },
    lat: req.body?.lat, lng: req.body?.lng, accuracy: req.body?.accuracy,
  }, { user: req.user });
  dropUser(req.user?.id);
  return data;
}

// ردّ المرافق في مهمّة عمل، أو ردّ مديره على انتدابه. الطرف يُستنتج من
// العلاقة على الخادم، فلا يقول العميل من هو.
router.post("/requests/:id/companion", async (req, res, next) => {
  try {
    const { data } = await runAction("mission.respond", {
      lineId: req.body?.lineId, accept: !!req.body?.accept, note: req.body?.note,
    }, { user: req.user });
    res.json(data);
  } catch (e) {
    next(e?.status ? e : badRequest(e?.message || "تعذّر تسجيل الردّ"));
  }
});

// طلب معلومات من صاحب الطلب، أو تصعيده — كلاهما بسببٍ مكتوب لا بضغطة
router.post("/requests/:id/note", async (req, res, next) => {
  try {
    const escalate = !!req.body?.escalate;
    await assertCanAct(req.user, req.params.id, escalate ? "التصعيد" : "طلب المعلومات");
    const { data } = await runAction("request.note", {
      id: Number(req.params.id), note: req.body?.note || "", escalate,
    }, { user: req.user });
    res.json(data);
  } catch (e) {
    next(e?.status ? e : badRequest(e?.message || "تعذّر إتمام الإجراء"));
  }
});

router.post("/requests/:id/reject", async (req, res, next) => {
  try {
    if (!isTestMode()) {
      const data = await onceOnRequest(req.params.id, async () => {
        const rec = await assertCanAct(req.user, req.params.id, "الرفض");
        const out = await runAction("request.reject", {
          id: Number(req.params.id),
          before: { state: rec.state, stageIndex: rec.stageIndex },
        }, { user: req.user });
        return out.data;
      });
      return res.json(data);
    }
    res.json(wf.rejectRequest({ user: req.user, id: req.params.id, note: req.body?.note || "" }));
  } catch (e) { next(e); }
});

// التعليق يذهب إلى محادثة الطلب في Odoo فيصل متابعيه، لا إلى ذاكرة المتصفح
// GET /api/requests/:id/letter → مستند الطلب الصادر (المخالصة/الخطاب) PDF
router.get("/requests/:id/letter", async (req, res, next) => {
  try {
    const { data } = await runAction("request.letterPdf",
      { id: req.params.id }, { user: req.user });
    const buf = Buffer.from(data.base64, "base64");
    res.setHeader("Content-Type", "application/pdf");
    // المستند نفسه لا يتغيّر ما دام مفتوحًا: تخزينٌ خاصّ بالمتصفّح دقائقَ
    // يجعل إعادة فتحه فوريّة، ولا يُشارَك مع مستخدمٍ آخر (private).
    res.setHeader("Cache-Control", "private, max-age=300");
    res.setHeader("Content-Disposition",
      `inline; filename*=UTF-8''${encodeURIComponent(data.name)}`);
    res.setHeader("Content-Length", buf.length);
    res.send(buf);
  } catch (e) {
    next(e?.status ? e : badRequest(e?.message || "تعذّر فتح المستند"));
  }
});

// تسجيل مبلغ المستحقات — الموارد البشرية تحسبه قبل تحويل المخالصة للمالية
router.post("/requests/:id/amount", async (req, res, next) => {
  try {
    if (isTestMode()) throw badRequest("غير متاح في وضع الاختبار");
    await assertCanAct(req.user, req.params.id, "تسجيل المبلغ");
    const { data } = await runAction("request.setAmount",
      { id: Number(req.params.id), amount: req.body?.amount }, { user: req.user });
    res.json(data);
  } catch (e) {
    next(e?.status ? e : badRequest(e?.message || "تعذّر تسجيل المبلغ"));
  }
});

router.post("/requests/:id/comment", async (req, res, next) => {
  try {
    const atts = Array.isArray(req.body?.attachmentIds) ? req.body.attachmentIds : [];
    // نصٌّ فارغ مقبول إن صحبه مرفق: من أرفق مستندًا قال ما أراد قوله.
    if (!req.body?.text && !atts.length) throw badRequest("text أو مرفق مطلوب");
    if (!isTestMode()) {
      const { data } = await runAction("request.comment",
        { id: req.params.id, text: req.body.text || "", attachmentIds: atts },
        { user: req.user });
      return res.json(data);
    }
    res.json(wf.commentRequest({ user: req.user, id: req.params.id, text: req.body.text }));
  } catch (e) { next(e); }
});

// ⚠️ إلى أودو لا إلى المخزن المحلّيّ: كان هذا المسارُ وحدَه بين أخواته يذهب
// إلى `wf` — والطلباتُ كلُّها في أودو، فلا يجد الرقمَ فيرمي خطأً عاديًّا (لا
// AppError) يصير 500. والمخزنُ المحلّيّ يبقى لوضع الاختبار كبقيّة المسارات.
router.post("/requests/:id/cancel", async (req, res, next) => {
  try {
    if (!isTestMode()) {
      const { data } = await runAction("request.cancel",
        { id: req.params.id, reason: req.body?.reason || req.body?.note || "" },
        { user: req.user });
      return res.json(data);
    }
    res.json(wf.cancelRequest({ user: req.user, id: req.params.id }));
  } catch (e) {
    // ⚠️ الرمزُ يُترجَم إلى خطأٍ معروفٍ للمعالج: معالجُ الأخطاء لا يقرأ
    //    `status` إلّا من AppError، فخطأٌ عاديٌّ عليه رمزٌ يخرج 500 — وهو
    //    عينُ العيب الذي نُصلحه هنا.
    const st = Number(e?.status) || 0;
    const msg = e?.message || "تعذّر إلغاء الطلب";
    next(st === 404 ? notFound(msg) : st === 403 ? forbidden(msg) : badRequest(msg));
  }
});

// توافق updateRequest("model", id, values) — تحديث عام على الطلب المحلي
router.patch("/requests/:model/:id", (req, res, next) => {
  try {
    const r = wf.getRequest(req.params.id);
    if (!r) throw notFound("الطلب غير موجود");
    // تحديث آمن للحقول المسموحة فقط
    const values = req.body?.values || {};
    const allowed = ["title", "desc", "priority", "extra"];
    const patch = {};
    for (const k of allowed) if (k in values) patch[k] = values[k];
    res.json({ odooId: req.params.id, ...patch });
  } catch (e) { next(e); }
});

export default router;
