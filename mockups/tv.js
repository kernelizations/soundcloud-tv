/* TV mockup behaviour.
   Stand-in for the real socket layer: every action writes a widget-style log
   line, so the mockup doubles as a demo of the Phase 1 gate states. */

(function () {
  "use strict";

  var TRACKS = [
    { title: "Midnight Drive", artist: "Nova Kite", ms: 228000, art: "art--1" },
    { title: "Neon Tide", artist: "Sable Youth", ms: 196000, art: "art--2" },
    { title: "Velvet Static", artist: "Aurora Lane", ms: 204000, art: "art--4" }
  ];

  var index = 0;
  var playing = false;
  var position = 0;
  var volume = 70;
  var muted = false;
  var unlocked = false;

  var body = document.body;
  var art = document.getElementById("art");
  var npTitle = document.getElementById("npTitle");
  var npArtist = document.getElementById("npArtist");
  var barFill = document.getElementById("barFill");
  var progress = document.getElementById("progress");
  var tCur = document.getElementById("tCur");
  var tDur = document.getElementById("tDur");
  var playBtn = document.getElementById("playBtn");
  var vol = document.getElementById("vol");
  var volValue = document.getElementById("volValue");
  var muteBtn = document.getElementById("muteBtn");
  var log = document.getElementById("log");
  var logBody = document.getElementById("logBody");
  var logToggle = document.getElementById("logToggle");
  var unlock = document.getElementById("unlock");
  var unlockLog = document.getElementById("unlockLog");
  var toast = document.getElementById("toast");
  var clock = document.getElementById("clock");
  var connPill = document.getElementById("connPill");
  var connText = document.getElementById("connText");

  function fmt(ms) {
    var total = Math.max(0, Math.round(ms / 1000));
    var s = total % 60;
    var m = Math.floor(total / 60);
    return m + ":" + (s < 10 ? "0" : "") + s;
  }

  function stamp() {
    var d = new Date();
    return (
      ("0" + d.getHours()).slice(-2) +
      ":" +
      ("0" + d.getMinutes()).slice(-2) +
      ":" +
      ("0" + d.getSeconds()).slice(-2)
    );
  }

  function addLog(text, level) {
    var line = document.createElement("span");
    line.className = "line";
    var time = document.createElement("span");
    time.style.color = "#4c5666";
    time.textContent = stamp() + "  ";
    var msg = document.createElement("span");
    if (level) msg.className = level;
    msg.textContent = text;
    line.appendChild(time);
    line.appendChild(msg);
    logBody.appendChild(line);
    logBody.appendChild(document.createTextNode("\n"));
    while (logBody.childNodes.length > 240) logBody.removeChild(logBody.firstChild);
    logBody.scrollTop = logBody.scrollHeight;
  }

  function track() {
    return TRACKS[index % TRACKS.length];
  }

  function renderTrack() {
    var t = track();
    art.className = "art " + t.art;
    npTitle.textContent = t.title;
    npArtist.textContent = t.artist;
    tDur.textContent = fmt(t.ms);
    position = 0;
    renderProgress();
  }

  function renderProgress() {
    var t = track();
    var ratio = t.ms ? position / t.ms : 0;
    barFill.style.width = Math.min(100, ratio * 100) + "%";
    progress.setAttribute("aria-valuenow", String(Math.round(ratio * 100)));
    tCur.textContent = fmt(position);
  }

  function renderPlayState() {
    body.classList.toggle("is-paused", !playing);
    playBtn.setAttribute("aria-label", playing ? "Pause" : "Play");
  }

  function renderVolume() {
    var shown = muted ? 0 : volume;
    vol.value = String(volume);
    vol.style.setProperty("--pct", shown + "%");
    volValue.textContent = muted ? "—" : String(volume);
    vol.style.opacity = muted ? "0.45" : "1";
    muteBtn.classList.toggle("is-muted", muted);
  }

  function play() {
    playing = true;
    renderPlayState();
  }

  function pause() {
    playing = false;
    renderPlayState();
    addLog("widget: pause", "");
  }

  function toggle() {
    if (!unlocked) return;
    if (playing) {
      pause();
    } else {
      play();
      addLog("widget: play", "ok");
    }
  }

  function load(i, reason) {
    index = i % TRACKS.length;
    position = 0;
    renderTrack();
    addLog("cmd load " + track().title + (reason ? " — " + reason : ""), "cmd");
    play();
  }

  function next() {
    load(index + 1, "next");
  }

  function prev() {
    load((index - 1 + TRACKS.length) % TRACKS.length, "prev");
  }

  function showToast(message) {
    toast.textContent = message;
    toast.classList.add("is-open");
    window.clearTimeout(showToast.timer);
    showToast.timer = window.setTimeout(function () {
      toast.classList.remove("is-open");
    }, 2600);
  }

  /* --- wiring ------------------------------------------------------------ */

  var actions = {
    prev: prev,
    next: next,
    toggle: toggle,
    mute: function () {
      muted = !muted;
      renderVolume();
      addLog("cmd volume " + (muted ? 0 : volume), "cmd");
    }
  };

  document.querySelectorAll("[data-cmd]").forEach(function (btn) {
    btn.addEventListener("click", function () {
      if (!unlocked && btn.getAttribute("data-cmd") !== "mute") return;
      actions[btn.getAttribute("data-cmd")]();
    });
  });

  var unlockBtn = document.getElementById("unlockBtn");
  unlockBtn.addEventListener("click", function () {
    unlocked = true;
    unlock.classList.remove("is-open");
    addLog("widget: ready", "ok");
    addLog("widget: addEventListener play, pause, finish, playProgress, error", "");
    addLog("postMessage setVolume " + volume, "");
    play();
    addLog("widget: play", "ok");
    showToast("Audio unlocked — control it from your phone");
  });

  vol.addEventListener("input", function () {
    volume = Number(vol.value);
    muted = false;
    renderVolume();
    addLog("cmd volume " + volume, "cmd");
  });

  document.getElementById("logToggle").addEventListener("click", function () {
    var open = log.classList.toggle("is-open");
    logToggle.setAttribute("aria-expanded", open ? "true" : "false");
  });

  document.getElementById("logClose").addEventListener("click", function () {
    log.classList.remove("is-open");
    logToggle.setAttribute("aria-expanded", "false");
  });

  document.getElementById("demoLoad").addEventListener("click", function () {
    unlocked = true;
    unlock.classList.remove("is-open");
    addLog("test: programmatic load, no user gesture", "warn");
    load(index + 1, "auto_play:true");
  });

  document.getElementById("demoError").addEventListener("click", function () {
    playing = false;
    renderPlayState();
    addLog("widget: error — track not playable", "bad");
    showToast("Track unavailable on SoundCloud");
  });

  document.addEventListener("keydown", function (event) {
    var tag = (event.target.tagName || "").toLowerCase();
    if (tag === "input" || tag === "textarea") return;

    if (event.key === "l" || event.key === "L") {
      log.classList.toggle("is-open");
      logToggle.setAttribute("aria-expanded", log.classList.contains("is-open") ? "true" : "false");
      return;
    }
    if (event.key === "ArrowRight") {
      event.preventDefault();
      next();
    } else if (event.key === "ArrowLeft") {
      event.preventDefault();
      prev();
    } else if (event.key === " ") {
      event.preventDefault();
      toggle();
    }
  });

  /* --- clock + tick ------------------------------------------------------ */

  function renderClock() {
    var d = new Date();
    clock.textContent = ("0" + d.getHours()).slice(-2) + ":" + ("0" + d.getMinutes()).slice(-2);
  }

  window.setInterval(function () {
    if (!playing) return;
    position += 500;
    if (position >= track().ms) {
      position = 0;
      addLog("widget: finish → relay advances queue", "warn");
      index = (index + 1) % TRACKS.length;
      renderTrack();
      addLog("cmd load " + track().title, "cmd");
    }
    renderProgress();
  }, 500);

  window.setInterval(renderClock, 15000);

  /* --- boot -------------------------------------------------------------- */

  renderTrack();
  renderPlayState();
  renderVolume();
  renderClock();
  addLog("TV page loaded — no socket in this mockup", "");
  addLog("widget iframe initialised (visual=false)", "");

  /* Hub embeds the screen already unlocked so the UI, not the gate, is the
     first thing you see. Standalone keeps the gate. */
  if (/[?&]unlocked\b/.test(window.location.search)) {
    unlocked = true;
    unlock.classList.remove("is-open");
    play();
    addLog("audio unlocked (demo query)", "ok");
  } else if (window.self === window.top) {
    unlockBtn.focus();
  }
})();
