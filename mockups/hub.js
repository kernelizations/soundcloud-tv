/* Hub: reveal the devices once the iframes have painted, plus two
   keyboard shortcuts so the mockups can be opened standalone quickly. */

(function () {
  "use strict";

  function reveal() {
    document.body.classList.add("is-ready");
  }

  if (document.readyState === "complete") {
    reveal();
  } else {
    window.addEventListener("load", reveal, { once: true });
    // Frames may be cached; don't wait on a slow font request forever.
    window.setTimeout(reveal, 1200);
  }

  document.addEventListener("keydown", function (event) {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    var tag = (event.target.tagName || "").toLowerCase();
    if (tag === "input" || tag === "textarea") return;

    if (event.key === "1") window.open("tv.html", "_blank", "noopener");
    if (event.key === "2") window.open("phone.html", "_blank", "noopener");
  });
})();
