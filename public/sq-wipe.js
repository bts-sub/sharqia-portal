// ===========================================================================
// sq-wipe.js — مسحُ ما يخصُّ حسابًا آخرَ من هذا الجهاز
//
// ⚠️ لماذا هنا لا في الحزمة: الحزمةُ مبنيّةٌ بلا مصدر، وما يُكتب فيها يضيع
//    يومَ تُعاد بناؤها. فالمنطقُ كلُّه هنا، والحزمةُ تناديه نداءً واحدًا.
//
// ⚠️ وما الذي يُمسَح ولماذا: مخزونُ الإقلاع `sq.boot.<login>` فيه الموظفُ
//    وطلباتُه وإشعاراتُه ورصيدُه — وفيه تاريخُ الميلاد والجوّالُ والبريدُ
//    وآخرُ أربعةِ أرقامٍ من الهوية. وبقاؤه بعد الخروج يعني أنّ من يفتح
//    التطبيقَ بعد صاحبه يقرأ بياناته. ومسوّداتُ النماذج `sq-draft-<خدمة>`
//    فيها ما كتبه الموظفُ ولم يُرسله — وهي في sessionStorage فتبقى في
//    اللسان نفسِه بعد تبديل الحساب بلا إغلاق.
// ===========================================================================
(function () {
  "use strict";

  var BOOT = "sq.boot.";          // مخزونُ الإقلاع — localStorage
  var DRAFT = "sq-draft-";        // مسوّدةُ نموذجٍ — sessionStorage
  var NAV = "sq_nav";             // آخرُ شاشةٍ — sessionStorage

  function wipeFrom(store, pred) {
    // ⚠️ تُجمع المفاتيحُ أوّلًا ثمّ تُحذف: الحذفُ أثناء المرور يُزحزح
    //    الفهرسَ فيُفلت مفتاحٌ من كلِّ اثنين.
    try {
      var keys = [];
      for (var i = 0; i < store.length; i++) {
        var k = store.key(i);
        if (k && pred(k)) keys.push(k);
      }
      for (var j = 0; j < keys.length; j++) store.removeItem(keys[j]);
      return keys.length;
    } catch (e) { return 0; }     // وضعُ التصفّح الخاصّ يرمي عند أوّل لمسة
  }

  /**
   * @param {string} [keep] تسجيلُ الدخول الذي يبقى مخزونُه. بلا وسيطٍ
   *                        يُمسَح كلُّ شيء (وهذا هو الخروج).
   */
  window.Sq9wipe = function (keep) {
    var keepKey = keep ? BOOT + keep : null;
    var n = 0;
    try {
      n += wipeFrom(window.localStorage, function (k) {
        return k.indexOf(BOOT) === 0 && k !== keepKey;
      });
    } catch (e) { /* لا مخزنَ محلّيّ — لا شيء يُمسَح */ }
    try {
      // المسوّداتُ تُمسَح دائمًا: مسوّدةُ من سبقني ليست مسوّدتي، ولو كان
      // الدخولُ لنفس الحساب فالنموذجُ يُفتح من جديدٍ على أيّ حال.
      n += wipeFrom(window.sessionStorage, function (k) {
        return k.indexOf(DRAFT) === 0 || k === NAV;
      });
    } catch (e) { /* كذلك */ }
    return n;
  };
})();
