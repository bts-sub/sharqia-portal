#!/usr/bin/perl
# ===========================================================================
# patch-overtime.pl — «عمل إضافي»: بدايةٌ ونهايةٌ في النموذج.
#
# ⚠️ السبب: الخدمةُ كانت بلا حقلَي وقتٍ إطلاقًا — حقلا «من الساعة/إلى
#    الساعة» في النموذج العامّ معلَّقان على شرطِ «استئذان» وحدَه. فكلُّ طلبِ
#    عملٍ إضافيّ يصل أودو بلا بدايةٍ ولا نهاية، ومعه تاريخٌ وسببٌ لا غير.
#    وأودو (19.0.1.224.0) صار يسجّله في سجلِّ حضورٍ مستقلٍّ يحتاج الوقتين،
#    فبلا هذه الرقعة يمتنع التسجيلُ ويُقال السبب — صوابٌ لكنّه لا يُنجز
#    الخدمة.
#
#   · الحقلان يظهران لـ«استئذان» كما كانا، ولـ«عمل إضافي» بتسميتين أوضح.
#   · والتحقّقُ قبل الإرسال: لا طلبَ عملٍ إضافيٍّ بلا تاريخٍ ووقتين.
#
# ⚠️ «تصريح خروج» فيه العلّةُ نفسُها (خدمةٌ بالساعة بلا حقلَي وقت) ولم
#    تُمسّ هنا: ليست في نطاق هذا البند، ومسارُها قيد الدمج مع «استئذان».
# ===========================================================================
use strict;
use warnings;

my $FILE = "public/index.html";
open(my $in, "<:raw", $FILE) or die "تعذّر فتح $FILE: $!";
my $src = do { local $/; <$in> };
close $in;
my $before = length($src);

my @P;

# ── ١ · حقلا الوقت: يظهران للعمل الإضافي أيضًا، وبتسميتَيه ─────────────
push @P, [
  q~c==="attend"&&e.includes("استئذان")&&r.jsxs("div",{style:{display:"flex",gap:12,flexWrap:"wrap"},children:[r.jsx("div",{style:{flex:"1 1 150px",minWidth:150},children:r.jsx(O,{label:"من الساعة",children:r.jsx("input",{type:"time",style:F(l),value:p.from||"",onChange:U("from")})})}),r.jsx("div",{style:{flex:"1 1 150px",minWidth:150},children:r.jsx(O,{label:"إلى الساعة",children:r.jsx("input",{type:"time",style:F(l),value:p.to||"",onChange:U("to")})})})]})~,
  q~c==="attend"&&(e.includes("استئذان")||e.includes("عمل إضافي"))&&r.jsxs("div",{style:{display:"flex",gap:12,flexWrap:"wrap"},children:[r.jsx("div",{style:{flex:"1 1 150px",minWidth:150},children:r.jsx(O,{label:e.includes("عمل إضافي")?"بداية العمل الإضافي *":"من الساعة",children:r.jsx("input",{type:"time",style:F(l),value:p.from||"",onChange:U("from")})})}),r.jsx("div",{style:{flex:"1 1 150px",minWidth:150},children:r.jsx(O,{label:e.includes("عمل إضافي")?"نهاية العمل الإضافي *":"إلى الساعة",children:r.jsx("input",{type:"time",style:F(l),value:p.to||"",onChange:U("to")})})})]})~,
];

# ── ٢ · التحقّق قبل الإرسال ───────────────────────────────────────────
#   ⚠️ العابرُ لمنتصف الليل مسموح (22:00 ← 02:00): أودو يحسبه يومًا تاليًا،
#      فلا يُشترط أن تكون النهايةُ بعد البداية رقميًّا.
push @P, [
  q~const E9=[],u9=m9=>{E9.push(m9)};~,
  q~const E9=[],u9=m9=>{E9.push(m9)};if(c==="attend"&&e.indexOf("عمل إضافي")>=0){if(!p.date)u9("حدّد تاريخ العمل الإضافي.");if(!p.from)u9("اكتب وقت بداية العمل الإضافي.");if(!p.to)u9("اكتب وقت نهاية العمل الإضافي.");if(p.from&&p.to&&p.from===p.to)u9("بدايةُ العمل الإضافي ونهايتُه لا يكونان وقتًا واحدًا.");}~,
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
