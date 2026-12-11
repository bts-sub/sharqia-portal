// ═══ القاعدة العامة (أولًا ١ و٢): يُرفع من رأس كلِّ فورم ما لا يُقرأ ═══
// ⚠️ القطعُ بمطابقة الأقواس لا بنصٍّ منسوخ: الحزمةُ مصغَّرةٌ وسطرٌ واحد،
//    ونصٌّ منسوخٌ يصيب اليومَ ويخطئ غدًا. وكلُّ خطوةٍ تُثبِت ما تتوقّعه
//    قبل أن تقطع، فإن تغيّرت الحزمةُ سقط الترقيعُ ولم يُفسد شيئًا.
// ⚠️ ولا يُعطَّل تعبيرٌ بإضافة «،!1&&» داخل قوسين: ذاك قلبَ قيمةَ القوسين
//    إلى false مرّةً فاختفت الشاشةُ كلُّها (٣.١٥٩.٠). يُقطع المتنُ قطعًا.
import fs from 'node:fs';
const P = '/home/pptruser/work/public/index.html';
let s = fs.readFileSync(P, 'utf8');
const before = s.length;
let cuts = 0;

function spanFrom(idx) {              // من r.jsx( السابقة إلى قوسها المغلق
  const b = s.lastIndexOf('r.jsx', idx);
  let depth = 0;
  for (let k = s.indexOf('(', b); k < s.length; k++) {
    if (s[k] === '(') depth++;
    else if (s[k] === ')') { depth--; if (!depth) return [b, k + 1]; }
  }
  throw new Error('أقواسٌ غير متوازنة');
}

function cutOne(needle, label, { guardPrefix = null } = {}) {
  const n = s.split(needle).length - 1;
  if (n !== 1) throw new Error(`${label}: وُجد ${n} مرّة لا مرّةً واحدة`);
  let [b, e] = spanFrom(s.indexOf(needle));
  if (guardPrefix) {
    if (s.slice(b - guardPrefix.length, b) !== guardPrefix)
      throw new Error(`${label}: لم يسبقه ${guardPrefix}`);
    b -= guardPrefix.length;
  }
  if (s[e] !== ',') throw new Error(`${label}: لا فاصلةَ بعده بل ${JSON.stringify(s[e])}`);
  s = s.slice(0, b) + s.slice(e + 1);     // المتنُ والفاصلةُ معًا
  cuts++;
  console.log(`✂ ${label}: ${e - b + 1} حرفًا`);
}

// ١) صفُّ «الموظف المستفيد» و«المدير المباشر» — يُقطع الصفُّ كلُّه
{
  const i = s.indexOf('label:"الموظف المستفيد"');
  const j = s.indexOf('label:"المدير المباشر"');
  if (i < 0 || j < 0 || j < i) throw new Error('صفُّ الموظف/المدير غير موجود');
  // الصفُّ الحاضن: أقربُ r.jsxs("div" قبلهما يسعهما معًا
  let b = i, span;
  for (;;) {
    b = s.lastIndexOf('r.jsxs("div"', b - 1);
    if (b < 0) throw new Error('لم يُوجد الصفُّ الحاضن');
    span = (function () { let d = 0; for (let k = s.indexOf('(', b); k < s.length; k++) { if (s[k] === '(') d++; else if (s[k] === ')') { d--; if (!d) return [b, k + 1]; } } })();
    if (span[0] < i && span[1] > j + 40) break;
  }
  const [rb, re] = span;
  if (s[re] !== ',') throw new Error('صفُّ الموظف/المدير: لا فاصلةَ بعده');
  if (!/الموظف المستفيد/.test(s.slice(rb, re)) || !/المدير المباشر/.test(s.slice(rb, re)))
    throw new Error('الصفُّ لا يحوي الحقلين');
  if (re - rb > 900) throw new Error('الصفُّ أكبرُ من المتوقَّع — قد يبتلع غيرَه');
  s = s.slice(0, rb) + s.slice(re + 1);
  cuts++;
  console.log(`✂ صفُّ الموظف المستفيد والمدير المباشر: ${re - rb + 1} حرفًا`);
}

// ٢) «عنوان الطلب» — يُبنى من اسم الخدمة ولا يُعرَض
cutOne('label:"عنوان الطلب"', 'عنوان الطلب', { guardPrefix: '!Z&&' });

// ٣) «الأولوية» — تُرفع من الخدمات كلِّها
cutOne('O,{label:"الأولوية"', 'الأولوية', { guardPrefix: '!Z&&' });


// ٤) سطرُ «رقم الطلب» (والاسمُ والمدير في مسار الإجازة): يُرفع من رأس
//    الفورم. الرقمُ يصل في رسالة النجاح، والاسمُ يظهر مرّةً في كارت
//    التوقيع أسفلَ الفورم.
// ⚠️ وهو **ثلاثيٌّ** (Z ? ... : ...) وأوّلُ عنصرٍ في مصفوفة children:
//    يُقطع العنصرُ كلُّه بفاصلته. وتعطيلُ طرفٍ منه بـ«!1&&» يقلب قيمةَ
//    القوسين فتختفي الشاشة (وقع في ٣.١٥٩.٠).
{
  const anchor = 'children:[Z?r.jsx("div",{style:{fontSize:11.5,color:l.textMut,lineHeight:1.9';
  const n = s.split(anchor).length - 1;
  if (n !== 1) throw new Error(`حاضنُ رأس الفورم: وُجد ${n} مرّة`);
  const start = s.indexOf(anchor) + 'children:['.length;
  if (s.slice(start, start + 2) !== 'Z?') throw new Error('رأسُ الفورم لا يبدأ بـZ?');
  const marker = ':r.jsx(O,{label:"رقم الطلب"';
  const mi = s.indexOf(marker, start);
  if (mi < 0) throw new Error('طرفُ الثلاثيّ الآخر غير موجود');
  let d = 0, end = -1;
  for (let k = s.indexOf('(', mi); k < s.length; k++) {
    if (s[k] === '(') d++;
    else if (s[k] === ')') { d--; if (!d) { end = k + 1; break; } }
  }
  if (end < 0) throw new Error('أقواسُ الثلاثيّ غير متوازنة');
  if (s[end] !== ',') throw new Error('لا فاصلةَ بعد الثلاثيّ');
  if (end - start > 1200) throw new Error('الثلاثيُّ أكبرُ من المتوقَّع');
  s = s.slice(0, start) + s.slice(end + 1);
  cuts++;
  console.log(`✂ سطرُ رقم الطلب/الاسم/المدير: ${end - start + 1} حرفًا`);
}

// ٥) الإقرارُ يصير كارتَ «توقيع الموظف» — نفسَ كارت فورم الإجازة حرفًا:
//    اسمُ صاحب الطلب تحت خطٍّ، وتحته «اسمُك كما هو في النظام هو توقيعُك»،
//    ومربّعُ «أقرّ بصحة البيانات وأوقّع النموذج باسمي».
{
  const old = '!Z&&r.jsxs("label",{style:{display:"flex",gap:9,alignItems:"center",marginBottom:14,cursor:"pointer"},children:[r.jsx("input",{type:"checkbox",checked:h.ack,onChange:C=>g({...h,ack:C.target.checked})}),r.jsx("span",{style:{fontSize:13.5,color:l.text},children:"أقرّ بصحة البيانات المُدخلة."})]})';
  const n = s.split(old).length - 1;
  if (n !== 1) throw new Error(`مربّعُ الإقرار: وُجد ${n} مرّة`);
  const card = '!Z&&r.jsxs("div",{style:{padding:12,borderRadius:12,background:l.goldSoft,border:`1px solid ${l.brand}44`,marginBottom:14},children:['
    + 'r.jsx("div",{style:{fontSize:12.5,fontWeight:800,color:l.text,marginBottom:7},children:"توقيع الموظف"}),'
    + 'r.jsx("div",{style:{background:"#fff",borderRadius:9,padding:"14px 10px 10px",textAlign:"center",marginBottom:7},children:'
    + 'r.jsx("div",{style:{display:"inline-block",fontFamily:te,fontWeight:800,fontSize:17,color:"#1A1A1A",borderBottom:"1px solid #9A9A9A",padding:"0 14px 4px"},children:(L&&L.name)||N.name||"—"})}),'
    + 'r.jsx("div",{style:{fontSize:11,color:l.textMut,textAlign:"center",marginBottom:9,lineHeight:1.8},children:"اسمُك كما هو في النظام هو توقيعُك على هذا النموذج."}),'
    + 'r.jsxs("label",{style:{display:"flex",gap:9,alignItems:"center",cursor:"pointer"},children:['
    + 'r.jsx("input",{type:"checkbox",checked:h.ack,onChange:C=>g({...h,ack:C.target.checked})}),'
    + 'r.jsx("span",{style:{fontSize:13,color:l.text},children:"أقرّ بصحة البيانات وأوقّع النموذج باسمي"})]})]})';
  s = s.replace(old, card);
  cuts++;
  console.log('✎ كارتُ توقيع الموظف: حلّ محلّ مربّع الإقرار');
}


// ٦) رأسُ الرئيسية: الشعارُ جنبَ «مرحبًا بك» على اليمين، وأكبرُ وأوضح.
//    كان بعد النصّ والنصُّ flex:1، فيُدفع الشعارُ إلى وسط الشريط بعيدًا عن
//    الكلمة التي يُفترض أن يجاورها. والزرّان يبقيان على الشمال وحدهما.
{
  const txt = 'r.jsx("div",{style:{flex:1,minWidth:0,fontSize:15.5,fontWeight:800,whiteSpace:"nowrap",overflow:"hidden",textOverflow:"ellipsis"},children:"مرحبًا بك"})';
  const img = 'r.jsx("img",{src:"/logo-mark.png?v=2",alt:t.companyName,style:{height:24,width:"auto",display:"block",opacity:.9,flexShrink:0}})';
  const old = txt + ',' + img;
  const n = s.split(old).length - 1;
  if (n !== 1) throw new Error(`رأسُ الرئيسية: وُجد ${n} مرّة`);
  const img2 = 'r.jsx("img",{src:"/logo-mark.png?v=2",alt:t.companyName,style:{height:32,width:"auto",display:"block",opacity:1,flexShrink:0}})';
  s = s.replace(old, img2 + ',' + txt);
  cuts++;
  console.log('✎ رأسُ الرئيسية: الشعارُ أوّلًا (يمينًا) وبارتفاع ٣٢');
}

if (cuts !== 6) throw new Error('عددُ الخطوات ليس ستًّا');
fs.writeFileSync(P, s);
console.log(`النهائي: ${s.length} حرفًا`);
