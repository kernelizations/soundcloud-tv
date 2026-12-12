/* Landing page.

   Two jobs: reveal the device frames once the page settles, and scale the
   embedded previews from real device pixels into their frames so the pages
   inside lay out exactly like they do on the TV and the phone. */

(function () {
  "use strict";

  function ready() {
    document.body.classList.add("is-ready");
  }

  if (document.readyState === "complete") {
    window.setTimeout(ready, 80);
  } else {
    window.addEventListener("load", function () {
      window.setTimeout(ready, 80);
    });
  }

  var frames = [];

  function collect() {
    var iframes = document.querySelectorAll(".screen iframe[data-logical]");
    for (var i = 0; i < iframes.length; i += 1) {
      var frame = iframes[i];
      var size = String(frame.getAttribute("data-logical")).split("x");
      frames.push({
        el: frame,
        box: frame.parentNode,
        width: Number(size[0]) || 1280,
        height: Number(size[1]) || 720,
      });
    }
    fit();
  }

  function fit() {
    for (var i = 0; i < frames.length; i += 1) {
      var f = frames[i];
      var scale = f.box.clientWidth / f.width;
      if (!scale) continue;
      f.el.style.width = f.width + "px";
      f.el.style.height = f.height + "px";
      f.el.style.transform = "scale(" + scale + ")";
    }
  }

  var queued = false;
  function schedule() {
    if (queued) return;
    queued = true;
    window.requestAnimationFrame(function () {
      queued = false;
      fit();
    });
  }

  collect();
  window.addEventListener("resize", schedule, true);
  window.addEventListener("load", schedule);

  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(schedule).catch(function () {});
  }

  // Keyboard users get the primary action.
  document.addEventListener("keydown", function (event) {
    if (event.key === "r" && !/input|textarea/i.test(event.target.tagName)) {
      window.location.href = "/remote";
    }
  });
})();
