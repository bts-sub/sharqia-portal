#!/usr/bin/perl
# ===========================================================================
# patch-fix-punch.pl — «تصحيح بصمة»: دمجُ «تصحيح حضور» و«تصحيح انصراف».
#
#   · خيارٌ أوّلُ في النموذج: حضور · انصراف · كلاهما.
#   · وقتٌ لكلِّ جانبٍ طُلب (timeIn / timeOut) — وأودو يقرؤهما من
#     extra.fixKind (موديول sharqia_portal 19.0.1.223.0).
#   · وسببُ التصحيح اختيارٌ لا نصٌّ حرّ: نسيان بصمة · عطل جهاز ·
#     مهمة خارجية · أخرى.
#   · وبقيّةُ النموذج كما هي: المرفقات وتوقيع الموظف وزرُّ الإرسال —
#     القاعدةُ العامّة مطبَّقةٌ عليه أصلًا.
#
# ⚠️ والطلباتُ القديمةُ بالاسمين تبقى في «طلباتي» وتُفتح كما هي: الاسمان
#    يختفيان من قائمة الخدمات وحدَها، وأودو يظلّ يفهمهما.
# ===========================================================================
use strict;
use warnings;

my $FILE = "public/index.html";
open(my $in, "<:raw", $FILE) or die "تعذّر فتح $FILE: $!";
my $src = do { local $/; <$in> };
close $in;
my $before = length($src);

my @P;

# ── ١ · قائمةُ الخدمات: خدمةٌ واحدةٌ بدل اثنتين ───────────────────────
push @P, [
  q~"مهمة عمل","تصحيح حضور","تصحيح انصراف","استئذان بالساعات"~,
  q~"مهمة عمل","تصحيح بصمة","استئذان بالساعات"~,
];

# ── ٢ · بطاقاتُ مركز الحضور ───────────────────────────────────────────
push @P, [
  q~["تصحيح حضور","تصحيح بصمة الحضور",jt],["تصحيح انصراف","تصحيح بصمة الانصراف",jt]~,
  q~["تصحيح بصمة","حضورٌ أو انصرافٌ أو كلاهما",jt]~,
];

# ── ٣ · حقولُ النموذج ─────────────────────────────────────────────────
push @P, [
  q~c==="attend"&&e.includes("تصحيح")&&r.jsxs(r.Fragment,{children:[r.jsx(O,{label:"تاريخ التصحيح *",children:r.jsx("input",{type:"date",max:new Date().toISOString().slice(0,10),style:F(l),value:p.date||"",onChange:U("date")})}),r.jsx(O,{label:e.includes("انصراف")?"وقت الانصراف الصحيح *":"وقت الحضور الصحيح *",children:r.jsx("input",{type:"time",style:F(l),value:p.time||"",onChange:U("time")})})]})~,
  q~c==="attend"&&e.includes("تصحيح")&&r.jsxs(r.Fragment,{children:[r.jsx(O,{label:"ما المطلوب تصحيحه؟ *",children:r.jsx("div",{style:{display:"flex",gap:8},children:["حضور","انصراف","كلاهما"].map(fk9=>r.jsx("button",{onClick:()=>{Sq9tch("fixKind");k(pv9=>({...pv9,fixKind:fk9}))},style:{flex:1,padding:11,borderRadius:11,cursor:"pointer",fontFamily:te,fontWeight:700,fontSize:13.5,border:`1px solid ${p.fixKind===fk9?l.gold:l.border}`,background:p.fixKind===fk9?l.goldSoft:l.surfaceAlt,color:p.fixKind===fk9?l.gold:l.textSec},children:fk9},fk9))})}),r.jsx(O,{label:"تاريخ التصحيح *",children:r.jsx("input",{type:"date",max:new Date().toISOString().slice(0,10),style:F(l),value:p.date||"",onChange:U("date")})}),(p.fixKind==="حضور"||p.fixKind==="كلاهما")?r.jsx(O,{label:"وقت الحضور الفعلي *",children:r.jsx("input",{type:"time",style:F(l),value:p.timeIn||"",onChange:U("timeIn")})}):null,(p.fixKind==="انصراف"||p.fixKind==="كلاهما")?r.jsx(O,{label:"وقت الانصراف الفعلي *",children:r.jsx("input",{type:"time",style:F(l),value:p.timeOut||"",onChange:U("timeOut")})}):null,r.jsx(O,{label:"سبب التصحيح *",children:r.jsxs("select",{style:F(l),value:p.fixReason||"",onChange:U("fixReason"),children:[r.jsx("option",{value:"",children:"— اختر السبب —"}),["نسيان بصمة","عطل جهاز","مهمة خارجية","أخرى"].map(fr9=>r.jsx("option",{value:fr9,children:fr9},fr9))]})})]})~,
];

# ── ٤ · التحقّق قبل الإرسال ───────────────────────────────────────────
push @P, [
  q~const E9=[],u9=m9=>{E9.push(m9)};~,
  q~const E9=[],u9=m9=>{E9.push(m9)};if(c==="attend"&&e.indexOf("تصحيح")>=0){const kk9=String(p.fixKind||"");if(!kk9)u9("اختر ما تريد تصحيحه: الحضور أو الانصراف أو كليهما.");if(!p.date)u9("حدّد تاريخ اليوم المطلوب تصحيحه.");if((kk9==="حضور"||kk9==="كلاهما")&&!p.timeIn)u9("اكتب وقت الحضور الفعلي.");if((kk9==="انصراف"||kk9==="كلاهما")&&!p.timeOut)u9("اكتب وقت الانصراف الفعلي.");if(!String(p.fixReason||"").trim())u9("اختر سببَ التصحيح.");}~,
];

my $i = 0;
for my $p (@P) {
  $i++;
  my ($old, $new) = @$p;
  my $count = 0;
  my $pos = 0;
  while (($pos = index($src, $old, $pos)) >= 0) { $count++; $pos += length($old); }
  if ($count != 1) { die "✗ الرقعة $i: المرساةُ وُجدت $count مرّة (المطلوب ١). لم يُكتب شيء.\n"; }
  substr($src, index($src, $old), length($old)) = $new;
  print "✓ رقعة $i\n";
}

open(my $out, ">:raw", $FILE) or die "تعذّر الكتابة: $!";
print $out $src;
close $out;
printf "تمّ: %d رقعة · الحجم %d ← %d بايت\n", scalar(@P), $before, length($src);
