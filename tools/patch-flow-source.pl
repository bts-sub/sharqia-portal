#!/usr/bin/perl
# ===========================================================================
# patch-flow-source.pl — مسارُ الاعتماد من أودو لا من جدولٍ في الحزمة.
#
# ⚠️ السبب: المسارُ كان موصوفًا في ثلاثة مواضع — أودو، وخادمُ البوابة،
#    وجدولا الحزمة (Ar للتصنيفات وSv9 للخدمات). وقد اختلفت فعلًا: جدولُ
#    الحزمة بلا مرحلة «مدير الموارد البشرية» (hrm)، وأودو والخادم بها.
#    فالموظفُ يرى في معاينة طلبه قبل إرساله مسارًا من أربع محطّاتٍ ثمّ
#    يُحاسَب على خمس. (والطلباتُ القائمةُ كانت سليمةً أصلًا: مسارُها يصل
#    مع كلِّ سجلٍّ من الخادم، والحزمةُ تقرأ rec.flow لا جدولَها.)
#
#   · Wf تقرأ window.Sq9flow أوّلًا (خريطةُ أودو) ثمّ جدولَها نسخةَ طوارئ.
#   · والخريطةُ تصل في قسم flows من /api/home، ويضعها سكربتُ sq-flow.js
#     في window.Sq9flow قبل أن تُرسَم أيُّ شاشة.
# ===========================================================================
use strict;
use warnings;

my $FILE = "public/index.html";
open(my $in, "<:raw", $FILE) or die "تعذّر فتح $FILE: $!";
my $src = do { local $/; <$in> };
close $in;
my $before = length($src);

my @P;

# ── ١ · المسارُ من أودو أوّلًا ─────────────────────────────────────────
#   ⚠️ والاسمُ المستعمَلُ هنا هو اسمُ الخدمة كما يراه الموظف. وخريطةُ أودو
#      تحمل الخدمةَ والتصنيف، فتُسأل عن الخدمة ثمّ عن تصنيفها (uo(e)).
push @P, [
  q~Wf=e=>Sv9[e]||Ar[uo(e)]~,
  q~Wf=e=>{const f9=typeof window<"u"&&window.Sq9flow;if(f9){const s9=f9.services&&f9.services[e];if(s9&&s9.flow)return s9;const c9=f9.categories&&f9.categories[uo(e)];if(c9&&c9.flow)return c9}return Sv9[e]||Ar[uo(e)]}~,
];

# ── ٢ · جدولُ الطوارئ في الحزمة يُطابق أودو ───────────────────────────
#   ⚠️ هذا هو موضعُ الاختلاف نفسُه: الجدولُ بلا مرحلة hrm في أحدَ عشرَ
#      تصنيفًا. ولو اكتُفي بالرقعة الأولى لبقي الخطأ قائمًا كلَّما تعذّر
#      أودو — ونسخةُ الطوارئ تُستعمل يومَ العطل لا يومَ السلامة.
push @P, [
  q~Ar={leave:{flow:["manager","hr","done"],sla:3},attend:{flow:["manager","hr","done"],sla:3},finance:{flow:["manager","hr","finance","done"],sla:3},custody:{flow:["manager","it","finance","done"],sla:3},transfer:{flow:["manager","hr","done"],sla:3},personal:{flow:["hr","done"],sla:3},letters:{flow:["hr","done"],sla:3},training:{flow:["manager","hr","done"],sla:3},insurance:{flow:["hr","done"],sla:3},complaint:{flow:["hr","done"],sla:3},offboard:{flow:["manager","hr","done"],sla:3},general:{flow:["manager","hr","done"],sla:3}}~,
  q~Ar={leave:{flow:["manager","hr","hrm","done"],sla:3},attend:{flow:["manager","hr","hrm","done"],sla:3},finance:{flow:["manager","hr","hrm","finance","done"],sla:3},custody:{flow:["manager","it","finance","done"],sla:3},transfer:{flow:["manager","hr","hrm","done"],sla:3},personal:{flow:["hr","hrm","done"],sla:3},letters:{flow:["hr","hrm","done"],sla:3},training:{flow:["manager","hr","hrm","done"],sla:3},insurance:{flow:["hr","hrm","done"],sla:3},complaint:{flow:["hr","hrm","done"],sla:3},offboard:{flow:["manager","hr","hrm","done"],sla:3},general:{flow:["manager","hr","hrm","done"],sla:3}}~,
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
