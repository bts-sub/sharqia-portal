# ---------------------------------------------------------------------------
# patch-readall-contrast.pl — «تعليم الكل مقروء» يُرى في الوضع الفاتح.
#
# الشكوى (تقريرُ الفحص، ٢٦ ديسمبر ٢٠٢٦): «زر «تعليم الكل مقروء» غير مرئي
# في الوضع الفاتح: النص أبيض على خلفية بيضاء، ويظهر فقط في الوضع الداكن.»
#
# والسببُ في الحزمة حرفيًّا: `background:"#ffffff18"` — أبيضُ بشفافيةِ ٩٪ —
# مع `color:"#fff"`. فعلى رأسٍ داكنٍ يُرى، وعلى رأسٍ فاتحٍ أبيضُ على أبيض.
#
# والعلاجُ لا يُثبّت لونًا ثالثًا يخطئ في سمةٍ أخرى: `color:"inherit"`
# يأخذ لونَ الرأس أيًّا كان، و`border:"1px solid currentColor"` يرسم حدًّا
# بلونِ النصِّ نفسِه — فالزرُّ ظاهرٌ في السمتين بلا تخمين.
# ---------------------------------------------------------------------------
use strict;
use warnings;

my $file = shift(@ARGV) || "public/index.html";
open(my $in, "<:raw", $file) or die "تعذّر فتح $file: $!\n";
local $/;
my $src = <$in>;
close($in);

my $from = 'style:{background:"#ffffff18",border:"none",borderRadius:9,'
  . 'padding:"6px 10px",color:"#fff",fontSize:12,fontWeight:700,'
  . 'cursor:"pointer",fontFamily:te},children:"';
my $to = 'style:{background:"#80808033",border:"1px solid currentColor",'
  . 'borderRadius:9,padding:"6px 10px",color:"inherit",fontSize:12,'
  . 'fontWeight:700,cursor:"pointer",fontFamily:te},children:"';

my $count = () = ($src =~ /\Q$from\E/g);
die "مِرساةُ «تعليم الكل مقروء» وُجدت $count مرّة — المنتظَر واحدة.\n"
  unless $count == 1;

$src =~ s/\Q$from\E/$to/;

open(my $out, ">:raw", $file) or die "تعذّر الكتابة في $file: $!\n";
print $out $src;
close($out);
print "رُقّع زرُّ «تعليم الكل مقروء»: يُرى في الوضعين.\n";
