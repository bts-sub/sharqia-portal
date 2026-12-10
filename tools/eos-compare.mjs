// ===========================================================================
// tools/eos-compare.mjs — الطرقُ الثلاثُ لحساب مدّة الخدمة، جنبًا إلى جنب.
//
// ⚠️ غرضُه حسمُ الفرق مع «قوى» برقمٍ لا بظنّ: يُعطى المثالُ نفسُه، فتُطبع
//    نتيجةُ كلِّ طريقةٍ، فتُختار التي تطابق — وتُثبَّت في eos.js وتُضاف
//    إلى eos-check.mjs مثالًا دائمًا.
//
// التشغيل:
//   node tools/eos-compare.mjs 2019-01-01 2026-01-01 10000 resign
//   الأسباب: expiry · employer · resign · mutual · force · art87w · art80
// ===========================================================================
const [from, to, wageArg, reason = 'expiry'] = process.argv.slice(2);
if (!from || !to || !wageArg) {
  console.error('الاستعمال: node tools/eos-compare.mjs <من> <إلى> <الأجر> [السبب]');
  process.exit(2);
}
const wage = Number(wageArg);
const a = new Date(from + 'T00:00:00');
const b = new Date(to + 'T00:00:00');

/** فرقٌ تقويميٌّ بالسنوات والشهور والأيام. */
function ymd(x, y) {
  let Y = y.getFullYear() - x.getFullYear();
  let M = y.getMonth() - x.getMonth();
  let D = y.getDate() - x.getDate();
  if (D < 0) { M -= 1; D += new Date(y.getFullYear(), y.getMonth(), 0).getDate(); }
  if (M < 0) { Y -= 1; M += 12; }
  return { Y, M, D };
}

const dayMs = 86400000;
const rawDays = Math.round((b - a) / dayMs);
const t = ymd(a, b);

// ⚠️ ثلاثةُ فروقٍ مجتمعة، وكلُّ واحدٍ منها يُزحزح المبلغَ بعشراتِ الريالات:
//   · هل يومُ النهاية محسوبٌ (+١ يوم)؟
//   · أتُقسَم الأيامُ كلُّها على ٣٦٥، أم تُجمع السنواتُ والشهورُ ÷١٢
//     والأيامُ ÷٣٦٥؟
//   · وأيُّ تقريبٍ يقع في النهاية؟
// المدّةُ شاملةً يومَ النهاية — أساسُ طريقةِ قوى (و).
const inc = ymd(a, new Date(b.getFullYear(), b.getMonth(), b.getDate() + 1));

const METHODS = {
  'أ) أيام ÷ ٣٦٥ (يومُ النهاية غيرُ محسوب)': rawDays / 365,
  'ب) أيام ÷ ٣٦٥ (يومُ النهاية محسوب)': (rawDays + 1) / 365,
  'ج) سنوات + شهور÷١٢ + أيام÷٣٦٥': t.Y + t.M / 12 + t.D / 365,
  'د) سنوات + شهور÷١٢ + (أيام+١)÷٣٦٥': t.Y + t.M / 12 + (t.D + 1) / 365,
  'هـ) أيام ÷ ٣٦٠ (السنة التجاريّة)': rawDays / 360,
  'و) قوى ✔ شاملًا يومَ النهاية: سنوات + شهور÷١٢ + أيام÷٣٦٠':
    inc.Y + inc.M / 12 + inc.D / 360,
};

function art84(years) {
  return Math.min(years, 5) * 0.5 * wage + Math.max(0, years - 5) * wage;
}
function rate(years) {
  if (reason === 'art80') return 0;
  if (reason === 'resign') {
    if (years < 2) return 0;
    if (years < 5) return 1 / 3;
    if (years < 10) return 2 / 3;
    return 1;
  }
  return 1;
}
const n2 = (x) => (Math.round(x * 100) / 100).toLocaleString('en-US',
  { minimumFractionDigits: 2, maximumFractionDigits: 2 });

console.log(`من ${from} إلى ${to} · الأجر ${wage} · السبب ${reason}`);
console.log(`أيامٌ خام: ${rawDays} · تقويميًّا: ${t.Y} سنة و${t.M} شهرًا و${t.D} يومًا`);
console.log(`شاملًا يومَ النهاية: ${rawDays + 1} يومًا · ${inc.Y} سنة و${inc.M} شهرًا و${inc.D} يومًا`);
console.log('');
console.log('| الطريقة | السنوات | المكافأة الكاملة | النسبة | المستحق |');
console.log('|---|---|---|---|---|');
for (const [name, years] of Object.entries(METHODS)) {
  const full = art84(years);
  const r = rate(years);
  console.log(`| ${name} | ${years.toFixed(6)} | ${n2(full)} | ${Math.round(r * 100)}% | **${n2(full * r)}** |`);
}
console.log('');
console.log('✔ المستعمَلةُ في eos.js هي (و) — طريقةُ قوى. حُسمت بمثالِ المالك:');
console.log('  من 2022-12-01 إلى 2026-12-01 بأجر 4000 ⇒ قوى 8,005.56 · (و) تطابقه');
console.log('  و(أ) كانت تُخرج 8,005.48. والمثالُ مثبَّتٌ في tools/eos-check.mjs.');
