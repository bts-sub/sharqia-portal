// ===========================================================================
// tools/regression.mjs — حارسُ التصليحات: يسقط إن عاد شيءٌ منها.
//
// ⚠️ لماذا هذا الملفُّ موجود: تصليحاتُ ٣.١٢٤–٣.١٢٦ ضاعت كلُّها مرّةً
//    واحدة، لا بخطأٍ في الكود بل لأنّ ملفًّا متعقَّبًا أُعيد إلى نسخةٍ
//    أقدم — ولم يشتكِ شيء. والنسخةُ في package.json ظلّت تقول إنّ
//    التصليحات موجودة، لأنّ فرعًا آخرَ استعمل الرقمَ نفسَه.
//
//    فالحارسُ يقرأ **الأثرَ** لا الرقم: لكلِّ تصليحٍ علامةٌ في الحزمة أو
//    في المصدر، وغيابُها سقوط. وهذا هو الفحصُ الذي كان سيكشف الضياع
//    يومَ وقع.
//
// التشغيل:  node tools/regression.mjs [جذر-المشروع]
// الخروج:   0 إن مرّ الكلّ، 1 إن سقط شيء.
// ===========================================================================
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.argv[2] || process.cwd();
const read = (p) => {
  try { return fs.readFileSync(path.join(ROOT, p), 'utf8'); }
  catch { return null; }
};

const BUNDLE = read('public/index.html');
const SERVER = read('src/server.js');
const ACTIONS = read('src/odooActions.js');
const HOME = read('src/routes/home.js');
const USERS = read('src/routes/users.js');
const WIPE = read('public/sq-wipe.js');
const SCHED = read('public/schedule.js');

const results = [];
/**
 * @param {string} id   رقمُ البند أو اسمُه كما في تقرير المالك
 * @param {string} what ما يضمنه هذا الفحص بالعربية
 * @param {Array<[string, boolean]>} conds كلُّ شرطٍ واسمُه
 */
function check(id, what, conds) {
  const failed = conds.filter(([, okk]) => !okk).map(([n]) => n);
  results.push({ id, what, ok: failed.length === 0, failed });
}
const has = (src, needle) => !!src && src.includes(needle);
const countOf = (src, needle) => (src ? src.split(needle).length - 1 : 0);

// ── الملفّات نفسُها موجودة ────────────────────────────────────────────
check('files', 'الملفّاتُ التي يقوم عليها كلُّ ما بعدها موجودة', [
  ['public/index.html', !!BUNDLE],
  ['src/server.js', !!SERVER],
  ['src/odooActions.js', !!ACTIONS],
  ['src/routes/home.js موجودٌ ومُتعقَّب', !!HOME],
  ['public/nav-url.js', !!read('public/nav-url.js')],
  ['public/sq-wipe.js', !!WIPE],
]);

// ── الإرجاع: ما ضاع مرّةً لا يضيع صامتًا ──────────────────────────────
// ⚠️ هذه الأربعةُ هي بعينها ما سقط: الملفّان الجديدان نجَوَا لأنّهما غيرُ
//    متعقَّبَين، وسطورُ تركيبهما في server.js (وهو متعقَّب) ذهبت — فبقي
//    home.js بلا app.use و nav-url.js بلا <script>.
check('restore', 'إقلاعُ ٣.١٢٦.٠ مُركَّبٌ لا موجودٌ فقط', [
  ['server.js يُركّب homeRoutes', has(SERVER, 'homeRoutes')],
  ['server.js يحقن nav-url.js', has(SERVER, '/nav-url.js')],
  ['server.js يحقن schedule-entry.js', has(SERVER, '/schedule-entry.js')],
  ['server.js يحقن sq-wipe.js', has(SERVER, '/sq-wipe.js')],
  ['server.js يحقن عمودَ سطح المكتب', has(SERVER, 'sq-wide')],
  ['الحزمةُ تُقلع بـ/api/home', has(BUNDLE, '/api/home')],
  ['home.js يَقسم الردَّ أقسامًا معزولة', has(HOME, 'part(')],
]);

// ── البند ١: بياناتُ حسابٍ لا تبقى بعده ───────────────────────────────
check('1', 'الخروجُ وتبديلُ الحساب يمسحان كلَّ ما لحسابٍ على الجهاز', [
  ['sq-wipe.js يُعرّف window.Sq9wipe', has(WIPE, 'window.Sq9wipe')],
  ['يمسح مخزونَ الإقلاع sq.boot.', has(WIPE, 'sq.boot.')],
  ['يمسح المسوّدات sq-draft-', has(WIPE, 'sq-draft-')],
  ['يمسح sq_nav', has(WIPE, 'sq_nav')],
  ['يجمع المفاتيحَ قبل الحذف (لا حذفٌ أثناء المرور)', has(WIPE, 'keys.push')],
  ['الخروجُ في الحزمة ينادي Sq9wipe', has(BUNDLE, 'window.Sq9wipe?window.Sq9wipe()')],
  ['الدخولُ ينادي Sq9wipe باسم الداخل', has(BUNDLE, 'window.Sq9wipe(S&&(S.login||S.id))')],
  ['مخزونُ الإقلاع لا يحفظ قائمةَ المستخدمين', has(BUNDLE, '{users:[]}')],
  ['الكتابةُ تمسح مخزونَ أيِّ حسابٍ آخر', has(BUNDLE, 'x9.indexOf("sq.boot.")===0&&x9!==kk9')],
]);

// ── البند ٢: الحالةُ النهائيّة ────────────────────────────────────────
check('2', 'الطلبُ المنتهي ١٠٠٪ ولا «لدى» له', [
  ['البطاقة: النهائيُّ مئةٌ دائمًا',
    has(BUNDLE, 'Sq9F=e.status==="done"||e.status==="rejected"||e.status==="cancelled"')],
  ['التفاصيل: النهائيُّ مئةٌ دائمًا',
    has(BUNDLE, 'g=(s.status==="done"||s.status==="rejected"||s.status==="cancelled")?100')],
  ['المرفوضُ يسمّي مرحلتَه', has(BUNDLE, 'رُفض في مرحلة: ')],
  ['المنتهي يقول «اكتمل»', has(BUNDLE, '"اكتمل"')],
  ['لا «لدى» على منتهٍ', !has(BUNDLE, '["لدى: ",Ut[i]||"—"]')],
  ['شارةُ «موافقة المرافقين» موجودة (لا تسقط إلى «مسودة»)',
    has(BUNDLE, 'companions:{ar:"بانتظار موافقة المرافقين"')],
  ['شارةُ مدير الموارد البشرية موجودة', has(BUNDLE, 'hrm:{ar:"بانتظار مدير الموارد البشرية"')],
  ['شارةُ إقرار الموظف موجودة', has(BUNDLE, 'employee:{ar:"بانتظار إقرارك"')],
]);

// ── البند ٣: تكرارُ إشعار الوردية ─────────────────────────────────────
check('3', 'إشعارُ الوردية المفتوحة واحدٌ للوردية الواحدة', [
  ['الحارسُ يسأل القاعدةَ لا الذاكرةَ وحدَها', has(ACTIONS, 'openShiftAlreadySent')],
  ['المفتاحُ: العنوانُ + المستخدمُ + وقتُ الحضور', has(ACTIONS, 'OPEN_SHIFT_TITLE')],
  ['يُسأل بـsearch_count قبل الكتابة',
    has(ACTIONS, '"sharqia.portal.notification", "search_count"')],
  ['تعذُّرُ السؤال يمنع الكتابة لا يسمح بها',
    has(ACTIONS, 'إشعارٌ ناقصٌ أهونُ من ثمانمئةِ مكرَّر')],
]);

// ── البند ٤: عدّادُ الإشعارات ─────────────────────────────────────────
check('4', 'عدّادُ الإشعارات مصدرُه الـAPI وحدَه', [
  ['الدورةُ الدوريّةُ تستبدل لا تدمج',
    has(BUNDLE, 'notifs:n9,announcements:An7q.slice(),replace:!0')],
  ['لم يبقَ دمجٌ في الدورة',
    !has(BUNDLE, 'notifs:n9,announcements:An7q.slice(),replace:!1')],
]);

// ── البند ٥: نموذج الإجازة ────────────────────────────────────────────
check('5', 'نموذجُ الإجازة يقول ما ينقصه تحت كلِّ حقل، ولا يُرسَل ناقصًا', [
  ['خطأٌ محسوبٌ لكلِّ حقل', has(BUNDLE, 'Sq9fe=Z?{')],
  // ⚠️ ويُعرَض **بعد لمس الحقل** لا قبله: الحقولُ عليها نجمةٌ أصلًا،
  //   وحُمرةٌ على نموذجٍ لم يُلمَس إنذارٌ بلا ذنب (بطلب المالك).
  ['تحت تاريخ البداية', has(BUNDLE, 'Sq9err(Sq9fe.from,"from")')],
  ['وتحت تاريخ النهاية', has(BUNDLE, 'Sq9err(Sq9fe.to,"to")')],
  ['وتحت سبب الإجازة', has(BUNDLE, 'Sq9err(Sq9fe.desc,"desc")')],
  ['وتحت رقم الاتصال', has(BUNDLE, 'Sq9err(Sq9fe.contact,"contact")')],
  ['وتحت إقرار التوقيع', has(BUNDLE, 'Sq9err(Sq9fe.sign,"sign")')],
  ['النهايةُ لا تسبق البداية (min + فحص)',
    has(BUNDLE, 'min:p.from||void 0') && has(BUNDLE, 'تاريخُ النهاية يسبق تاريخَ البداية')],
  ['الجوّال ٠٥ وعشرةُ أرقام', has(BUNDLE, '/^05[0-9]{8}$/')],
  ['required على الإجباريّ', has(BUNDLE, 'type:"date",required:!0,"aria-required":"true"')],
  // (صار «الرصيد المتاح» → «المتبقي بعد الطلب»: الرقمُ الذي يعني الموظفَ
  //  هو ما يبقى له، لا ما كان له قبل الطلب.)
  ['عدد الأيام والمتبقي معروضان',
    has(BUNDLE, 'children:"عدد الأيام"') && has(BUNDLE, 'children:"المتبقي بعد الطلب"')],
  ['زرُّ الإرسال يتعطّل حتى يكتمل', has(BUNDLE, 'disabled:y||Sq9hold')],
  ['ومعه ما بقي، مُسمًّى لا مُحالًا عليه', has(BUNDLE, '"بقي: "+Sq9left.map(k9=>Sq9nm[k9])')],
  ['والفحصُ نفسُه في الخادم', has(ACTIONS, 'function assertLeaveShape(params)')],
  ['ومُركَّبٌ في مسار الإنشاء', has(ACTIONS, 'assertLeaveShape(params);')],
]);

// ── طلباتُ المالك على شاشة الطلب ──────────────────────────────────────
check('form', 'نموذجُ الطلب: عنوانٌ مكتوب، وتاريخان متجاوران، وبلا إنذارٍ قبل اللمس', [
  // (انكماشُ التاريخين انتقل إلى عقد [form2] بعد أن صار الصفُّ يلتفّ)
  ['العنوانُ يُبنى من اسم الخدمة في الشاشة',
    has(BUNDLE, 'title:e.indexOf("طلب ")===0?e:"طلب "+e')],
  ['ولا يُعرض حقلًا أصلًا — يُبنى ويُرسَل بلا عرض', !has(BUNDLE, 'label:"عنوان الطلب"')],
  ['الخطأُ لا يظهر قبل لمس حقله', has(BUNDLE, 'Sq9err=(m9,k9)=>m9&&Sq9tc[k9]?')],
  ['واللمسُ يُعلَّم من المُعالجَين المشترَكين', has(BUNDLE, 'Sq9tch=C=>Sq9stc(')],
  ['ورقمُ الاتصال ومربّعُ الإقرار يُعلِّمان نفسيهما',
    has(BUNDLE, 'Sq9tch("contact")') && has(BUNDLE, 'Sq9tch("sign")')],
  ['والباقي يُقال رماديًّا عند الزرّ', has(BUNDLE, '"بقي: "+Sq9left.map(k9=>Sq9nm[k9])')],
  ['ولا إحالةَ إلى «علامةٍ حمراء»', !has(BUNDLE, 'أكمِل ما عليه علامةٌ حمراءُ أعلاه')],
]);

check('draft', 'المسوّدةُ تبقى بعد إغلاق التطبيق، وتُمسح مع الحساب', [
  ['تُحفظ في localStorage', has(BUNDLE, 'localStorage.setItem("sq-draft-"+e')],
  ['وتُقرأ منه', has(BUNDLE, 'localStorage.getItem("sq-draft-"+e')],
  ['ولم تبقَ في sessionStorage', !has(BUNDLE, 'sessionStorage.setItem("sq-draft-"+e')],
  ['والمسحُ يبلغها هناك', has(WIPE, 'k.indexOf(DRAFT) === 0')],
]);

check('switch-user', 'تبديلُ الحساب لا يُظهر بياناتِ من سبق', [
  ['الخروجُ يُعيد فتحَ التطبيق', has(BUNDLE, 'const Sq9re=()=>{try{location.replace("/")}catch(e9){}}')],
  ['بعد إتمام نداء الخروج لا قبلَه', has(BUNDLE, 'oe.logout().catch(()=>{}).then(Sq9re,Sq9re)')],
]);

check('tabs', '«مهامي» رُفعت من الشريط السفليّ وبابُها باقٍ', [
  ['لا تبويبَ للمهام', !has(BUNDLE, '{k:"tasks",l:"مهامي"')],
  ['وبطاقةُ «المهام والجدول» كما هي', has(read('public/schedule-entry.js') || '', 'المهام والجدول')],
]);

check('cancel-odoo', 'الإلغاءُ يبلغ أودو أو لا يقع', [
  ['لا إلغاءَ بلا معرّفٍ في أودو', has(BUNDLE, 'غير مرتبطٍ بسجلٍّ في أودو')],
  ['والحالةُ تُقرأ بعده من الخادم', has(BUNDLE, 'o({type:"MERGE_REQ",req:ic(r9)});return')],
  ['والزرُّ على الملكيّة لا على الدور', !has(BUNDLE, 'a==="employee"&&h&&r.jsx(X,{kind:"danger"')],
  // ⚠️ `action_cancel` في أودو بلا `return`، فيردّ ٢٠٠ بلا `result` فيرمي
  //   العميلُ «لم يصل ردٌّ مقروء» — والإلغاءُ قد تمّ. فالحكمُ للسجلّ.
  ['والحكمُ للسجلّ لا للردّ', has(ACTIONS, 'const cancelled = async () => {')],
  ['ويُعدّ نجاحًا إن صار cancelled', has(ACTIONS, 'الإلغاء تمّ رغم ردٍّ غير مقروء')],
]);

check('form2', 'التاريخان لا يفيضان، والمسوّدةُ تُرى، والعددُ لا يكذب', [
  // (التفافُ الصفوف وحدُّها الأدنى صارا في عقد [two-col]، وقد عمّا كلَّ
  //  صفٍّ ذي حقلين لا التواريخَ وحدَها)
  ['بطاقةُ المركز تقول وصفَها لا عددًا لا يطابقها', has(BUNDLE, 'v.desc?r.jsx("div"')],
  ['والعددُ يبقى لبطاقة التصنيف وحدَها',
    has(BUNDLE, ':v.count>0?r.jsxs("div"')],
  ['المسوّداتُ تُعرَض في «طلباتي»', has(BUNDLE, 'children:"مسوّدات لم تُرسَل"')],
  ['بزرٍّ يُكملها', has(BUNDLE, 'children:"أكمِل"')],
  ['وآخرَ يحذفها', has(BUNDLE, '"aria-label":"حذف المسوّدة"')],
  ['ومكتوبٌ أنّها لم تصل أحدًا', has(BUNDLE, 'ولم تصل أحدًا بعد')],
]);

check('minicard', 'الرئيسيةُ تعرض البطاقةَ نفسَها مصغَّرةً، والاسمُ مرّةً واحدة', [
  ['مكوّنٌ مستقلٌّ للبطاقة المصغَّرة', has(BUNDLE, 'function SqMiniCard({go:e})')],
  ['ويُستعمَل مكانَ الشريط القديم', has(BUNDLE, 'N.smartAtt?r.jsx(p1,{go:e}):r.jsx(SqMiniCard,{go:e})')],
  ['فيه رمزُ الاستجابة', has(BUNDLE, 'd&&d.linkQr?r.jsx("div",{"aria-label":"رمز البطاقة"')],
  ['وزرُّ المشاركة', has(BUNDLE, 'r.jsx("button",{onClick:sh9,style:btn9,children:"مشاركة"})')],
  ['وزرُّ حفظ جهة الاتصال', has(BUNDLE, 'children:"حفظ جهة اتصال"')],
  ['والحرفُ الأوّلُ من اسمه هو', has(BUNDLE, 'ini9=String(nm9).trim().charAt(0)||"؟"')],
  ['والشريطُ العلويُّ «مرحبًا بك» بلا اسمٍ ولا مسمًّى',
    has(BUNDLE, 'textOverflow:"ellipsis"},children:"مرحبًا بك"})')],
  ['ولا يُكرَّر الاسمُ في رأس الرئيسية',
    !has(BUNDLE, 'children:N.shortName||N.name}),r.jsx("div",{style:{fontSize:12,color:t.onBrandMut')],
]);

check('eos', 'حاسبةُ مكافأة نهاية الخدمة — داخل التطبيق بلا طلبٍ ولا رابطٍ خارجيّ', [
  ['الحاسبةُ صفحةٌ بمصدرٍ مقروء', !!read('public/eos.js') && !!read('public/eos.html')],
  ['ومدخلُها طبقةٌ لا انتقال', !!read('public/eos-entry.js')],
  ['والمسارُ محروسٌ بالجلسة', has(SERVER, 'app.get("/eos", requireAuth')],
  ['والمدخلُ يُحقَن كإخوته', has(SERVER, '/eos-entry.js')],
  ['وبطاقتُها أوّلَ «إنهاء الخدمة»', has(BUNDLE, 'children:"حاسبة مكافأة نهاية الخدمة"')],
  ['تفتح الطبقةَ لا صفحةً أخرى', has(BUNDLE, 'window.SQ_openEos')],
  ['ولا تحفظ شيئًا ولا ترسله',
    !/localStorage|sessionStorage|method:\s*["']POST/.test(read('public/eos.js') || '')],
  ['والمادةُ ٨٥ مطبَّقةٌ بحدودها', has(read('public/eos.js') || '', 'if (years < 10) return 2 / 3;')],
  ['والمادةُ ٨٠ بلا مكافأة', has(read('public/eos.js') || '', 'if (reason === "art80") return 0;')],
  ['والتنبيهُ أنّ الحساب تقديريّ',
    has(read('public/eos.js') || '', 'والمبلغ النهائي تحدّده الموارد البشرية')],
  // ⚠️ بلا هذا الاستثناء يخدم معالجُ التنقّل صفحةَ التطبيق مكانَ الحاسبة،
  //   فتظهر الطبقةُ وفيها التطبيقُ مرّةً ثانية — وقع فعلًا في أوّل فحص.
  ['ومستثناةٌ من عامل الخدمة', has(read('public/sw.js') || '', 'url.pathname === "/eos"')],
]);

check('ios-dates', 'حقلُ التاريخ سطرٌ كاملٌ على الشاشة الضيّقة — بقاعدةٍ لا بقياس', [
  // ⚠️ `flexWrap` و`minWidth` قيسا سليمَين في متصفّحِ سطحِ مكتبٍ بعرض ٣٩٠
  //   وسقطا على آيفون حقيقيّ: Safari يعطي `input[type=date]` عرضًا أصليًّا
  //   يفرضه مُنتقيه. فالقاعدةُ بـ`!important` تغلب السماتِ المضمّنة.
  ['ورقةُ أنماطٍ تُحقَن للشاشة الضيّقة', has(SERVER, 'id=\\"sq-date-fit\\"')],
  // ⚠️ وقاعدةُ عمودِ سطحِ المكتب سليمةٌ معها: إدراجُ كتلةِ التاريخ شقّ
  //   تعريفَ WIDE_CSS نصفين في ٣.١٦٢.٠ فخرجت `<style id="sq-wide">`
  //   مفتوحةً بلا إغلاق، وابتلعت قاعدةَ التاريخ داخلها — فسقطت القاعدتان
  //   معًا. والعقدُ يمسك هذا: كلُّ ورقةٍ تُغلَق بـ`</style>`.
  ['وقاعدةُ العمود الواسع سليمةٌ غيرُ مشقوقة',
    has(SERVER, 'div[style*=\\"max-width: 440px\\"]{max-width:860px!important}}</style>')],
  ['وكلُّ ورقةٍ مُغلَقة', (SERVER || '').split('</style>').length - 1 >= 2],
  ['كلُّ حقلٍ سطرٌ كامل', has(SERVER, 'flex:1 1 100%!important')],
  ['والمُحدِّدُ على البنية لا على نصِّ السمة', has(SERVER, 'div:has(> label > input')],
  ['ومظهرُه الأصليُّ منزوع', has(SERVER, '-webkit-appearance:none!important')],
  ['ومُركَّبةٌ في سلسلة الحقن', has(SERVER, 'withDateFit(')],
  ['وفي صفحة الحاسبة كذلك', has(read('public/eos.html') || '', '-webkit-appearance:none')],
]);

check('avatar', 'صورةُ أودو المولَّدة ليست صورةَ الموظف', [
  // ⚠️ أودو يُولّد SVG فيه حرفٌ على خلفيّةٍ ملوّنة لمن لا صورةَ له، وكان
  //   يُرسَل ويُعرض — فيرى الموظفُ «A» على أخضرَ مكان صورته.
  ['الـSVG المولَّد يُردّ فارغًا', has(ACTIONS, 'if (h0.startsWith("PHN2Z") || h0.startsWith("PD94bWw")) return "";')],
  ['فيظهر أوّلُ حرفٍ من اسمه', has(BUNDLE, 'ini9=String(nm9).trim().charAt(0)||"؟"')],
]);

check('leave-form', 'نموذجُ الإجازة: ما لا يُملأ لا يُعرض حقلًا', [
  ['سطرُ معلوماتٍ بدل ثلاثة حقولٍ معطَّلة', has(BUNDLE, 'رقم الطلب يُنشأ بعد الإرسال')],
  ['ولا عنوانَ طلبٍ في أيّ خدمة', !has(BUNDLE, 'label:"عنوان الطلب"')],
  ['ولا أولويّة في أيّ خدمة', !has(BUNDLE, 'O,{label:"الأولوية"')],
  ['و«أثناء الإجازة» تُطوى', has(BUNDLE, 'أثناء الإجازة (اختياري)')],
  ['ومقفولةٌ افتراضيًّا', has(BUNDLE, '[Sq9op,Sq9sop]=z.useState(!1)')],
  ['و«المتبقي بعد الطلب» يُعرض', has(BUNDLE, 'children:"المتبقي بعد الطلب"')],
  ['ويُقفل الإرسالَ إن لم يكفِ', has(BUNDLE, 'bal:"الرصيد لا يكفي"')],
  ['«مشاركة» تفتح البطاقةَ الكاملة', has(BUNDLE, 'sh9=ev=>')],
  ['و«بطاقتي» رُفع من المربّعات', !has(BUNDLE, '["بطاقتي",Fr,()=>e({name:"idcard"})]')],
]);

check('account', '«حسابي»: بياناتي والإعدادات بابان لا تسعةُ بطاقات', [
  ['صفحةُ «بياناتي»', has(BUNDLE, 'function SqMyData({go:e})')],
  ['وصفحةُ «الإعدادات»', has(BUNDLE, 'function SqPrefs({go:e})')],
  ['ومساراهما مُركَّبان',
    has(BUNDLE, '"myData"?q=r.jsx(SqMyData') && has(BUNDLE, '"prefs"?q=r.jsx(SqPrefs')],
  ['وبطاقاتُ حسابي المنقولةُ مخفيّة',
    has(BUNDLE, '!1&&r.jsxs(A,{onClick:()=>e({name:"workData"})')
    && has(BUNDLE, '!1&&r.jsxs(A,{onClick:()=>e({name:"personalData"})')
    && has(BUNDLE, '!1&&r.jsx(SqSettings,{})')],
  ['وبابُ «بياناتي» ظاهر', has(BUNDLE, 'children:"بياناتي"')],
  ['وبابُ «الإعدادات» ظاهر', has(BUNDLE, 'children:"الإعدادات"})')],
  // البند ١د: ما تكرّر يُرفع — حالتُه في بطاقة الاسم أو داخل «بياناتي»
  ['وشريطُ الاكتمال مرفوعٌ من حسابي', has(BUNDLE, '!1&&r.jsx(SqDone,{go:e})')],
  ['و«الدور الحالي» مرفوع',
    has(BUNDLE, '!1&&r.jsxs("div",{style:{textAlign:"center",fontSize:11,color:t.textMut,marginTop:14}')],
  ['و«العهد الحالية» مرفوعةٌ من حسابي', has(BUNDLE, '!1&&r.jsx(Dn,{title:"العهد الحالية"')],
]);

check('leave-alt', '«البديل أثناء الإجازة» بالاسم الذي يفهمه الموظف', [
  ['عنوانُ القسم', has(BUNDLE, 'children:"البديل أثناء الإجازة (اختياري)"')],
  ['واسمُ الحقل', has(BUNDLE, 'r.jsx(O,{label:"البديل"')],
  ['ولم يبقَ الاسمُ القديم', !has(BUNDLE, 'label:"المسؤول أثناء الإجازة"')],
]);

check('eos-brief', 'الحاسبةُ تقول الخلاصةَ لا طريقةَ الحساب', [
  ['لا تفصيلَ للخمس الأُوَل', !has(read('public/eos.js') || '', 'أوّل خمس سنوات')],
  ['ولا لجزء السنة', !has(read('public/eos.js') || '', 'جزءُ السنة محسوبٌ بنسبته')],
  ['والخلاصةُ ثلاثةُ سطور',
    has(read('public/eos.js') || '', '["مدّة الخدمة"')
    && has(read('public/eos.js') || '', '["نسبةُ الاستحقاق حسب السبب"')
    && has(read('public/eos.js') || '', '["المبلغ المستحق"')],
  ['وأداةُ مقارنة الطرق موجودة', !!read('tools/eos-compare.mjs')],
]);

// ⚠️ طريقةُ المدّة تُحرَس هنا لا في الحاسبة وحدَها: فرقُ قِرشَينِ عن قوى
//   يُسقط الثقةَ في الشاشة كلِّها، والرجوعُ إلى ÷٣٦٥ خطأٌ لا يظهر بالنظر.
check('eos-qiwa', 'المدّةُ بطريقة قوى: يومُ النهاية محسوبٌ والسنةُ ٣٦٠ يومًا', [
  ['يومُ النهاية داخلٌ في المدّة',
    has(read('public/eos.js') || '', 'b.getDate() + 1')],
  ['والسنةُ = سنوات + شهور÷١٢ + أيام÷٣٦٠',
    has(read('public/eos.js') || '', 't.y + t.m / 12 + t.d / 360')],
  ['ولا قسمةَ مجموعِ الأيّام على ٣٦٥',
    !has(read('public/eos.js') || '', 'days / 365')],
  ['والعرضُ من المدّةِ نفسِها لا من حسابٍ ثانٍ',
    has(read('public/eos.js') || '', '["مدّة الخدمة", r.durText]')],
  ['ومثالُ قوى مثبَّتٌ في الفحص',
    has(read('tools/eos-check.mjs') || '', '8005.56')],
]);

// ⚠️ التحديثُ الذاتيُّ يُحرَس كلُّه: موظفٌ عالقٌ على نسخةٍ قديمة لا يشتكي
//   من «التحديث»، بل من عيبٍ أُصلح سلفًا — فيُبحث عنه في الكود ولا يُوجد.
// ⚠️ الطلبُ يُرفع فيظهر: القائمةُ تُقرأ من مخزونِ إقلاعٍ عمرُه يوم، ولا
//   يُحدَّث إلّا عند تركيب الشاشة — فكان المرفوعُ لا يُرى حتى يُغلق التطبيق.
check('fresh-after-submit', 'الطلبُ يظهر في «طلباتي» فور رفعه', [
  ['ملفُّ التحديث موجودٌ ومحقون',
    !!read('public/sq-fresh.js') && has(SERVER, '/sq-fresh.js?v=')],
  // ⚠️ وموضعُه في السلسلة لا صدرُها: كان المنتظَر `const indexHtml =
  //    withFresh(` حرفًا بحرف، فكلُّ حاقنٍ جديدٍ يُضاف فوقه يُسقط العقد.
  //    وأسقطه `withPw` فعلًا، والحارسُ يُخرج exit 1 داخل بناء الصورة —
  //    فتوقّف بناءُ البوابة عند ٣.١٨٨.٠ عشرَ نسخ. فيُفحَص الانتماءُ إلى
  //    السلسلة لا ترتيبُه فيها.
  ['ويُحقَن في سلسلة الصفحة',
    /const indexHtml = [^;]*withFresh\(/s.test(SERVER)],
  ['ويُسقط مخزونَ الإقلاع بعد كتابةٍ ناجحة',
    has(read('public/sq-fresh.js') || '', 'if (!res || !res.ok) return;')
    && has(read('public/sq-fresh.js') || '', 'dropBoot()')],
  ['وينادي تحديثَ الحزمة نفسَه',
    has(read('public/sq-fresh.js') || '', 'SQ_navFn({ name: "refresh" })')],
  // ⚠️ وطلبُ غيرِك يصلك وأنت فاتحٌ التطبيق: القائمةُ تُجلب عند التركيب
  //   وحدَه، فكان المديرُ يُشعَر بطلبِ موظفه ولا يجده في «طلبات فريقي».
  ['وأحدثُ إشعارٍ يُراقَب فتُحدَّث القائمةُ عند وصول جديد',
    has(read('public/sq-fresh.js') || '', 'function watch()')
    && has(read('public/sq-fresh.js') || '', 'setInterval(watch, 120000)')],
  ['وقواعدُ العمل تُردّ ٤٠٠ لا ٥٠٠',
    has(read('src/routes/requests.js') || '', 'function ruleError(e)')
    && has(read('src/routes/requests.js') || '', 'next(ruleError(e))')],
]);

// ⚠️ أودو يردّ 429 فيردّ قسمُ الإقلاع فارغًا بحالة 200 — فتقول الشاشةُ
//   «مافي فريق» و«لا توجد طلبات»، وهو كلامٌ عن الحقيقة لا عن العطل.
//   (٢٠٢٦-١٢-١٣: مديرٌ مباشرٌ رأى فريقَه وطلباتِه كلَّها فارغة، وإشعاراتُه
//   تصل — لأنّها من مخزن الخادم لا من أودو. أُعيد إنتاجُه بمحاكاة 429.)
// ⚠️ الدمج ٢: «تغيير جدول العمل» ذابت في «تغيير وردية أو ساعات دوام»،
//   والناتجُ «تغيير الوردية وجدول الدوام». ومن يُعيد بناءَ الحزمةِ من غير
//   هذه الرقعة يُرجع خدمتين ونصًّا حرًّا لأيّام العمل.
// ⚠️ الدمج ٣: «تصحيح حضور» و«تصحيح انصراف» صارتا «تصحيح بصمة»، والجانبُ
//   يُرسَل في extra.fixKind — وأودو يقرؤه من هناك (19.0.1.223.0). فإن عاد
//   الاسمان أو سقط fixKind صار التصحيحُ يذهب إلى الجانب الخطأ.
check('punch-merge', 'تصحيحُ البصمة خدمةٌ واحدةٌ بجانبين', [
  ['خدمةٌ واحدةٌ في قائمة الحضور',
    has(BUNDLE, '"مهمة عمل","تصحيح بصمة","استئذان بالساعات"')],
  ['وفيها حضور · انصراف · كلاهما',
    has(BUNDLE, '["حضور","انصراف","كلاهما"].map(fk9=>')],
  ['ووقتٌ لكلِّ جانبٍ طُلب',
    has(BUNDLE, 'value:p.timeIn||""') && has(BUNDLE, 'value:p.timeOut||""')],
  ['وسببٌ باختيارٍ لا بنصٍّ حرّ',
    has(BUNDLE, '["نسيان بصمة","عطل جهاز","مهمة خارجية","أخرى"]')],
  ['ولا يُرسَل بلا جانبٍ ولا وقتٍ ولا سبب',
    has(BUNDLE, 'u9("اختر ما تريد تصحيحه: الحضور أو الانصراف أو كليهما.")')
    && has(BUNDLE, 'u9("اكتب وقت الانصراف الفعلي.")')],
]);

// ---------------------------------------------------------------------------
// مسارُ الاعتماد: ثلاثةُ مواضعَ تصفه، وهذا ما يكشف اختلافَها.
//
// ⚠️ وقع فعلًا: أودو وخادمُ البوابة يذكران مرحلة «مدير الموارد البشرية»
//    (hrm)، وجدولا الحزمة لا يذكرانها — فمعاينةُ المسار في شاشة إنشاء الطلب
//    تعرض أربعَ محطّاتٍ والطلبُ يمرّ بخمس.
//
//    وأودو ليس هنا (ريبوٌ آخر)، فالمقارنةُ هنا بين الموضعَين الحاضرَين:
//    نسخةُ الطوارئ في الخادم وجدولا الحزمة. والثالثُ يُقارَن حيًّا: الخادم
//    يقرأ خريطةَ أودو عند الإقلاع ويسجّل أيَّ فرقٍ في /api/health/odoo.
// ---------------------------------------------------------------------------
function flowTablesAgree() {
  if (!ACTIONS || !BUNDLE) return ['تعذّرت قراءة المصدر أو الحزمة'];
  const bad = [];
  // نسخةُ الطوارئ في الخادم: FLOW = { leave: [...], ... }
  const srvBlock = ACTIONS.match(/export const FLOW = \{([\s\S]*?)\n\};/);
  const bndBlock = BUNDLE.match(/Ar=\{(leave:\{flow:[\s\S]*?)\},uo=/);
  if (!srvBlock) return ['لم يُعثر على FLOW في odooActions.js'];
  if (!bndBlock) return ['لم يُعثر على جدول Ar في الحزمة'];
  const srvFlows = {};
  for (const m of srvBlock[1].matchAll(/(\w+):\s*\[([^\]]*)\]/g))
    srvFlows[m[1]] = m[2].replace(/["\s]/g, '').split(',').filter(Boolean);
  const bndFlows = {};
  for (const m of bndBlock[1].matchAll(/(\w+):\{flow:\[([^\]]*)\]/g))
    bndFlows[m[1]] = m[2].replace(/["\s]/g, '').split(',').filter(Boolean);
  for (const cat of Object.keys(srvFlows)) {
    const a = (srvFlows[cat] || []).join('>');
    const b = (bndFlows[cat] || []).join('>');
    if (a !== b) bad.push(`تصنيف «${cat}»: الخادم ${a || '—'} · الحزمة ${b || '—'}`);
  }
  for (const cat of Object.keys(bndFlows))
    if (!srvFlows[cat]) bad.push(`تصنيف «${cat}»: في الحزمة ولا وجود له في الخادم`);
  return bad;
}
const FLOW_DIFF = flowTablesAgree();

check('flow-one-source', 'مسارُ الاعتماد مصدرُه أودو، وثلاثتُهم لا يختلفون', [
  ['الخادمُ يقرأ الخريطةَ من أودو',
    has(ACTIONS, 'sharqia_flow_map') && has(ACTIONS, 'export async function warmFlowMap')],
  ['ونسخةُ الطوارئ تُستعمل عند تعذُّره لا بدلًا منه',
    has(ACTIONS, 'ODOO_FLOW?.services?.[svc]?.flow')
    && has(ACTIONS, 'SERVICE_FLOW[svc] || FLOW[category] || FLOW.general')],
  ['والفرقُ بين أودو والطوارئ يُسجَّل ويُعرض',
    has(ACTIONS, 'export const flowDrift')
    && has(SERVER, 'approvalFlow: flowDrift()')],
  ['والخريطةُ تصل الواجهةَ بمسارٍ خفيفٍ وبقسمٍ في الإقلاع',
    has(HOME, 'router.get("/flows"') && has(HOME, 'leaveTypes, flows }')],
  ['وsq-flow.js محقونٌ يملأ window.Sq9flow',
    has(SERVER, 'withFlow') && has(SERVER, '/sq-flow.js')
    && has(read('public/sq-flow.js'), 'window.Sq9flow = map')],
  ['والحزمةُ تقرأ أودو قبل جدولها',
    has(BUNDLE, 'Wf=e=>{const f9=typeof window<"u"&&window.Sq9flow;')],
  [`جدولا المسار متطابقان${FLOW_DIFF.length ? ' — الفرق: ' + FLOW_DIFF.join(' · ') : ''}`,
    FLOW_DIFF.length === 0],
  ['ومرحلةُ مدير الموارد البشرية لها تسميةٌ في الحزمة',
    has(BUNDLE, 'hrm:"مدير الموارد البشرية"')
    && has(BUNDLE, 'hrm:{ar:"بانتظار مدير الموا')],
]);

// ⚠️ «عمل إضافي» كان بلا حقلَي وقتٍ إطلاقًا: الحقلان معلَّقان على شرطِ
//   «استئذان» وحدَه، فيصل الطلبُ أودو بتاريخٍ وسببٍ بلا بدايةٍ ولا نهاية.
//   وأودو 19.0.1.224.0 يسجّله في سجلِّ حضورٍ مستقلٍّ يحتاج الوقتين — فإن
//   سقط الشرطُ المضاف عاد الطلبُ أعمى، وامتنع التسجيلُ بلا أن يدري أحد.
check('overtime-times', 'العملُ الإضافيُّ له بدايةٌ ونهاية', [
  ['حقلا الوقت يظهران للعمل الإضافي كما للاستئذان',
    has(BUNDLE, 'c==="attend"&&(e.includes("استئذان")||e.includes("عمل إضافي"))&&r.jsxs("div"')],
  ['وبتسميتَي العمل الإضافي',
    has(BUNDLE, 'e.includes("عمل إضافي")?"بداية العمل الإضافي *":"من الساعة"')
    && has(BUNDLE, 'e.includes("عمل إضافي")?"نهاية العمل الإضافي *":"إلى الساعة"')],
  ['ولا يُرسَل بلا تاريخٍ ولا وقتين',
    has(BUNDLE, 'u9("اكتب وقت بداية العمل الإضافي.")')
    && has(BUNDLE, 'u9("اكتب وقت نهاية العمل الإضافي.")')],
  ['ولا يكون الوقتان وقتًا واحدًا',
    has(BUNDLE, 'u9("بدايةُ العمل الإضافي ونهايتُه لا يكونان وقتًا واحدًا.")')],
]);

// ⚠️ الحضورُ الذكيُّ بالوجه: الحكمُ في أودو لا في الجهاز، وتحدّي الحيوية
//   موقَّعٌ من الخادم. ولو صُدِّق عَلَمٌ من الجهاز لأرسل «تطابق: نعم» بنداءٍ
//   مكتوبٍ بلا كاميرا — وهي أرخصُ حيلةٍ وأشيعُها.
check('face-attendance', 'الوجهُ يُحكَم عليه في أودو لا في الجهاز', [
  ['المتّجهُ يُقارَن في أودو',
    has(ACTIONS, 'odoo.execKw("hr.employee", "sharqia_face_match"')],
  ['والإعداداتُ تُقرأ بغلافٍ عامٍّ لا بدالّةٍ خاصّة',
    has(ACTIONS, '"sharqia_face_conf"') && !has(ACTIONS, '"_sharqia_face_conf"')],
  ['وتحدّي الحيوية موقَّعٌ ويُستهلَك مرّةً',
    has(ACTIONS, 'export function issueFaceChallenge')
    && has(ACTIONS, 'faceUsedChallenges.has(p.jti)')],
  ['ولا يُسقِط عطلٌ بصمةَ موظف',
    has(ACTIONS, 'sharqia_face_state: "skipped"')],
  ['والنطاقُ قبل الوجه',
    ACTIONS.indexOf('const face = await verifyFace(') >
      ACTIONS.indexOf('const near = nearestLocation(lat, lng, locs)')],
  ['وsq-face.js محقونٌ يعترض نداء البصمة',
    has(SERVER, 'withFace') && has(SERVER, '/sq-face.js')
    && has(read('public/sq-face.js'), '/api/attendance/punch')],
  ['وصفحةُ التسجيل تطلب الموافقة قبل أيِّ تصوير',
    has(read('public/face.html'), '/api/face/consent')
    && has(read('public/face.html'), 'لا تُحفَظ صورةُ وجهك مرجعًا')],
  ['والمكتبةُ محلّيةٌ لا من شبكةٍ خارجية',
    has(read('public/sq-face.js'), '"/vendor/human/human.js"')
    && !has(read('public/sq-face.js'), 'https://cdn')
    && !has(read('public/face.html'), 'https://cdn')],
]);

// ⚠️ قيدُ المكان كان على الاعتماد: المديرُ في اجتماعٍ خارج المصنع لا يعتمد،
//   والماليةُ في البنك لا تعتمد — فيُعلَّق طلبُ الموظف حتى يعود أحدُهم إلى
//   مكتبه. وقرَّرت الإدارةُ فتحَه للجميع، وبقي القيدُ في البصمة وحدَها.
//   فإن عاد إلى الاعتماد يومًا سقط هذا العقد.
check('approve-anywhere', 'الاعتمادُ من أيِّ مكان، والقيدُ للبصمة وحدَها', [
  ['لا حارسَ مكانٍ في مسار الاعتماد',
    !has(ACTIONS, 'assertApprovalPlace')
    && !has(ACTIONS, 'geofenceApprovalsOn')
    && !has(ACTIONS, 'approve_inside_location_only')],
  ['والبصمةُ ما زالت تُطابَق بالنطاق',
    countOf(ACTIONS, 'nearestLocation(lat, lng, locs)') === 1
    && has(ACTIONS, 'تم رصد موقع مزيّف — لا يمكن تسجيل الحضور.')],
  ['وتقديمُ الطلبات غيرُ مقيَّدٍ بمكان',
    !has(read('src/routes/requests.js'), 'GEO_')],
]);

// ⚠️ الخدماتُ الإداريةُ كانت تُغلق «تم التنفيذ» — ترقيةٌ لم تُكتب في بطاقة
//   الموظف، ودورةٌ لم تُسجَّل في سجلّه، واستقالةٌ لم تُنهِ شيئًا. والحالةُ
//   الجديدةُ إلى جانب «done» لا بدلًا منها، فالسجلّاتُ القائمةُ كما هي.
check('admin-done', 'ما اعتُمد ولا أثرَ له يُقال فيه ذلك', [
  ['المغلقُ في الخادم يشمل admin_done',
    has(ACTIONS, 'const CLOSED_STATES = ["done", "admin_done", "rejected", "cancelled"];')],
  ['ومحرّكُ وضع الاختبار كذلك',
    has(read('src/lib/workflow.js'), '["done", "admin_done", "rejected", "cancelled"].includes(req.status)')],
  ['وللحالة شارةٌ تفرّقها عن «نُفِّذ»',
    has(BUNDLE, 'admin_done:{ar:"تم الاعتماد — إجراء إداري"')],
  ['و«تم التنفيذ» باقيةٌ كما كانت',
    has(BUNDLE, 'done:{ar:"تم التنفيذ",c:"#0D9488"')],
]);

// ⚠️ خدماتُ العهدةِ القائمة («إرجاع» و«فقدان» و«صيانة» و«استبدال») كانت
//   تُرسَل بلا أيِّ حقلٍ يقول ما العهدةُ المقصودة — كتلةُ العهد في النموذج
//   معلَّقةٌ على «عهدة جديدة» وحدَها. فكان أودو يُنشئ عهدةً جديدةً لكلِّ طلبٍ
//   في الباب: من أرجع عهدتَه زادت عهدُه واحدة.
check('custody-pick', 'العهدةُ تُختار من عهد الموظف لا تُنشأ', [
  ['منتقي العهدة يظهر للخدمات الأربع',
    has(BUNDLE, 'c==="custody"&&/إرجاع|فقدان|صيانة|استبدال/.test(e))&&r.jsxs(r.Fragment,{children:[r.jsx(O,{label:"العهدة المعنيّة *"')],
  ['ويُبنى من عهد الموظف المستلَمة',
    has(BUNDLE, 'window.Sq9cust)||[]).map(cu9=>')
    && has(read('public/sq-custody.js'), 'window.Sq9cust = list.filter')],
  ['ولا يُرسَل الطلبُ بلا اختيار',
    has(BUNDLE, 'u9("اختر العهدة المعنيّة من عهدك الحالية.")')],
  ['وsq-custody.js محقون',
    has(SERVER, 'withCustody') && has(SERVER, '/sq-custody.js')],
  ['وحالةُ «مفقودة» معروفةٌ في الخادم',
    has(ACTIONS, 'lost: "مفقودة"')],
]);

check('shift-merge', 'الوردية وجدول الدوام خدمةٌ واحدة', [
  ['خدمةٌ واحدةٌ في قائمة الحضور',
    has(BUNDLE, '"عمل إضافي","تغيير الوردية وجدول الدوام"]')
    && !has(BUNDLE, '"تغيير وردية أو ساعات دوام","تغيير جدول العمل"]')],
  ['وأيامُ العمل أزرارٌ من الأحد إلى السبت',
    has(BUNDLE, '["الأحد","الإثنين","الثلاثاء","الأربعاء","الخميس","الجمعة","السبت"].map(d9=>')],
  ['ويُقبل الوقتُ وحدَه أو الأيامُ وحدَها',
    has(BUNDLE, 'if(!sq9hasT&&!sq9hasD)return a(')],
  ['ومرفقاتٌ وتوقيعٌ وزرٌّ ثابتٌ تحت',
    has(BUNDLE, 'sq9at.length?{attachmentNames')
    && has(BUNDLE, 'position:"sticky",bottom:0,zIndex:5,background:t.bg')],
  ['والاسمان القديمان يفتحان الشاشةَ نفسَها',
    has(BUNDLE, 'e==="تغيير وردية أو ساعات دوام"||e==="تغيير جدول العمل")return r.jsx(B1')],
]);

check('home-partial', 'العطلُ لا يُعرَض كأنّه «لا شيء»', [
  ['القسمُ المتعذّرُ يُردّ من آخرِ قراءةٍ ناجحة',
    has(read('src/lib/homeCache.js') || '', 'const LAST = new Map()')
    && has(read('src/routes/home.js') || '', 'function makePart(')
    && has(read('src/routes/home.js') || '', 'flags.stale.push(label)')],
  ['واسمُ القسمِ المتعذّرِ يُعلَن للواجهة',
    has(read('src/routes/home.js') || '', 'partial: flags.partial, stale: flags.stale')],
  ['والواجهةُ تُعيد المحاولةَ ولا تستقرُّ على الفراغ',
    has(read('public/sq-fresh.js') || '', 'HOME.test(url)')
    && has(read('public/sq-fresh.js') || '', 'var WAITS = [5000, 15000, 40000]')
    && has(read('public/sq-fresh.js') || '', 'res.clone().json()')],
  ['ونداءُ الإشعارات لا يسأل أودو في كلِّ دورة',
    has(read('src/routes/notifications.js') || '', 'const leaveCache = new Map()')
    && has(read('src/routes/notifications.js') || '', 'async function leaveNow(')],
  // ⚠️ ثمّ تبيّن أنّ الفراغ يقع بلا عطل: إقلاعُ المدير ١٦–٣٣ ثانية ومهلةُ
  //   المتصفّح ٤٥، فالإقلاعُ يُلغى وتبقى الشاشةُ على مخزونها الفارغ.
  ['والطازجُ يُردّ بلا انتظارِ أودو ويُجدَّد في الخلفية',
    has(read('src/lib/homeCache.js') || '', 'const FRESH_MS = 10 * 60 * 1000')
    && has(read('src/lib/homeCache.js') || '', 'const SWR_MS = 45 * 60 * 1000')
    && has(read('src/lib/homeCache.js') || '', 'const REVALIDATE_MS = 3 * 60 * 1000')
    && has(read('src/routes/home.js') || '', 'if (hit.revalidate) refreshSoon(key, fn)')
    && has(read('src/lib/homeCache.js') || '', 'export function refreshSoon(')
    && has(read('src/routes/home.js') || '', 'refreshSoon(key, fn)')],
  ['ويُسخَّن إقلاعُ آخرِ مَن دخلوا بعد كلِّ نشرة',
    has(read('src/routes/home.js') || '', 'export async function warmRecent(')
    && has(read('src/server.js') || '', 'm.warmRecent({ count: 5')],
  ['وكلُّ كتابةٍ أو إشعارٍ يُبطل خزنَ صاحبه ويُسخّنه خلفَه',
    has(read('src/lib/workflow.js') || '', 'touchUser(userId)')
    && has(read('src/routes/requests.js') || '', 'dropUser(req.user?.id)')
    && has(read('src/routes/integration.js') || '', 'touchUser(user.id)')
    && has(read('src/lib/homeCache.js') || '', 'export function scheduleWarm(')
    && has(read('src/routes/home.js') || '', 'setWarmer(async (userId)')],
]);

// بطاقةُ الموظف تُخدَم من الذاكرة: كانت كلُّ فتحةٍ تنادي أودو ثمّ تولّد QR.
check('card-cache', 'الباركود يظهر بلا انتظارِ أودو', [
  ['البطاقةُ تُحفظ في الذاكرة', has(read('src/routes/card.js') || '', 'const cardCache = new Map()')],
  ['وتُجدَّد في الخلفية لا أمام الموظف',
    has(read('src/routes/card.js') || '', 'function refreshCard(')],
]);

// ⚠️ وشعارُ الرئيسية قبل التحية: هذا كلُّ ما بقي من دفعة ٣.١٧٣.٠ على
//   الحزمة — وقطعاتُ «القاعدة العامة» أُرجعت لأنّها أسقطت حقولَ الإجازة.
check('home-logo', 'شعارُ الرئيسية جنبَ التحية على اليمين', [
  ['الشعارُ قبل النصّ وبارتفاع ٣٢',
    has(BUNDLE, 'style:{height:32,width:"auto",display:"block",opacity:1,flexShrink:0}}),r.jsx("div",{style:{flex:1,minWidth:0,fontSize:15.5')],
]);

// ⚠️ القاعدة العامة — على غيرِ الإجازات وحدَها. و«!Z&&Z&&» هو أثرُ
//   الكسر الذي وقع في ٣.١٧٣.٠: حارسٌ بقي معلّقًا بعد قطعِ ما يحرسه،
//   فالتصق بكتلة الإجازة فصارت شرطًا لا يصدق — واختفت حقولُها كلُّها.
check('form-rules', 'رأسُ الفورم مرفوعٌ من غيرِ الإجازات، والإجازةُ كما هي', [
  ['لا صفَّ موظفٍ ومديرٍ في الفورم',
    !has(BUNDLE, 'value:L?L.name:"لم يتم اختيار الموظف بعد"')
    && !has(BUNDLE, 'value:L?L.manager||N.manager:"—"')],
  ['ولا عنوانَ طلبٍ ولا أولويّة',
    !has(BUNDLE, 'label:"عنوان الطلب"') && !has(BUNDLE, 'O,{label:"الأولوية"')],
  ['ولا حقلَ «رقم الطلب» في غيرِ الإجازة',
    !has(BUNDLE, 'label:"رقم الطلب"')],
  ['وسطرُ الإجازة (الاسمُ والمديرُ ورقمُ الطلب) باقٍ كما هو',
    has(BUNDLE, 'رقم الطلب يُنشأ بعد الإرسال')],
  ['وحقولُ الإجازة باقية',
    has(BUNDLE, 'تاريخ البداية') && has(BUNDLE, 'البديل أثناء الإجازة')],
  ['وكارتُ توقيع الموظف في الفورم العامّ',
    has(BUNDLE, 'أقرّ بصحة البيانات وأوقّع النموذج باسمي')],
  ['والإقرارُ ما زال شرطَ الإرسال', has(BUNDLE, 'if(!h.ack&&!Z)')],
  ['ولا «عدد النسخ» في تعريف بالراتب', !has(BUNDLE, 'O,{label:"عدد النسخ"')],
  ['ولا حارسَ معلّقٍ من قطعٍ خاطئ', !has(BUNDLE, '!Z&&Z&&') && !has(BUNDLE, '!Z&&!Z&&')],
]);

// ⚠️ اسمُ الموظف مصدرُه واحد. كان يُقرأ من ثلاثة: users.json (يُكتب مرّةً
//   ويبقى)، وحساب البوابة في أودو، وبطاقة الموظف. فيظهر اسمٌ عند الدخول
//   وآخرُ بعد ثانية — ويظنّ صاحبُه النظامَ يتذبذب.
check('name-source', 'الاسمُ من بطاقة الموظف وحدَها', [
  ['حسابُ البوابة يُرجع اسمَ البطاقة',
    has(ACTIONS, 'name: r.employee_id?.[1] || r.name || ""')],
  ['والمزامنةُ تُصلح الاسمَ كما تُصلح الدور',
    has(read('src/lib/roleSync.js') || '', 'if (data.name && data.name !== cur.name) patch.name = data.name;')],
]);

check('self-update', 'التطبيقُ يُحدِّث نفسَه بلا مسحِ بياناتِ المتصفّح', [
  ['ملفُّ التحديث موجودٌ ومحقون',
    !!read('public/sq-update.js') && has(SERVER, '/sq-update.js?v=')],
  ['ويُحقَن بعد الحزمة فيغلب تعريفَها',
    has(SERVER, 'withUpdate(')
    && /withUpdate\(\s*withDateFit\(/.test(SERVER)],
  ['وتصعيدٌ لا محاولةٌ واحدة',
    has(read('public/sq-update.js') || '', 'n >= 3 || k.indexOf("static-") !== 0')
    && has(read('public/sq-update.js') || '', 'reg.unregister()')],
  ['وعدّادٌ في localStorage لا في الجلسة',
    has(read('public/sq-update.js') || '', 'localStorage.getItem(k)')
    && !has(read('public/sq-update.js') || '', 'sessionStorage.getItem(TRY')],
  ['وشريطٌ ظاهرٌ لمن لا يسكن',
    has(read('public/sq-update.js') || '', 'يوجد تحديثٌ للتطبيق')],
  ['وعاملُ الخدمة يُبلِّغ برقم البناء الطازج',
    has(read('public/sw.js') || '', 'sq: "new-build"')],
  ['والعاملُ يُفعَّل فورًا ويستولي على النوافذ',
    has(read('public/sw.js') || '', 'self.skipWaiting()')
    && has(read('public/sw.js') || '', 'self.clients.claim()')],
  ['ورقمُ العامل من package.json لا بيدِ أحد',
    has(SERVER, 'const VERSION = "v${config.version}"')],
]);

check('two-col', 'صفوفُ الحقلين لا تفيض على الشاشة الضيّقة', [
  ['فجوةٌ واضحةٌ والتفافٌ عند الضيق',
    countOf(BUNDLE, 'display:"flex",gap:12,flexWrap:"wrap"') >= 11],
  ['ولكلِّ حقلٍ حدٌّ أدنى يسع مُنتقيَ التاريخ',
    countOf(BUNDLE, 'flex:"1 1 150px",minWidth:150') >= 23],
  ['ولم يبقَ صفٌّ بالفجوة القديمة بلا التفاف',
    !has(BUNDLE, 'style:{display:"flex",gap:10},children:[r.jsx("div",{style:{flex:1},children:r.jsx(O,')],
]);

// ── البند ٨: أرقامُ بطاقة الإجازات ────────────────────────────────────
check('8', 'عددُ بطاقة الإجازات يطابق ما تحتها', [
  ['العدّادُ على المصفاة نفسِها', has(BUNDLE, 'jT=j.filter(b),')],
  ['ولم تبقَ المصفاةُ القديمة', !has(BUNDLE, 'jT=p==="all"?j:j.filter(R=>R.type===p)')],
]);

// ── البند ١١: رابطُ الاجتماع ──────────────────────────────────────────
check('11', 'الاجتماعُ يُدخَل بزرٍّ لا برابطٍ منسوخ', [
  ['زرٌّ في بطاقة الاجتماع وفي ورقته', countOf(SCHED, '"انضم للاجتماع"') >= 2],
  ['بصنف زرٍّ لا نصٍّ عارٍ', has(SCHED, 'class: "btn pri", href: m.link')],
]);

// ── البند ١٢: إشعارُ الوردية ──────────────────────────────────────────
check('12', 'إشعارُ الوردية فيه طريقٌ إلى تصحيح الانصراف بتاريخها', [
  ['التاريخُ يُقرأ من نصِّ الإشعار', has(BUNDLE, 'const Sq9fixOut=n9=>')],
  ['وزرٌّ يفتح النموذج', has(BUNDLE, 'service:"تصحيح انصراف",preset:{date:Sq9fixOut(d)}')],
  ['والنموذجُ يقرأ ما يُملأ له', has(BUNDLE, '...n&&typeof n=="object"?n:{}')],
]);

// ── البند ١٨ (تتمّة): «أقرّ» واحد، واسمٌ مسموعٌ للأيقونات ─────────────
check('18b', '«أقرّ» واحدٌ في نموذج الإجازة، وأزرارُ الأيقونات لها أسماء', [
  ['العامُّ يختفي في الإجازة', has(BUNDLE, '!Z&&r.jsxs("div",{style:{padding:12,borderRadius:12,background:l.goldSoft')],
  ['ولا يُشترط معها', has(BUNDLE, 'if(!h.ack&&!Z)u9(')],
  ['زرُّ الرجوع له اسم', has(BUNDLE, '"aria-label":"رجوع"')],
  ['ونجمةُ التفضيل في الشبكة', has(BUNDLE, '"aria-pressed":n.includes(v.fav)')],
  ['ونجمةُ التفضيل في الصفّ', has(BUNDLE, '"aria-pressed":k?"true":"false"')],
  ['ومسحُ فلتر التاريخ', has(BUNDLE, '"aria-label":"مسح فلتر التاريخ"')],
  // ⚠️ نظامُ أرقامٍ واحدٌ في الشاشة: التواريخُ كانت هنديّةً («٠٣ أكتوبر
  //   ٢٠٢٦») وكلُّ ما سواها لاتينيًّا — النِّسَبُ وأرقامُ الطلبات والمبالغ.
  //   والتوحيدُ من موضعٍ واحدٍ تمرّ به خمسةَ عشرَ نداءً.
  ['نظامُ أرقامٍ واحدٌ للتواريخ وما سواها', has(BUNDLE, '"ar-EG-u-nu-latn"')],
  ['ولا تبديلَ للتقويم (لا ar-SA)', !has(BUNDLE, '"ar-SA"')],
]);

// ── الناقصُ يُقال كلُّه مرّةً واحدة ───────────────────────────────────
check('missing-all', 'الطلبُ المحجوبُ لنقصٍ يسمّي كلَّ الناقص في مكانه', [
  ['القائمةُ في الرسالة لا إحالةٌ إلى شاشةٍ أخرى',
    has(BUNDLE, 'والناقصُ كلُّه: ')],
  ['تُجمع من أقسام الاكتمال', has(BUNDLE, '(W9.sections||[]).flatMap(s9=>s9.missing||[])')],
]);

// ── البند ٦: التمرير ──────────────────────────────────────────────────
check('6', 'كلُّ تنقّلٍ يبدأ من أعلى الشاشة', [
  ['في دالّة التنقّل', has(BUNDLE, 'try{window.scrollTo(0,0)}catch(e9){}};window.SQ_navFn=G;')],
  ['وفي أثرِ تغيُّر الشاشة', countOf(BUNDLE, 'window.scrollTo(0,0)') >= 2],
]);

// ── البند ٩: الجمعُ العربيّ ───────────────────────────────────────────
check('9', 'الجمعُ بقواعد العربية لا بإلصاق الرقم', [
  ['Intl.PluralRules("ar")', has(BUNDLE, 'new Intl.PluralRules("ar")')],
  ['له بديلٌ إن تعذّر', has(BUNDLE, 'x9>=3&&x9<=10')],
  ['مستعمَلٌ في عدّ الخدمات', has(BUNDLE, 'Sq9plu(v.count,"خدمة","خدمتان","خدمات")')],
]);

// ── البند ١٠: اسمُ موديل أودو ─────────────────────────────────────────
check('10', 'لا اسمَ موديلٍ من أودو في شاشة الموظف', [
  ['«hr.leave.type» ليست في الحزمة', !has(BUNDLE, 'hr.leave.type')],
]);

// ── البند ١٣: نجمةُ التفضيل ───────────────────────────────────────────
check('13', 'نجمةُ التفضيل في نتائج البحث كما في شاشة الفئة', [
  ['نتيجةُ البحث تحمل fav', has(BUNDLE, 'count:0,fav:Gx(n9)')],
  ['ولا تُبنى بـfav:null', !has(BUNDLE, 'desc:v9.ar,count:0,fav:null')],
]);

// ── البند ١٤: بحثٌ بلا نتيجة ──────────────────────────────────────────
check('14', 'البحثُ بلا نتيجةٍ يقول ذلك', [
  ['رسالةُ «لا توجد خدمة مطابقة»', has(BUNDLE, 'لا توجد خدمة مطابقة لبحثك.')],
  ['ومعها اقتراحٌ عمليّ', has(BUNDLE, 'جرّب كلمةً أعمّ')],
]);

// ── البند ١٥: قائمةُ المستخدمين ───────────────────────────────────────
check('15', 'قائمةُ المستخدمين لمن يملكها وحدَه', [
  ['المسارُ محروسٌ بالدور', has(USERS, 'requireRole("admin", "hr")')],
  ['و/api/home لا يطلبها لغيرهما', has(HOME, '["admin", "hr"].includes(role)')],
]);

// ── البند ١٦: CSP ─────────────────────────────────────────────────────
check('16', 'سكربتُ كلاودفلير مسموحٌ فلا يُسجَّل خطأً في كلِّ فتحة', [
  ['في script-src', has(SERVER, 'https://static.cloudflareinsights.com')],
  ['وفي connect-src',
    /"connect-src":\s*\[[^\]]*static\.cloudflareinsights\.com/.test(SERVER || '')],
]);

// ── البند ١٧: تاريخُ استحقاقٍ مضى ─────────────────────────────────────
check('17', 'المهمّةُ لا تُنشأ بموعدٍ مضى', [
  ['الخادمُ يمنعه بتوقيت الرياض', has(ACTIONS, 'riyadhDay(deadline) < riyadhDay()')],
  ['والحقلُ عليه min', has(SCHED, 'min: todayISO()')],
  ['والشاشةُ تفحص القيمةَ لا المُنتقي وحدَه', has(SCHED, 'due.value < todayISO()')],
]);

// ── البند ١٨: ترويسةُ الأذون ──────────────────────────────────────────
check('18', 'Permissions-Policy تُغلق ما لا يُستعمل', [
  ['الترويسةُ تُرسَل', has(SERVER, 'Permissions-Policy')],
  ['الكاميرا من المصدر نفسِه', has(SERVER, 'camera=(self)')],
  ['الموقعُ من المصدر نفسِه', has(SERVER, 'geolocation=(self)')],
  ['الميكروفونُ مغلق', has(SERVER, 'microphone=()')],
]);

// ── طلباتُ المالك المكتوبةُ بكلماته ───────────────────────────────────
// ⚠️ المخالصةُ ورقةُ إبراءِ ذمّة: مَن فتحها قبل اعتماد البنود قرأ مبلغًا
//   ناقصًا، ومن فتحها وليس صاحبَها قرأ مالَ غيره.
check('clearance-gate', 'مستندُ المخالصة بعد اعتماد البنود، ولصاحبه والموارد البشرية', [
  ['لا يُفتح قبل توقيع الموارد البشرية',
    has(ACTIONS, 'المخالصة تُفتح بعد اعتماد الموارد البشرية لبنودها')],
  ['والحقلُ يُقرأ مع الطلب لا يُفترض',
    has(ACTIONS, 'readRequestIfAllowed(ctx?.user, id, ["hr_signed_on"])')],
  ['ولا يفتحه غيرُ صاحبه والموارد البشرية',
    has(ACTIONS, 'مستند المخالصة لصاحبه وللموارد البشرية')],
]);

check('cancel', 'صاحبُ الطلب يُلغيه قبل أن تبدأ الاعتمادات', [
  ['الشرطُ على الملكيّة لا على الدور', has(BUNDLE, 'Sq9own=!!(N.id&&s.empId&&String(s.empId)===String(N.id))')],
  ['والمرحلةُ الأولى وغيرُ مغلق', has(BUNDLE, 'h=Sq9own&&s.stageIndex===0')],
  ['ولم يبقَ الشرطُ القديم', !has(BUNDLE, 'h=["submitted","manager"].includes(s.status)')],
  ['والخادمُ يقبل المالك', has(ACTIONS, 'يُلغي الطلبَ صاحبُه أو الموارد البشرية')],
]);

check('email', 'بابٌ لتغيير البريد والجوّال من حيث يُقرآن', [
  ['زرٌّ في «بيانات العمل»', has(BUNDLE, 'طلب تغيير البريد أو الجوال')],
  ['وزرٌّ في «البيانات الشخصية»', has(BUNDLE, 'children:"طلب تحديث البيانات"})]})')],
  ['وخدمةُ تحديث البريد قائمة', has(BUNDLE, 'تحديث البريد الإلكتروني')],
]);

check('confidential', 'البلاغُ السريُّ إلى مُستقبِلٍ واحدٍ لا إلى بابٍ مفتوح', [
  ['مُستقبِلٌ يُقرأ من الإعدادات لا اسمٌ في الكود',
    has(ACTIONS, 'sharqia_portal.confidential_to')],
  ['وبديلُه مديرُ الموارد البشرية النشط', has(ACTIONS, '["role", "=", "hrm"], ["status", "=", "active"]')],
  ['القراءةُ محجوبةٌ عمّن سواه', has(ACTIONS, 'if (rec?.confidential) return await isConfidentialReader(user);')],
  ['ولا يقع في وارِد حَمَلةِ الأدوار', has(ACTIONS, 'roleDomain.push(["confidential", "=", false])')],
  ['ويصله إشعارٌ وبريد', has(ACTIONS, 'notifyConfidential')],
  ['والبريدُ بلا اسمِ المُبلِّغ', has(ACTIONS, 'ولا يُكتب في البريد اسمُ المُبلِّغ')],
]);

check('iban', 'الآيبانُ لا يمرّ على المدير المباشر — ومكتوبٌ أنّه كذلك', [
  ['السطرُ الصريحُ في الشاشة', has(BUNDLE, 'ولا يمرّ على المدير المباشر')],
  // ⚠️ والمعنى يُفحَص لا نصُّ المسار: كان المنتظَر `["hr","done"]` حرفًا
  //    بحرف، ثمّ أُضيفت مرحلةُ «مدير الموارد البشرية» فصار `["hr","hrm",
  //    "done"]` — فسقط العقدُ وهو سليم. والمقصودُ أن يخلوَ المسارُ من
  //    «المدير المباشر»، وهذا ما يُفحَص.
  ['ومسارُ البيانات الشخصية بلا مدير',
    has(BUNDLE, 'personal:{flow:["hr"')
    && !/personal:\{flow:\[[^\]]*"manager"/.test(BUNDLE)],
]);

// ⚠️ العهدةُ على أصلٍ بعينه لا على اسمٍ مكتوب. كانت «عهدة جديدة» تُرسَل
//   بنوعٍ نصيّ («لابتوب»)، فيُنشئ أودو صنفًا بهذا الاسم ويفتح عليه عهدة —
//   فلا يُعرف أيُّ جهازٍ في يد الموظف، ولا تظهر العهدةُ على بطاقة الأصل،
//   ولا تعرف الصيانةُ ما تُصلح.
check('custody-asset', 'العهدةُ الجديدةُ تُفتح على أصلٍ مختار', [
  ['منتقي الأصل في كتلة «عهدة جديدة»',
    has(BUNDLE, 'label:"الأصل المطلوب *"') && has(BUNDLE, 'onChange:U("equipmentId")')],
  ['ويقرأ الأصولَ الشاغرةَ من الخادم لا من عهد الموظف',
    has(BUNDLE, 'window.Sq9assets')],
  ['ولا إرسالَ بلا أصلٍ ما دامت القائمةُ غيرَ فارغة',
    has(BUNDLE, 'اختر الأصل المطلوب من قائمة الأصول الشاغرة')],
  ['والمنتقي يختفي إن خلت القائمةُ فلا يُحبَس أحدٌ عن طلب عهدة',
    has(BUNDLE, 'window.Sq9assets)||[]).length>0?')],
  ['وملفُّ العهد يجلب الأصولَ ومحقونٌ في الصفحة',
    has(read('public/sq-custody.js') || '', '/api/custody/assets')
    && has(SERVER, '/sq-custody.js?v=')],
  ['ومسارُ الأصول قبل مسارات المعرّف فلا يُلتقَط «assets» رقمَ عهدة',
    (() => {
      const f = read('src/routes/employee.js') || '';
      const a = f.indexOf('"/custody/assets"');
      const b = f.indexOf('"/custody/:id/receipt"');
      return a > 0 && b > 0 && a < b;
    })()],
  ['والفعلُ يُرشِّح في أودو لا في البوابة',
    has(ACTIONS, 'sharqia_assignable_equipment')],
  ['واسمُ العهدة يُقرأ من الأصل قبل الصنف',
    has(ACTIONS, 'rec.equipment_id?.[1] || rec.custody_property_id?.[1]')],
  ['والأصلُ يُقرأ مع عهد الموظف', has(ACTIONS, '"custody_property_id", "equipment_id"')],
]);

// ⚠️ حاجزُ الكلمة الأوليّة. الحساباتُ المفتوحةُ دفعةً كلمتُها الأوليّةُ هي
//   الرقمُ الوظيفيُّ نفسُه، أي أنّ كلَّ من يعرف رقمَ زميلٍ يدخل بحسابه حتى
//   يُغيّرها ذاك. فالمنعُ في الخادم لا في الشاشة، وعلى البابين لا على باب.
const AUTHMW = read('src/middleware/auth.js') || '';
const AUTHRT = read('src/routes/auth.js') || '';
check('password-gate', 'لا شاشةَ قبل تغيير الكلمة الأوليّة', [
  ['الحاجزُ في حارس الجلسة فيُغلق كلَّ المسارات دفعةً',
    has(AUTHMW, 'user.mustChangePassword && gateBlocks(req)')
    && has(AUTHMW, 'PASSWORD_CHANGE_REQUIRED')],
  ['والمسموحُ ثلاثةٌ لا غير',
    has(AUTHMW, '"/api/me", "/api/change-password", "/api/logout"')],
  ['والتجزئةُ لا تُدفَع ما دام الحاجزُ قائمًا — وإلّا فُتح بابُ الجوّال بالأوليّة',
    has(AUTHRT, 'if (!user.mustChangePassword) {')],
  ['وتُدفَع بعد التغيير فلا يبقى بابُ الجوّال مغلقًا',
    has(AUTHRT, 'pushApiHash(user.login, nextPw)')],
  ['والجديدةُ ليست الرقمَ الوظيفيَّ ولا اسمَ الدخول',
    has(AUTHRT, 'same(nextPw, user.login) || same(nextPw, user.empNo)')],
  ['والحاجزُ يُرفع مع الكلمة في كتابةٍ واحدة',
    has(AUTHRT, 'setPassword(user.login, nextPw, { mustChange: false })')
    && has(read('src/lib/users.js') || '', 'u.mustChangePassword = !!opts.mustChange')],
  ['والقفلُ من أودو لا من هذا الخادم — فالبابان يقرآن حالةً واحدة',
    has(AUTHRT, 'portal_login_gate') && has(AUTHRT, 'portal_login_failed')
    && has(AUTHRT, 'portal_login_ok')],
  ['وتعذُّرُ أودو يفتح لا يَقفِل',
    has(AUTHRT, 'return false;                      // يفتح لا يَقفِل')],
  ['والعدُّ على الفاشل وحدَه', has(AUTHRT, 'noteLoginFailed(login);')],
  ['وشاشةُ التغيير موجودةٌ ومحقونة',
    !!read('public/sq-pw.js') && has(SERVER, '/sq-pw.js?v=')],
  ['ومحقونةٌ أخيرًا فترى ردودَ من قبلها', has(SERVER, 'withPw(withFace(')],
  ['ورمزُ الخطأ يصل الواجهةَ فلا تُقارَن الرسائلُ بنصوصها',
    has(SERVER, '...(err.code ? { code: err.code } : {})')],
]);

// ⚠️ «فريقُ المدير» تعريفٌ واحدٌ في كلّ شاشة. كان «فريق القسم» يقرأ
//   `parent_id` وحدَه، فمديرُ قسمٍ لم يُكتب اسمُه «مديرًا مباشرًا» في
//   بطاقات موظفيه يرى «لا يوجد موظفون مرتبطون بإدارتك» وقسمُه مملوء —
//   بينما أودو يَعُدُّه مديرًا من إدارته للقسم.
check('team-definition', 'فريقُ المدير: مرؤوسوه وأقسامُه معًا', [
  ['تعريفٌ واحدٌ في دالّةٍ واحدة',
    has(ACTIONS, 'export async function managedDepartmentIds(')
    && has(ACTIONS, 'export async function teamDomain(')],
  ['وشاشةُ الفريق تقرؤه منها لا بنطاقٍ خاصٍّ بها',
    has(ACTIONS, 'await teamDomain(empId, ctx?.user?.role), TEAM_FIELDS')],
  ['ووارِدُ المدير يقرؤه كذلك فلا يرى موظفًا ولا يرى طلبَه',
    has(ACTIONS, '["employee_id.department_id", "child_of", deptIds]')
    && has(ACTIONS, 'const teamDom = empId ? await teamRequestDomain(empId) : null;')],
  ['ولا يُقرأ parent_id وحدَه في شاشة الفريق',
    !has(ACTIONS, '[["parent_id", "=", empId]], TEAM_FIELDS')],
  ['والمديرُ ليس في فريق نفسِه', has(ACTIONS, '[["id", "!=", empId], ["sharqia_hide_in_lists", "=", false]]')],
  ['وتعذُّرُ قراءة الأقسام يُعيد فارغًا ولا يُسقط الشاشة',
    has(ACTIONS, 'تعذّرت قراءةُ أقسام المدير')],
]);

const REQS = read('src/routes/requests.js');
const ODOOCL = read('src/lib/odooClient.js');
// محتوى قائمة ما يُعاد وحدَه — لا الملفُّ كلُّه: فيه `write` و`create`
// مُصدَّرتين، فالبحثُ العامُّ عنهما يُسقط الفحصَ بلا سبب.
const READ_SET = (ODOOCL.match(/const READ_METHODS = new Set\(\[([\s\S]*?)\]\)/) || ['', ''])[1];

check('approve-once', 'الاعتماد: ضغطةٌ واحدةٌ تصل أودو، ولا خطأَ كاذبٌ بعد نجاح', [
  ['الطلبُ الواحد لا يُعالَج إلّا مرّةً في آن',
    has(REQS, 'function onceOnRequest(') && has(REQS, 'const actingOn = new Map()')],
  ['والاعتمادُ يمرّ به', has(REQS, 'onceOnRequest(req.params.id, () => approveOnce(req))')],
  ['والرفضُ كذلك', has(REQS, 'onceOnRequest(req.params.id, async () => {')],
  ['والقفلُ يُفكّ مهما انتهى الإجراء', has(REQS, 'actingOn.delete(key)')],
  ['وحالُ الطلب قبل النداء تُرسَل مع الاعتماد',
    has(REQS, 'before: { state: rec.state, stageIndex: rec.stageIndex }')],
  ['والسجلُّ هو الحَكَم متى سقط الردّ',
    has(ACTIONS, 'async function requestMovedFrom(')
    && has(ACTIONS, 'await requestMovedFrom(id, params?.before)')],
  ['وبلا «before» لا يُظنُّ النجاحُ بلا دليل',
    has(ACTIONS, 'if (!before || before.state === undefined) return null;')],
  ['والاعتمادُ المستردُّ يُعلَّم ليُعرف في السجلّ',
    has(ACTIONS, 'الاعتماد تمّ رغم ردٍّ غير مقروء')
    && has(ACTIONS, 'recovered: true')],
  ['وجسدُ الردِّ غيرِ المقروء يُسجَّل طرفُه فيُعرف سببُه',
    has(ODOOCL, 'unreadable: true, bytes: raw.length')],
  ['والقراءةُ وحدَها تُعاد متى سقط ردُّها',
    has(ODOOCL, 'const READ_METHODS = new Set([')
    && has(ODOOCL, 'if (attempt < 1 && READ_METHODS.has(String(args?.[4] || "")))')],
  ['ولا كتابةَ في قائمة ما يُعاد',
    !!READ_SET && !/"(write|create|unlink|copy|action_)/.test(READ_SET)],
  ['وحارسُ الضغطةِ المتأخّرة باقٍ', has(REQS, 'expectStage != null')],
]);

check('hrm-reach', 'مديرُ الموارد البشرية: فريقُه المنشأة، ومرحلتُه تُقبل منه', [
  ['فريقُه المنشأةُ كلُّها', has(ACTIONS, '"hrm", "admin"]')
    && has(ACTIONS, 'if (TEAM_IS_EVERYONE.includes(String(role || ""))) return base;')],
  ['ووارِدُه كوارِدِ الموارد البشرية',
    has(ACTIONS, '["hr", "hrm", "finance", "it", "admin"].includes(role)')],
  ['ويعتمد مرحلةَ «الموارد البشرية»',
    has(REQS, 'if (user.role === "hrm" && stage === "hr") return rec;')],
  ['وينوب عن المدير المباشر', has(REQS, 'if (user.role === "hrm") {')],
  ['ولا ينوب في طلبِ نفسِه',
    countOf(REQS, 'throw forbidden("لا يمكنك اعتماد طلبك بنفسك")') === 2],
  ['والأدونُ يحكم بالحكم نفسِه لا بغيره',
    has(ACTIONS, 'export async function teamDomain(empId, role = "")')],
  ['وموظّفُ الموارد لا ينوب عن المدير — الحدُّ القديم باقٍ',
    has(REQS, 'throw forbidden("هذا الطلب بانتظار المدير المباشر")')],
]);

check('name-is-the-signature', 'الاسمُ هو التوقيع — لا صورةَ تُطلَب', [
  ['لا حارسَ توقيعٍ على الخطابات', !has(REQS, 'assertSignedIfLetter')],
  ['ولا على إقرار المخالصة', !has(REQS, 'assertSignedIfSettlement')],
  ['ولا على نموذج الإجازة',
    !has(ACTIONS, 'أشّر على إقرار التوقيع')],
  ['و«التوقيع المعتمد» خرج من شرط اكتمال الملفّ',
    !has(ACTIONS, '["التوقيع المعتمد", !!pu?.has_signature]')],
  ['وصورةٌ وصلت من جهازٍ قديم تُحفظ ولا تُفشل اعتمادًا',
    has(REQS, 'تعذّر حفظُ صورة التوقيع')],
  ['والاسمُ يُختم في الأدون كما كان',
    has(ACTIONS, 'portal_actor_login: ctx?.user?.login')],
]);

check('bank-name-is-a-name', 'اسمُ البنك اسمٌ لا رقم', [
  ['الخانةُ تُعرَف بمفاتيحها الثلاثة',
    has(ACTIONS, 'const BANK_NAME_KEY = /اسم البنك|bankName|bank_name/i')],
  ['وما لا حرفَ فيه يُردّ', has(ACTIONS, 'if (!HAS_LETTER.test(v))')],
  ['وما خالطته أرقامٌ يُردّ', has(ACTIONS, 'else if (/\\d/.test(v))')],
  ['والفحصُ في طريق إنشاء الطلب', has(ACTIONS, 'assertContactShapes(params)')],
]);

check('manager-is-one-definition', 'المديرُ تعريفٌ واحد: شاشةً ووارِدًا واعتمادًا', [
  ['أقسامُ المدير تُقرأ مرّةً وتُخبَّأ',
    has(ACTIONS, 'const deptCache = new Map()')
    && has(ACTIONS, 'async function managedDepartments(')],
  ['ووارِدُ الطلبات يضمّ من تحت إدارته لكلِّ مستخدم',
    has(ACTIONS, 'export async function teamRequestDomain(')
    && has(ACTIONS, 'const teamDom = empId ? await teamRequestDomain(empId) : null;')
    && has(ACTIONS, 'deptDomain, teamDom, roleDomain')],
  ['ولا يُقصَر على حاملِ دور «مدير»',
    !has(ACTIONS, 'if (role === "manager" && empId) {')],
  ['ومديرُ القسم مديرٌ في فحص السلسلة',
    has(ACTIONS, 'const mine = await managedDepartmentIds(actor);')
    && has(ACTIONS, 'if (mine.includes(dept)) return true;')],
  ['ويعتمد مرحلتَه ولو كان دورُه «موظف»',
    has(REQS, 'const standInManager = stage === "manager" && !isApprover')
    && has(REQS, 'if (standInManager) return rec;')],
  ['ولا يعتمد طلبَ نفسِه بهذا الباب',
    has(REQS, '&& String(rec.empId) !== "E" + user.odooEmployeeId')],
  ['وبطاقةُ «فريقي» تظهر لكلِّ مستخدم',
    has(BUNDLE, '((i!=="")?[["فريقي"')
    && !has(BUNDLE, '((i==="manager"||i==="hr")?[["فريقي"')],
]);

check('team-attendance', 'حضورُ الفريق بالساعة في شاشة المدير', [
  ['الخادمُ يردّ ساعةَ الحضور والانصراف',
    has(ACTIONS, 'checkIn: inAt[r.id] || ""')
    && has(ACTIONS, 'checkOut: outAt[r.id] || ""')],
  ['وبتوقيت الرياض لا بتوقيت غرينتش',
    has(ACTIONS, 'const odooDtToRiyadhTime = (v)')
    && has(ACTIONS, 'const hhmm = (v) => (v ? odooDtToRiyadhTime(v) : "");')],
  ['وأوّلُ بصمةٍ حضورُه وآخرُ انصرافٍ انصرافُه',
    has(ACTIONS, 'order: "check_in asc"')],
  ['ونوعُ الإجازة لا كلمةُ «في إجازة» وحدَها',
    has(ACTIONS, 'leaveKind[k] = l.holiday_status_id?.[1]')],
  ['والقائمةُ مرتَّبةٌ بالقسم ثمّ بالاسم',
    has(ACTIONS, 'String(a.dept || "ـ").localeCompare')],
  ['والرقمُ الوظيفيُّ يُقرأ فلا تُعرَض «#» فارغة',
    has(ACTIONS, '[...EMP_FIELDS, "registration_number", "barcode"]')
    && has(ACTIONS, 'await availableFields("hr.employee", wanted)')],
  ['والموارد البشرية ترى المنشأةَ كلَّها',
    has(ACTIONS, 'const TEAM_IS_EVERYONE = ["hr", "hrm", "admin"]')],
  ['والفريقُ يُقرأ في الإقلاع لكلِّ دور',
    !has(HOME, 'role === "employee" ? EMPTY')],
  ['والشاشةُ تعرض الساعةَ مكانَ «الوردية» الفارغة',
    has(BUNDLE, 'p.checkIn?`حضر ${p.checkIn}`:"لم يبصم بعد"')
    && !has(BUNDLE, 'children:["الوردية: ",p.shift')],
]);

check('manager-asks-for-himself', 'المديرُ يطلب لنفسه — ولا يرفع لفريقه كلَّ شيء', [
  ['قائمةٌ مغلقةٌ لما يُرفع نيابةً',
    has(ACTIONS, 'const MANAGER_ONBEHALF_DEFAULT = [')],
  ['وتُقرأ من إعدادات أودو فتُبدَّل بلا نشر',
    has(ACTIONS, '"sharqia_portal.manager_onbehalf_services"')],
  ['وما ليس فيها يُردّ باسمه', has(ACTIONS, 'يطلبها الموظفُ لنفسه')],
  ['ونيابتُه على فريقه هو بالتعريف الواحد',
    has(ACTIONS, 'if (!(await isLineManagerOf(me, want)))')
    && !has(ACTIONS, '[["id", "=", want], ["parent_id", "=", me]]')],
  ['والموارد البشرية ومديرُها يرفعان عن الجميع',
    has(ACTIONS, 'if (["hr", "hrm", "admin"].includes(role)) {')],
]);

// ⚠️ دالّةُ `@api.model` في أودو تُنادى **بلا وسائط**. و`[[]]` تمرّ قائمةً
//   فارغةً وسيطًا أوّلَ فيردّ أودو «takes 1 positional argument but 2 were
//   given» — ويُبتلَع الخطأُ إلى نسخةِ طوارئ بتحذيرٍ في السجلّ وحدَه، فتبدو
//   الميزةُ عاملةً وهي معطَّلة. نامَ عيبان منهما في main منذ ٣.١٩٠.٠ وظهرا
//   أوّلَ نشرٍ بعده: مسارُ الاعتماد (يُقرأ من الحزمة لا من أودو) وإعدادُ
//   بصمة الوجه (يُقرأ مُطفأً دائمًا).
check('api-model-calls', 'دوالُّ @api.model تُنادى بلا وسائط', [
  ['مسارُ الاعتماد',
    has(ACTIONS, '"sharqia_flow_map", [])')
    && !has(ACTIONS, '"sharqia_flow_map", [[]])')],
  ['وإعدادُ بصمة الوجه',
    has(ACTIONS, '"sharqia_face_conf", [])')
    && !has(ACTIONS, '"sharqia_face_conf", [[]])')],
  ['ولا نداءَ آخرَ بقائمةٍ فارغةٍ داخل قائمة',
    !/execKw\("[^"]+", "[A-Za-z_][A-Za-z0-9_]*", \[\[\]\]/.test(ACTIONS)],
]);

const TRUTH = read('public/sq-truth.js');

check('no-false-empty', 'الفراغُ لا يُعرَض كأنّه حقيقة', [
  ['طبقةُ الصدق موجودةٌ بمصدرٍ مقروء', !!TRUTH],
  ['وتُحقَن في صفحة التطبيق',
    has(SERVER, 'const withTruth = (src)') && has(SERVER, 'withTruth(withFresh(')],
  ['وآخرُ إقلاعٍ ناجحٍ يُحفَظ على الجهاز',
    has(TRUTH, 'localStorage.setItem(KEY, JSON.stringify(payload));')],
  ['والناقصُ لا يُحفَظ على أنّه كامل',
    has(TRUTH, 'if (j && !(j.partial && j.partial.length)) save(j);')],
  ['ويُردّ بدل الفراغ إن تعذّر الخادم',
    has(TRUTH, 'return new Response(body, {')],
  ['ويُقال متى حُفظ',
    has(TRUTH, 'هذه آخرُ بياناتٍ محفوظة') && has(TRUTH, 'function whenText(at)')],
  ['وبلا محفوظٍ لا يُختلَق شيء',
    has(TRUTH, 'ولا توجد نسخةٌ محفوظةٌ على هذا الجهاز')],
  ['وفيه «إعادة المحاولة»', has(TRUTH, 'إعادة المحاولة')],
  ['و٤٠١ ليست عطلًا بل جلسةٌ انتهت', has(TRUTH, 'res.status === 401')],
  ['وصاحبُه مكتوبٌ فيه، فيبقى له ويُمسَح لغيره',
    has(TRUTH, 'var KEY = "sq.snap";')
    && has(TRUTH, 'login: whoami()') && has(TRUTH, 'function stampOwner()')
    && has(TRUTH, 'if (v.login && me && v.login !== me) return null;')
    && has(WIPE, 'if (!t || (t.login && t.login !== keep)) {')
    && has(WIPE, 'window.localStorage.removeItem(SNAP);')],
  ['والخبرُ المفصَّل لا يمحوه المجمَل',
    has(TRUTH, 'if (kind === "down" && barKind === "stale"')],
  ['ووسمُ عامل الخدمة يُقرأ فلا يُعرَض القديمُ كأنّه طازج',
    has(TRUTH, 'res.headers.get("X-SQ-Stale")')
    && has(read('public/sw.js') || '', 'head.set("X-SQ-Stale"')],
  ['ومهلةُ الإقلاع في عامل الخدمة ثلاثون ثانيةً لا ثمانٍ',
    has(read('public/sw.js') || '', 'fetchT(req, isBoot ? 30000 : 8000)')],
  ['والفحصُ في متصفّحٍ حقيقيّ موجود', !!read('tools/truth-probe.mjs')],
]);

check('team-is-the-whole-tree', 'فريقُ المدير شجرتُه كاملةً لا صفُّه الأوّل', [
  ['شاشةُ «فريقي» بالشجرة', has(ACTIONS, '["id", "child_of", empId]')],
  ['وأقسامُه بفروعها', has(ACTIONS, '["department_id", "child_of", deptIds]')],
  ['ووارِدُ الطلبات بالتعريف نفسِه',
    has(ACTIONS, '["employee_id.id", "child_of", id]')
    && has(ACTIONS, '["employee_id.department_id", "child_of", deptIds]')],
  ['ولا يبقى الصفُّ الأوّلُ وحدَه',
    !has(ACTIONS, '"|", ["parent_id", "=", empId],')],
  ['ومرحلةُ المدير ليست «شاغرة» ومديرُ القسم قائم',
    has(ACTIONS, 'const chain = [e.parent_id?.[0] || null, deptBoss.get(e.department_id?.[0]) || null];')
    && !has(ACTIONS, 'out.set(id, !boss || boss === id || !able.has(boss));')],
  ['والاعتمادُ يتبع القسمَ بفروعه',
    has(ACTIONS, '["id", "child_of", mine]')],
]);

check('the-app-can-be-zoomed', 'التكبيرُ مسموح — لمن ضعُف بصرُه', [
  ['المنعُ رُفع من وسم العرض',
    has(SERVER, 'const withZoom = (src)')
    && has(SERVER, 'maximum-scale=5.0, viewport-fit=cover')],
  ['ويُطبَّق فعلًا', has(SERVER, 'withSchedule(withZoom(')],
]);

check('read-all-is-visible', '«تعليم الكل مقروء» يُرى في الوضعين', [
  ['لا أبيضُ على أبيض',
    !has(BUNDLE, 'background:"#ffffff18",border:"none",borderRadius:9,'
      + 'padding:"6px 10px",color:"#fff"')],
  ['بل حدٌّ بلون النصّ ولونٌ موروث',
    has(BUNDLE, 'border:"1px solid currentColor"')],
  ['والرقعةُ بمصدرٍ مقروء', !!read('tools/patch-readall-contrast.pl')],
]);

// ── التقرير ───────────────────────────────────────────────────────────
let bad = 0;
for (const r of results) {
  if (r.ok) {
    console.log(`PASS  [${r.id}]  ${r.what}`);
  } else {
    bad++;
    console.log(`FAIL  [${r.id}]  ${r.what}`);
    for (const f of r.failed) console.log(`        ✗ ${f}`);
  }
}
console.log('');
console.log(bad
  ? `RESULT: ${results.length - bad}/${results.length} — ${bad} تصليحًا غائبًا أو عائدًا`
  : `RESULT: ${results.length}/${results.length} — كلُّ التصليحات قائمة`);
process.exit(bad ? 1 : 0);
