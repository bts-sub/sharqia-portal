// ═══ القاعدة العامة — على الخدمات كلِّها إلّا الإجازات ═══════════════
//
// ⚠️ درسُ ٣.١٧٣.٠، بالحرف: قطعتُ صفَّ «الموظف المستفيد/المدير» ونسيتُ
//    حارسَه `!Z&&` الذي يسبقه، فالتصق الحارسُ بالعنصر الذي بعده. وبعد
//    قطعِ العنوان بقي `!Z&&Z&&(كتلةُ الإجازة)` — شرطٌ لا يصدق أبدًا،
//    فاختفت حقولُ الإجازة كلُّها. الحقولُ لم تُحذف؛ المنطقُ انكسر.
//
//    فالقاعدة هنا: **كلُّ عنصرٍ يُقطع يُقطع بحارسه**، ويُفحص الناتجُ من
//    التصاقِ حارسٍ بغيره (`!Z&&Z&&`) قبل أن يُكتب الملفّ.
//
// ⚠️ والإجازاتُ لا تُمسّ: كلُّ قطعةٍ هنا داخل `!Z&&` (غيرُ الإجازة)، وسطرُ
//    «رقم الطلب» ثلاثيٌّ يخدم الطرفين — فيُفرَّغ طرفُه العامُّ وحدَه
//    (`Z?A:B` ⇐ `Z?A:null`) ويبقى طرفُ الإجازة كما هو حرفًا بحرف.
import fs from 'node:fs';
const P = '/home/pptruser/work/public/index.html';
let s = fs.readFileSync(P, 'utf8');
const orig = s;
const before = s.length;
let n = 0;

function spanFrom(idx, kind = 'r.jsx') {
  const b = s.lastIndexOf(kind, idx);
  let d = 0;
  for (let k = s.indexOf('(', b); k < s.length; k++) {
    if (s[k] === '(') d++;
    else if (s[k] === ')') { d--; if (!d) return [b, k + 1]; }
  }
  throw new Error('أقواسٌ غير متوازنة');
}
function cutGuarded(needle, label, kind = 'r.jsx') {
  const c = s.split(needle).length - 1;
  if (c !== 1) throw new Error(`${label}: وُجد ${c} مرّة لا مرّةً واحدة`);
  let [b, e] = spanFrom(s.indexOf(needle), kind);
  if (s.slice(b - 4, b) !== '!Z&&') throw new Error(`${label}: لا يسبقه !Z&& — يُراجَع يدويًّا`);
  b -= 4;
  if (s[e] !== ',') throw new Error(`${label}: لا فاصلةَ بعده`);
  s = s.slice(0, b) + s.slice(e + 1);
  n++;
  console.log(`✂ ${label}: ${e - b + 1} حرفًا (ومعه حارسُه)`);
}

// ١) صفُّ «الموظف المستفيد» و«المدير المباشر» — بحارسه هذه المرّة
cutGuarded('label:"الموظف المستفيد"', 'صفُّ الموظف والمدير', 'r.jsxs');
// ٢) «عنوان الطلب»
cutGuarded('label:"عنوان الطلب"', 'عنوان الطلب');
// ٣) «الأولوية» في الفورم (لا في شاشة الطلب)
cutGuarded('O,{label:"الأولوية"', 'الأولوية');

// ٤) «رقم الطلب»: يُفرَّغ طرفُ غيرِ الإجازة وحدَه، ويبقى سطرُ الإجازة
{
  const marker = ':r.jsx(O,{label:"رقم الطلب"';
  const c = s.split(marker).length - 1;
  if (c !== 1) throw new Error(`رقم الطلب: وُجد ${c} مرّة`);
  const mi = s.indexOf(marker);
  let d = 0, end = -1;
  for (let k = s.indexOf('(', mi); k < s.length; k++) {
    if (s[k] === '(') d++;
    else if (s[k] === ')') { d--; if (!d) { end = k + 1; break; } }
  }
  if (end < 0) throw new Error('رقم الطلب: أقواسٌ غير متوازنة');
  if (end - mi > 400) throw new Error('رقم الطلب: الطرفُ أكبرُ من المتوقَّع');
  s = s.slice(0, mi + 1) + 'null' + s.slice(end);
  n++;
  console.log(`✎ رقم الطلب: طرفُ غيرِ الإجازة صار null (${end - mi - 1} حرفًا) — وسطرُ الإجازة باقٍ`);
}

// ٥) الإقرارُ العامُّ يصير كارتَ «توقيع الموظف» (وكارتُ الإجازة لا يُمسّ)
{
  const old = '!Z&&r.jsxs("label",{style:{display:"flex",gap:9,alignItems:"center",marginBottom:14,cursor:"pointer"},children:[r.jsx("input",{type:"checkbox",checked:h.ack,onChange:C=>g({...h,ack:C.target.checked})}),r.jsx("span",{style:{fontSize:13.5,color:l.text},children:"أقرّ بصحة البيانات المُدخلة."})]})';
  if (s.split(old).length - 1 !== 1) throw new Error('مربّعُ الإقرار: ليس مرّةً واحدة');
  const card = '!Z&&r.jsxs("div",{style:{padding:12,borderRadius:12,background:l.goldSoft,border:`1px solid ${l.brand}44`,marginBottom:14},children:['
    + 'r.jsx("div",{style:{fontSize:12.5,fontWeight:800,color:l.text,marginBottom:7},children:"توقيع الموظف"}),'
    + 'r.jsx("div",{style:{background:"#fff",borderRadius:9,padding:"14px 10px 10px",textAlign:"center",marginBottom:7},children:'
    + 'r.jsx("div",{style:{display:"inline-block",fontFamily:te,fontWeight:800,fontSize:17,color:"#1A1A1A",borderBottom:"1px solid #9A9A9A",padding:"0 14px 4px"},children:(L&&L.name)||N.name||"—"})}),'
    + 'r.jsx("div",{style:{fontSize:11,color:l.textMut,textAlign:"center",marginBottom:9,lineHeight:1.8},children:"اسمُك كما هو في النظام هو توقيعُك على هذا النموذج."}),'
    + 'r.jsxs("label",{style:{display:"flex",gap:9,alignItems:"center",cursor:"pointer"},children:['
    + 'r.jsx("input",{type:"checkbox",checked:h.ack,onChange:C=>g({...h,ack:C.target.checked})}),'
    + 'r.jsx("span",{style:{fontSize:13,color:l.text},children:"أقرّ بصحة البيانات وأوقّع النموذج باسمي"})]})]})';
  s = s.replace(old, card);
  n++;
  console.log('✎ كارتُ توقيع الموظف حلَّ محلَّ مربّع الإقرار العامّ');
}

// ٦) «عدد النسخ» من تعريف بالراتب
{
  const needle = 'O,{label:"عدد النسخ"';
  if (s.split(needle).length - 1 !== 1) throw new Error('عدد النسخ: ليس مرّةً واحدة');
  let [b, e] = spanFrom(s.indexOf(needle), 'r.jsx');   // الحقل
  // غلافُه: r.jsx("div",{style:{flex:"1 1 150px",minWidth:150},children:<الحقل>})
  const wrapStart = s.lastIndexOf('r.jsx("div",{style:{flex:"1 1 150px",minWidth:150},children:', b);
  if (wrapStart < 0 || b - wrapStart > 80) throw new Error('عدد النسخ: غلافُه غيرُ متوقَّع');
  let d = 0, wrapEnd = -1;
  for (let k = s.indexOf('(', wrapStart); k < s.length; k++) {
    if (s[k] === '(') d++;
    else if (s[k] === ')') { d--; if (!d) { wrapEnd = k + 1; break; } }
  }
  if (s[wrapEnd] !== ',') throw new Error('عدد النسخ: لا فاصلةَ بعد غلافه');
  s = s.slice(0, wrapStart) + s.slice(wrapEnd + 1);
  n++;
  console.log(`✂ عدد النسخ: ${wrapEnd - wrapStart + 1} حرفًا`);
}

// ══ فحصُ ما بعد القطع: لا حارسَ التصق بغيره ══
// ⚠️ بالعدد لا بالوجود: «[,» وغيرُها تقع في الحزمة المصغَّرة أصلًا
//    (مصفوفاتٌ متفرّقة)، فيُقارَن عددُها قبل القطع وبعده — وزيادتُه وحدَها
//    هي الأثرُ الخاطئ.
const bad = ['!Z&&Z&&', '!Z&&!Z&&', ',,', '[,', ',]'];
const count = (txt, nd) => txt.split(nd).length - 1;
for (const b of bad) {
  const was = count(orig, b), now = count(s, b);
  if (now > was) throw new Error(`أثرُ قطعٍ خاطئ: «${b}» كان ${was} وصار ${now}`);
}
console.log('فحصُ أثرِ القطع: لا زيادةَ في أيٍّ من', bad.length, 'أنماط');
if (n !== 6) throw new Error('عددُ الخطوات ليس ستًّا');
fs.writeFileSync(P, s);
console.log(`تمّ: ${before} ← ${s.length}`);
