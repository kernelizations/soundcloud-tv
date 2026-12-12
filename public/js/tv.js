/* SoundCloud TV  screen side.

   Deliberately ES5: this runs on a Tizen 2.3 browser from 2015, so no
   arrow functions, no let/const, no fetch, no promises, no template
   literals. Everything is XMLHttpRequest and var.

   The TV never owns state. It executes commands from the server and
   reports what the widget is doing. */

(function () {
  "use strict";

  var ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  var ROOM_RE = /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{4}$/;
  var DEMO = /[?&]demo=1/.test(window.location.search);

  // 44-byte silent WAV, played inside the unlock click to "prime" the media
  // element on engines that only unmute media started during a user gesture.
  var SILENT_WAV =
    "data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=";

  var FALLBACK_POSTER =
    "data:image/svg+xml;charset=utf-8," +
    encodeURIComponent(
      '<svg xmlns="http://www.w3.org/2000/svg" width="340" height="340">' +
        '<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">' +
        '<stop offset="0" stop-color="#5a5a61"/><stop offset="1" stop-color="#17171a"/>' +
        "</linearGradient></defs>" +
        '<rect width="340" height="340" fill="url(#g)"/></svg>'
    );

  var DEMO_TRACKS = [
    { title: "Midnight Drive", artist: "Nova Kite", duration: 228000, art: "art--1" },
    { title: "Neon Tide", artist: "Sable Youth", duration: 196000, art: "art--2" },
    { title: "Velvet Static", artist: "Aurora Lane", duration: 204000, art: "art--4" }
  ];

  function $(id) {
    return document.getElementById(id);
  }

  var el = {
    body: document.body,
    roomChip: $("roomChip"),
    roomCode: $("roomCode"),
    connPill: $("connPill"),
    connText: $("connText"),
    clock: $("clock"),
    art: $("art"),
    artImg: $("artImg"),
    eyebrow: $("npEyebrow"),
    title: $("npTitle"),
    artist: $("npArtist"),
    bar: $("barFill"),
    progress: $("progress"),
    tCur: $("tCur"),
    tDur: $("tDur"),
    playBtn: $("playBtn"),
    vol: $("vol"),
    volValue: $("volValue"),
    muteBtn: $("muteBtn"),
    log: $("log"),
    logBody: $("logBody"),
    logToggle: $("logToggle"),
    unlock: $("unlock"),
    unlockBtn: $("unlockBtn"),
    unlockRoom: $("unlockRoom"),
    unlockUrl: $("unlockUrl"),
    toast: $("toast"),
    player: $("player"),
    aplayer: $("aplayer"),
    host: $("widgetHost")
  };

  var state = {
    demo: DEMO,
    room: "",
    unlocked: false,
    booted: false,
    pending: null,
    track: null,
    playing: false,
    position: 0,
    duration: 0,
    volume: 70,
    muted: false,
    cursor: 0,
    mode: "audio",
    widgetReady: false,
    frameReady: false,
    gotPlay: false,
    pendingPlay: false,
    wantPlay: true,
    nudged: false,
    volQueried: false,
    nativeBroken: false,
    hlsBroken: false,
    hlsActive: false,
    transcoderUrl: "",
    transcoderWarmed: false,
    useAudioEl: false,
    tried: { mse: false, mp3: false, native: false },
    playAt: 0,
    loadedAt: 0,
    demoIndex: 0,
    lastReport: 0,
    volumeTimer: null
  };

  /* --- small helpers ------------------------------------------------------ */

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

  function addLog(message, level) {
    var line = document.createElement("span");
    line.className = "line";

    var time = document.createElement("span");
    time.className = "log__time";
    time.textContent = stamp() + "  ";

    var msg = document.createElement("span");
    if (level) msg.className = level;
    msg.textContent = message;

    line.appendChild(time);
    line.appendChild(msg);
    el.logBody.appendChild(line);
    el.logBody.appendChild(document.createTextNode("\n"));

    while (el.logBody.childNodes.length > 240) {
      el.logBody.removeChild(el.logBody.firstChild);
    }
    el.logBody.scrollTop = el.logBody.scrollHeight;
  }

  function showToast(message) {
    el.toast.textContent = message;
    el.toast.className = "tv-toast is-open";
    window.clearTimeout(showToast.timer);
    showToast.timer = window.setTimeout(function () {
      el.toast.className = "tv-toast";
    }, 2800);
  }

  function randomRoom() {
    var out = "";
    for (var i = 0; i < 4; i += 1) {
      out += ALPHABET.charAt(Math.floor(Math.random() * ALPHABET.length));
    }
    return out;
  }

  function store(key, value) {
    try {
      window.localStorage.setItem(key, value);
    } catch (e) {
      /* private mode, ignore */
    }
  }

  function load(key) {
    try {
      return window.localStorage.getItem(key);
    } catch (e) {
      return null;
    }
  }

  /* --- room --------------------------------------------------------------- */

  function resolveRoom() {
    var match = /[?&]room=([A-Za-z0-9]{4})/.exec(window.location.search);
    var code = match ? match[1].toUpperCase() : "";
    var fromUrl = ROOM_RE.test(code);

    if (!fromUrl) {
      code = load("sctv.room") || "";
      if (!ROOM_RE.test(code)) code = randomRoom();
    }

    store("sctv.room", code);

    if (!fromUrl && !state.demo) {
      try {
        window.history.replaceState(null, "", "?room=" + code);
      } catch (e) {
        /* older webviews can refuse, the code is on screen anyway */
      }
    }
    return code;
  }

  /* --- rendering ---------------------------------------------------------- */

  function paintArt(track) {
    var classes = "art";
    if (track && track.artwork) {
      el.artImg.src = track.artwork;
      el.artImg.style.display = "block";
      el.player.poster = track.artwork;
    } else {
      el.artImg.removeAttribute("src");
      el.artImg.style.display = "none";
      el.player.poster = FALLBACK_POSTER;
      classes += " " + ((track && track.art) || "art--6");
    }
    el.art.className = classes;
  }

  function renderTrack(track) {
    if (!track) {
      el.eyebrow.textContent = "Waiting for your phone";
      el.title.textContent = "Nothing playing";
      el.artist.textContent = "Pick a track from the remote";
      el.tDur.textContent = "0:00";
      paintArt(null);
      return;
    }
    el.eyebrow.textContent = state.playing ? "Now playing" : "Paused";
    el.title.textContent = track.title || "Untitled";
    el.artist.textContent = track.artist || "SoundCloud";
    el.tDur.textContent = fmt(track.duration || 0);
    paintArt(track);
  }

  function renderProgress() {
    var duration = state.track ? state.track.duration || state.duration : 0;
    var ratio = duration ? Math.min(1, state.position / duration) : 0;
    el.bar.style.width = ratio * 100 + "%";
    el.progress.setAttribute("aria-valuenow", String(Math.round(ratio * 100)));
    el.tCur.textContent = fmt(state.position);
  }

  function renderPlayState() {
    if (state.playing) el.body.className = el.body.className.replace(/\s*is-paused/, "");
    else if (el.body.className.indexOf("is-paused") === -1) el.body.className += " is-paused";
    el.playBtn.setAttribute("aria-label", state.playing ? "Pause" : "Play");
  }

  function renderVolume() {
    var shown = state.muted ? 0 : state.volume;
    el.vol.value = String(state.volume);
    el.vol.style.setProperty("--pct", shown + "%");
    el.volValue.textContent = state.muted ? "-" : String(state.volume);
    el.muteBtn.className = state.muted ? "tbtn tbtn--sm is-muted" : "tbtn tbtn--sm";
  }

  function renderClock() {
    var d = new Date();
    el.clock.textContent =
      ("0" + d.getHours()).slice(-2) + ":" + ("0" + d.getMinutes()).slice(-2);
  }

  function renderRoom(code) {
    el.roomCode.textContent = code;
    el.unlockRoom.textContent = code;
    el.unlockUrl.textContent =
      window.location.protocol === "file:" ? "/remote" : window.location.host + "/remote";
  }

  /* --- widget ------------------------------------------------------------- */

  var frame = null;
  var hlsInst = null;

  function widgetUrl(track) {
    return (
      "https://w.soundcloud.com/player/?url=" +
      encodeURIComponent(track.url) +
      "&color=%23000000&auto_play=false&hide_related=true&show_comments=false" +
      "&show_user=true&show_reposts=false&show_teaser=false&visual=false&enable_api=true"
    );
  }

  function widgetCall(method, value) {
    if (!frame || !frame.contentWindow) return;
    var payload = { method: method };
    if (value !== undefined) payload.value = value;
    frame.contentWindow.postMessage(JSON.stringify(payload), "*");
    addLog("postMessage " + method + (value === undefined ? "" : " " + String(value)), "");
  }

  var WIDGET_EVENTS = ["play", "pause", "finish", "playProgress", "error"];

  function subscribe() {
    for (var i = 0; i < WIDGET_EVENTS.length; i += 1) {
      widgetCall("addEventListener", WIDGET_EVENTS[i]);
    }
  }

  function scheduleVolume() {
    var bump = function () {
      if (!state.widgetReady) return;
      widgetCall("setVolume", state.muted ? 0 : state.volume);
    };
    window.setTimeout(bump, 250);
    window.setTimeout(bump, 900);
    window.setTimeout(bump, 2200);
  }

  function destroyFrame() {
    if (frame && frame.parentNode) frame.parentNode.removeChild(frame);
    frame = null;
    state.widgetReady = false;
  }

  function streamSrc(track, format) {
    if (!track || typeof track.id !== "string") return null;
    if (!/^\d+$/.test(track.id)) return null;
    var src = "/api/stream?room=" + state.room + "&id=" + track.id;
    if (format === "hls") src += "&format=hls";
    return src;
  }

  // The transcoded MP3 plays through a real <audio> element; HLS/MSE need
  // the <video> element. activeEl() is whichever one the current load uses.
  function activeEl() {
    return state.useAudioEl ? el.aplayer : el.player;
  }

  function applyAudioVolume() {
    var targets = [el.player, el.aplayer];
    for (var i = 0; i < targets.length; i += 1) {
      try {
        targets[i].muted = false;
        targets[i].volume = state.muted ? 0 : state.volume / 100;
      } catch (e) {
        /* some engines refuse volume before metadata loads */
      }
    }
  }

  function audioPlay(media) {
    var target = media || activeEl();
    try {
      var promise = target.play();
      if (promise && typeof promise.catch === "function") {
        promise.catch(function (err) {
          addLog("media: play() rejected " + (err && err.name ? err.name : ""), "warn");
        });
      }
    } catch (e) {
      addLog("media: play() threw", "warn");
    }
  }

  function stopAudio() {
    var targets = [el.player, el.aplayer];
    for (var i = 0; i < targets.length; i += 1) {
      try {
        targets[i].pause();
        targets[i].removeAttribute("src");
        targets[i].load();
      } catch (e) {
        /* ignore */
      }
    }
  }

  function loadWidget(reason) {
    var track = state.track;
    if (!track || !track.url) return;

    state.mode = "widget";
    state.useAudioEl = false;
    el.player.style.display = "";
    state.volQueried = false;
    destroyHls();
    stopAudio();
    el.host.className = "widget-host is-visible";
    el.host.setAttribute("aria-hidden", "false");

    if (reason) addLog("fallback to visible widget: " + reason, "warn");

    destroyFrame();

    frame = document.createElement("iframe");
    frame.setAttribute("scrolling", "no");
    frame.setAttribute("frameborder", "no");
    frame.setAttribute("allow", "autoplay");
    frame.src = widgetUrl(track);
    el.host.appendChild(frame);

    addLog("widget iframe loaded (visible)", "");
    scheduleVolume();
    showToast("If silent, tap play on the SoundCloud player (bottom-right)");

    var token = state.loadedAt;
    window.setTimeout(function () {
      if (token !== state.loadedAt || state.gotPlay) return;
      if (!state.frameReady) {
        addLog("watchdog: no ready event  forcing subscribe + play", "warn");
        state.frameReady = true;
        subscribe();
        widgetCall("setVolume", state.muted ? 0 : state.volume);
        widgetCall("play");
        state.pendingPlay = false;
      }
      window.setTimeout(function () {
        if (token !== state.loadedAt || state.gotPlay) return;
        addLog("watchdog: playback never started", "warn");
        state.playing = false;
        renderPlayState();
        renderTrack(state.track);
        showToast("Tap the screen once if audio stays silent");
      }, 4000);
    }, 4000);
  }

  function fallbackWidget(reason) {
    if (state.mode === "widget") return;
    loadWidget(reason);
  }

  /* --- MSE / hls.js path ---------------------------------------------------- */

  function mediaSource() {
    return window.MediaSource || window.WebKitMediaSource || null;
  }

  function mseAvailable() {
    var ms = mediaSource();
    if (!ms) return false;
    try {
      if (ms.isTypeSupported) {
        return !!ms.isTypeSupported('audio/mp4; codecs="mp4a.40.2"');
      }
    } catch (e) {
      /* fall through */
    }
    return true;
  }

  function destroyHls() {
    state.hlsActive = false;
    if (hlsInst) {
      try {
        hlsInst.destroy();
      } catch (e) {
        /* ignore */
      }
      hlsInst = null;
    }
  }

  function ensureHlsLib(done) {
    if (typeof Hls !== "undefined") {
      done(true);
      return;
    }
    var called = false;
    function finish(ok) {
      if (called) return;
      called = true;
      done(ok);
    }
    var script = document.createElement("script");
    script.src = "/js/vendor/hls.min.js";
    script.onload = function () {
      finish(typeof Hls !== "undefined");
    };
    script.onerror = function () {
      finish(false);
    };
    document.body.appendChild(script);
    window.setTimeout(function () {
      finish(typeof Hls !== "undefined");
    }, 5000);
  }

  function tryMediaFallback(reason) {
    advancePlayback(reason);
  }

  // Attempt order per load: MSE/hls.js in the visible <video> (the YouTube
  // browser path), then transcoded MP3 through <audio>, then native HLS,
  // then the widget. Each layer marks itself tried so failures advance.
  function advancePlayback(reason) {
    if (state.mode === "widget" || state.demo) return;
    var track = state.track;
    if (!track || !streamSrc(track)) {
      fallbackWidget(reason);
      return;
    }
    if (!state.tried.mse && !state.hlsBroken && mseAvailable()) {
      loadHlsJs(reason);
      return;
    }
    if (!state.tried.mp3 && state.transcoderUrl && !state.nativeBroken) {
      loadAudioEl(reason);
      return;
    }
    if (!state.tried.native && !state.nativeBroken) {
      loadNativeVideo(reason);
      return;
    }
    fallbackWidget(reason);
  }

  function loadHlsJs(reason) {
    var track = state.track;
    var src = streamSrc(track, "hls");
    if (!src || state.mode === "widget") return;

    state.tried.mse = true;
    state.mode = "audio";
    state.useAudioEl = false;
    el.player.style.display = "";
    try { el.aplayer.pause(); } catch (e) { /* ignore */ }
    destroyFrame();
    el.host.className = "widget-host";
    el.host.setAttribute("aria-hidden", "true");
    addLog("media: trying MSE via hls.js" + (reason ? " (" + reason + ")" : ""), "warn");

    ensureHlsLib(function (ok) {
      if (state.mode !== "audio" || !state.track || state.track !== track) return;
      if (!ok || typeof Hls === "undefined" || !Hls.isSupported()) {
        state.hlsBroken = true;
        addLog("media: hls.js unavailable in this browser", "bad");
        advancePlayback("MSE unavailable");
        return;
      }

      destroyHls();
      state.hlsActive = true;
      applyAudioVolume();
      hlsInst = new Hls({ enableWorker: false, autoStartLoad: true });
      hlsInst.on(Hls.Events.MANIFEST_PARSED, function () {
        addLog("media: hls.js manifest parsed", "ok");
        applyAudioVolume();
        audioPlay(el.player);
      });
      hlsInst.on(Hls.Events.ERROR, function (event, data) {
        if (!data || !data.fatal) return;
        addLog(
          "media: hls.js fatal " + (data.type || "?") + "/" + (data.details || "?"),
          "bad"
        );
        state.hlsBroken = true;
        advancePlayback("hls.js fatal error");
      });
      hlsInst.loadSource(src);
      hlsInst.attachMedia(el.player);
      addLog("media: hls.js attached", "");

      var token = state.loadedAt;
      window.setTimeout(function () {
        if (token !== state.loadedAt) return;
        if (state.mode !== "audio" || !state.hlsActive) return;
        if (state.gotPlay) return;
        state.hlsBroken = true;
        advancePlayback("MSE playback never started");
      }, 8000);
    });
  }

  function loadAudioEl(reason) {
    var track = state.track;
    var src = streamSrc(track);
    if (!src || state.mode === "widget") return;

    state.tried.mp3 = true;
    state.mode = "audio";
    state.useAudioEl = true;
    el.player.style.display = "none";
    destroyHls();
    try { el.player.pause(); } catch (e) { /* ignore */ }
    destroyFrame();
    el.host.className = "widget-host";
    el.host.setAttribute("aria-hidden", "true");
    applyAudioVolume();
    el.aplayer.src = src;
    el.aplayer.load();
    addLog("media: stream requested via audio/mp3" + (reason ? " (" + reason + ")" : ""), "");
    audioPlay(el.aplayer);

    var token = state.loadedAt;
    window.setTimeout(function () {
      if (token !== state.loadedAt) return;
      if (state.mode !== "audio") return;
      if (state.gotPlay) return;
      state.nativeBroken = true;
      advancePlayback("mp3 playback never started");
    }, 180000);
  }

  function loadNativeVideo(reason) {
    var track = state.track;
    var src = streamSrc(track, "hls");
    if (!src || state.mode === "widget") return;

    state.tried.native = true;
    state.mode = "audio";
    state.useAudioEl = false;
    el.player.style.display = "";
    destroyHls();
    try { el.aplayer.pause(); } catch (e) { /* ignore */ }
    destroyFrame();
    el.host.className = "widget-host";
    el.host.setAttribute("aria-hidden", "true");
    applyAudioVolume();
    el.player.src = src;
    el.player.load();
    addLog("media: stream requested via video/hls" + (reason ? " (" + reason + ")" : ""), "");
    audioPlay(el.player);

    var token = state.loadedAt;
    window.setTimeout(function () {
      if (token !== state.loadedAt) return;
      if (state.mode !== "audio") return;
      if (state.gotPlay) return;
      state.nativeBroken = true;
      advancePlayback("native playback never started");
    }, 6000);
  }

  function loadTrack(track, volume) {
    if (!track || !track.url) return;

    state.track = track;
    state.position = 0;
    state.duration = track.duration || 0;
    state.loadedAt = Date.now();
    state.widgetReady = false;
    state.frameReady = false;
    state.gotPlay = false;
    state.pendingPlay = true;
    state.wantPlay = true;
    state.nudged = false;
    state.playAt = Date.now();
    state.playing = true;

    if (typeof volume === "number" && volume >= 0 && volume <= 100) {
      state.volume = volume;
      state.muted = volume === 0;
    }

    renderTrack(track);
    renderProgress();
    renderVolume();

    addLog("load  " + track.title, "cmd");

    var src = streamSrc(track);
    if (src && !state.demo && state.room) {
      state.tried = { mse: false, mp3: false, native: false };
      destroyHls();
      stopAudio();
      advancePlayback("");
      return;
    }

    loadWidget("");
  }

  function callPlay() {
    if (!state.track) {
      showToast("Nothing queued yet");
      return;
    }
    state.wantPlay = true;
    state.nudged = false;
    state.playAt = Date.now();
    if (state.mode === "audio") audioPlay();
    else widgetCall("play");
    state.playing = true;
    renderPlayState();
    renderTrack(state.track);
    report(true);
  }

  function callPause() {
    state.wantPlay = false;
    if (state.mode === "audio") {
      try { activeEl().pause(); } catch (e) { /* ignore */ }
    } else {
      widgetCall("pause");
    }
    state.playing = false;
    renderPlayState();
    renderTrack(state.track);
    report(true);
  }

  function setVolume(value, muted) {
    state.volume = Math.max(0, Math.min(100, Number(value) || 0));
    state.muted = typeof muted === "boolean" ? muted : state.volume === 0;
    applyAudioVolume();
    widgetCall("setVolume", state.muted ? 0 : state.volume);
    renderVolume();
    report(true);
  }

  /* --- widget events ------------------------------------------------------ */

  function onMessage(event) {
    // Only messages coming out of our own widget frame are trusted.
    if (!frame || event.source !== frame.contentWindow) return;

    var data = event.data;
    if (typeof data === "string") {
      try {
        data = JSON.parse(data);
      } catch (e) {
        return;
      }
    }
    if (!data || typeof data !== "object") return;

    var method = data.method || data.type;
    var value = data.value;

    if (method === "ready") {
      state.widgetReady = true;
      state.frameReady = true;
      addLog("widget: ready", "ok");
      subscribe();
      widgetCall("setVolume", state.muted ? 0 : state.volume);
      if (state.pendingPlay) {
        state.pendingPlay = false;
        widgetCall("play");
      }
      scheduleVolume();
      return;
    }

    if (method === "play") {
      state.gotPlay = true;
      state.nudged = false;
      state.playing = true;
      renderPlayState();
      renderTrack(state.track);
      addLog("widget: play", "ok");
      // The widget resets its volume when playback starts; re-assert it.
      widgetCall("setVolume", state.muted ? 0 : state.volume);
      if (!state.volQueried) {
        state.volQueried = true;
        widgetCall("getVolume");
      }
      report(true);
      return;
    }

    if (method === "pause") {
      // The widget sometimes drops a spurious pause right after a play request.
      // Nudge it back once instead of reporting a stall.
      if (state.wantPlay && !state.nudged && Date.now() - state.playAt < 3500) {
        state.nudged = true;
        addLog("widget: pause right after play  nudging", "warn");
        state.playAt = Date.now();
        widgetCall("play");
        return;
      }
      state.playing = false;
      renderPlayState();
      renderTrack(state.track);
      addLog("widget: pause", "");
      report(true);
      return;
    }

    if (method === "playProgress") {
      if (value && typeof value.currentPosition === "number") {
        state.position = value.currentPosition;
        // playProgress is the reliable signal that audio is actually going.
        if (!state.gotPlay) {
          state.gotPlay = true;
          state.playing = true;
          renderPlayState();
          renderTrack(state.track);
          if (!state.volQueried) {
            state.volQueried = true;
            widgetCall("getVolume");
          }
        }
        renderProgress();
        report(false);
      }
      return;
    }

    if (method === "getVolume") {
      addLog("widget: getVolume  " + String(value), "warn");
      return;
    }

    if (method === "finish") {
      // Some widget versions fire finish on load; ignore that one.
      if (Date.now() - state.loadedAt < 1500) {
        addLog("widget: finish ignored (just loaded)", "warn");
        return;
      }
      addLog("widget: finish  server advances the queue", "warn");
      state.playing = false;
      state.position = 0;
      renderPlayState();
      renderProgress();
      post("/api/report", { type: "finished" });
      return;
    }

    if (method === "error") {
      addLog("widget: error  track not playable", "bad");
      state.playing = false;
      renderPlayState();
      showToast("Track unavailable on SoundCloud");
      post("/api/report", { type: "error", message: "Track not playable" });
    }
  }

  /* --- network ------------------------------------------------------------ */

  function post(path, payload, done) {
    if (state.demo || !state.room) return;
    payload.room = state.room;

    var xhr = new XMLHttpRequest();
    xhr.open("POST", path, true);
    xhr.setRequestHeader("Content-Type", "application/json");
    xhr.onreadystatechange = function () {
      if (xhr.readyState === 4 && done) done(xhr.status);
    };
    xhr.send(JSON.stringify(payload));
  }

  function report(force) {
    if (state.demo || !state.room) return;
    var now = Date.now();
    if (!force && now - state.lastReport < 950) return;
    state.lastReport = now;
    post("/api/report", {
      type: "state",
      playing: state.playing,
      position: state.position,
      duration: state.duration
    });
  }

  function command(type) {
    if (state.demo) {
      demoCommand(type);
      return;
    }
    if (!state.unlocked) {
      showToast("Tap Start listening first");
      return;
    }
    post("/api/cmd", { type: type });
  }

  function postVolume(value) {
    state.volume = value;
    state.muted = value === 0;
    applyAudioVolume();
    widgetCall("setVolume", value);
    renderVolume();
    post("/api/cmd", { type: "volume", value: value });
  }

  function setOnline(on) {
    el.connText.textContent = on ? "Relay connected" : "Reconnecting";
    el.connPill.className = on ? "pill" : "pill is-bad";
  }

  function warmTranscoder() {
    if (!state.transcoderUrl) return;
    addLog("transcoder: warming render service", "warn");
    try {
      var xhr = new XMLHttpRequest();
      xhr.open("GET", state.transcoderUrl + "/health", true);
      xhr.timeout = 70000;
      xhr.onreadystatechange = function () {
        if (xhr.readyState === 4) {
          addLog("transcoder: health " + xhr.status, xhr.status === 200 ? "ok" : "warn");
        }
      };
      xhr.send();
    } catch (e) {
      /* the stream request itself will wake it; this is just a head start */
    }
  }

  function applySnapshot(snap) {
    if (!snap) return;

    if (typeof snap.transcoderUrl === "string" && snap.transcoderUrl && !state.transcoderWarmed) {
      state.transcoderUrl = snap.transcoderUrl;
      state.transcoderWarmed = true;
      warmTranscoder();
    }

    if (typeof snap.volume === "number") {
      state.volume = snap.volume;
      state.muted = Boolean(snap.muted);
      renderVolume();
    }

    if (snap.track) {
      state.track = snap.track;
      state.duration = snap.track.duration || 0;
      state.position = snap.position || 0;
      state.playing = Boolean(snap.playing);
      renderTrack(state.track);
      renderProgress();
      renderPlayState();
      if (state.unlocked) loadTrack(snap.track, snap.volume);
      else state.pending = snap.track;
    }
  }

  function handlePoll(data) {
    if (!data) return;

    if (data.resync) {
      state.cursor = 0;
      state.booted = false;
      return;
    }

    if (typeof data.cursor === "number" && data.cursor >= state.cursor) {
      state.cursor = data.cursor;
    }

    if (!state.booted) {
      state.booted = true;
      applySnapshot(data.snapshot);
    }

    var commands = data.commands || [];
    for (var i = 0; i < commands.length; i += 1) {
      var cmd = commands[i];
      addLog("cmd " + cmd.type, "cmd");

      if (cmd.type === "load" && cmd.track) {
        if (state.unlocked) {
          loadTrack(cmd.track, cmd.volume);
        } else {
          state.pending = cmd.track;
          state.track = cmd.track;
          renderTrack(cmd.track);
          showToast("Tap Start listening to play");
        }
      } else if (cmd.type === "play") {
        if (state.unlocked) callPlay();
        else {
          state.playing = true;
          renderPlayState();
        }
      } else if (cmd.type === "pause") {
        if (state.unlocked) callPause();
        else {
          state.playing = false;
          renderPlayState();
        }
      } else if (cmd.type === "volume") {
        setVolume(cmd.value, cmd.muted);
      }
    }
  }

  function poll() {
    if (state.demo) return;

    var xhr = new XMLHttpRequest();
    var boot = !state.booted;
    xhr.open(
      "GET",
      "/api/poll?room=" + state.room + "&since=" + state.cursor + (boot ? "&boot=1" : ""),
      true
    );
    xhr.timeout = 26000;

    var done = false;

    xhr.onreadystatechange = function () {
      if (xhr.readyState !== 4 || done) return;
      done = true;

      if (xhr.status === 200) {
        var data = null;
        try {
          data = JSON.parse(xhr.responseText);
        } catch (e) {
          data = null;
        }
        handlePoll(data);
        setOnline(true);
        window.setTimeout(poll, 250);
      } else {
        setOnline(false);
        window.setTimeout(poll, 1500);
      }
    };

    xhr.ontimeout = function () {
      if (done) return;
      done = true;
      setOnline(false);
      window.setTimeout(poll, 1200);
    };

    xhr.onerror = function () {
      if (done) return;
      done = true;
      setOnline(false);
      window.setTimeout(poll, 1500);
    };

    xhr.send();
  }

  /* --- native audio events -------------------------------------------------- */

  function mediaFromEvent(event) {
    return (event && event.target) || activeEl();
  }

  function isPriming(media) {
    var src = (media && media.currentSrc) || "";
    return src.indexOf("data:audio/wav") === 0;
  }

  function onAudioPlaying(event) {
    if (state.mode !== "audio") return;
    var media = mediaFromEvent(event);
    if (media !== activeEl() || isPriming(media)) return;
    var first = !state.gotPlay;
    state.gotPlay = true;
    state.nudged = false;
    state.playing = true;
    applyAudioVolume();
    renderPlayState();
    renderTrack(state.track);
    addLog("media: playing", "ok");
    if (first) {
      addLog(
        "media: element vol=" + media.volume +
          " muted=" + media.muted +
          " ready=" + media.readyState +
          " el=" + (state.useAudioEl ? "audio" : "video") +
          " hls=" + (state.hlsActive ? "yes" : "no"),
        "warn"
      );
    }
    report(true);
  }

  function onAudioPause(event) {
    if (state.mode !== "audio") return;
    var pauseMedia = mediaFromEvent(event);
    if (pauseMedia !== activeEl() || isPriming(pauseMedia)) return;
    if (state.wantPlay && Date.now() - state.playAt < 800) return;
    state.playing = false;
    renderPlayState();
    renderTrack(state.track);
    addLog("media: pause", "");
    report(true);
  }

  function onAudioTime(event) {
    if (state.mode !== "audio") return;
    var media = mediaFromEvent(event);
    if (media !== activeEl() || isPriming(media)) return;
    var current = media.currentTime;
    if (typeof current === "number" && isFinite(current)) {
      state.position = current * 1000;
    }
    var duration = media.duration;
    if (typeof duration === "number" && isFinite(duration) && duration > 0) {
      state.duration = duration * 1000;
    }
    if (!state.gotPlay && state.playing) {
      state.gotPlay = true;
      renderPlayState();
      renderTrack(state.track);
    }
    renderProgress();
    report(false);
  }

  function onAudioEnded(event) {
    if (state.mode !== "audio") return;
    var endedMedia = mediaFromEvent(event);
    if (endedMedia !== activeEl() || isPriming(endedMedia)) return;
    if (!state.track) return;
    if (Date.now() - state.loadedAt < 1500) return;
    addLog("media: ended  server advances the queue", "warn");
    state.playing = false;
    state.position = 0;
    renderPlayState();
    renderProgress();
    post("/api/report", { type: "finished" });
  }

  function onAudioError(event) {
    if (state.mode !== "audio" || state.demo) return;
    var media = mediaFromEvent(event);
    if (media !== activeEl() || isPriming(media)) return;
    if (state.hlsActive) return; // hls.js reports its own fatal errors
    state.nativeBroken = true;
    var mediaError = media.error;
    var code = mediaError ? mediaError.code : "?";
    var names = { 1: "aborted", 2: "network", 3: "decode", 4: "src-not-supported" };
    addLog(
      "media: error " + code + " (" + (names[code] || "?") + ") net=" +
        media.networkState + " ready=" + media.readyState,
      "bad"
    );
    tryMediaFallback("native media error " + code);
  }

  function onAudioCanPlay(event) {
    if (state.mode !== "audio") return;
    var media = mediaFromEvent(event);
    if (media !== activeEl() || isPriming(media)) return;
    if (state.wantPlay && !state.gotPlay) audioPlay(media);
  }

  /* --- demo mode (landing page preview) ----------------------------------- */

  function demoCommand(type) {
    var n = DEMO_TRACKS.length;
    if (type === "next") state.demoIndex = (state.demoIndex + 1) % n;
    else if (type === "prev") state.demoIndex = (state.demoIndex - 1 + n) % n;
    else if (type === "toggle") state.playing = !state.playing;

    if (type !== "toggle") {
      state.track = DEMO_TRACKS[state.demoIndex];
      state.position = 0;
      state.playing = true;
    }
    renderTrack(state.track);
    renderPlayState();
    renderProgress();
  }

  function demoBoot() {
    state.track = DEMO_TRACKS[0];
    state.playing = true;
    state.unlocked = true;
    el.unlock.className = "unlock";
    el.roomChip.style.display = "none";
    el.connText.textContent = "Preview";
    renderTrack(state.track);
    renderPlayState();
    renderProgress();
    renderVolume();
    addLog("preview mode  no relay, no widget", "");
  }

  /* --- gesture-synced playback ---------------------------------------------- */

  // Plays/pauses the media element synchronously inside a real click handler.
  // Engines that only unmute media started during a user gesture (several old
  // WebKit builds do exactly this, while still advancing currentTime muted)
  // need play() to happen in the gesture task, not after a server round-trip.
  function localToggle() {
    if (state.demo || state.mode !== "audio" || !state.track) return;
    var media = activeEl();
    if (state.playing) {
      state.wantPlay = false;
      try { media.pause(); } catch (e) { /* ignore */ }
    } else {
      state.wantPlay = true;
      state.nudged = false;
      state.playAt = Date.now();
      audioPlay(media);
    }
  }

  function primeOne(media) {
    try {
      media.src = SILENT_WAV;
      media.load();
      var promise = media.play();
      if (promise && typeof promise.catch === "function") {
        promise.catch(function () {});
      }
      window.setTimeout(function () {
        if (media === activeEl() && state.track && state.mode === "audio" && state.playing) return;
        try {
          media.pause();
          media.removeAttribute("src");
          media.load();
        } catch (e) { /* ignore */ }
      }, 400);
    } catch (e) {
      /* ignore */
    }
  }

  function primeAudio() {
    primeOne(el.player);
    primeOne(el.aplayer);
    addLog("audio primed inside unlock gesture", "ok");
  }

  /* --- wiring ------------------------------------------------------------- */

  function bind() {
    var medias = [el.player, el.aplayer];
    for (var m = 0; m < medias.length; m += 1) {
      medias[m].addEventListener("playing", onAudioPlaying, false);
      medias[m].addEventListener("pause", onAudioPause, false);
      medias[m].addEventListener("timeupdate", onAudioTime, false);
      medias[m].addEventListener("ended", onAudioEnded, false);
      medias[m].addEventListener("error", onAudioError, false);
      medias[m].addEventListener("canplay", onAudioCanPlay, false);
    }
    el.art.parentNode.addEventListener("click", function () {
      localToggle();
    });

    var cmdButtons = document.querySelectorAll("[data-cmd]");
    for (var i = 0; i < cmdButtons.length; i += 1) {
      (function (btn) {
        btn.addEventListener("click", function () {
          var cmd = btn.getAttribute("data-cmd");
          if (state.demo) {
            demoCommand(cmd === "mute" ? "toggle" : cmd);
            return;
          }
          if (!state.unlocked) {
            showToast("Tap Start listening first");
            return;
          }
          if (cmd === "toggle") {
            // Start/stop locally in this click, then let the server round-trip
            // confirm the same state (the echoed command is idempotent).
            localToggle();
            command(cmd);
          } else if (cmd === "next" || cmd === "prev") command(cmd);
          else if (cmd === "mute") postVolume(state.muted ? state.volume : 0);
        });
      })(cmdButtons[i]);
    }

    el.vol.addEventListener("input", function () {
      var value = Number(el.vol.value);
      state.volume = value;
      state.muted = value === 0;
      el.vol.style.setProperty("--pct", value + "%");
      el.volValue.textContent = value === 0 ? "-" : String(value);
      applyAudioVolume();
      widgetCall("setVolume", value);
      window.clearTimeout(state.volumeTimer);
      state.volumeTimer = window.setTimeout(function () {
        postVolume(value);
      }, 350);
    });

    el.unlockBtn.addEventListener("click", function () {
      state.unlocked = true;
      el.unlock.className = "unlock";
      addLog("audio unlocked by user gesture", "ok");

      if (state.pending) {
        addLog("unlock: gesture-synced load", "ok");
        loadTrack(state.pending, state.volume);
        state.pending = null;
      } else if (state.track && state.track.url) {
        addLog("unlock: gesture-synced load", "ok");
        loadTrack(state.track, state.volume);
      } else {
        primeAudio();
        showToast("Waiting for a track from your phone");
      }
    });

    el.logToggle.addEventListener("click", function () {
      var open = el.log.className.indexOf("is-open") === -1;
      el.log.className = open ? "log is-open" : "log";
      el.logToggle.setAttribute("aria-expanded", open ? "true" : "false");
    });

    $("logClose").addEventListener("click", function () {
      el.log.className = "log";
      el.logToggle.setAttribute("aria-expanded", "false");
    });

    $("testAudio").addEventListener("click", function () {
      addLog("test: re-sending play (" + state.mode + ")", "warn");
      if (state.mode === "audio") audioPlay();
      else widgetCall("play");
    });

    $("resetWidget").addEventListener("click", function () {
      if (!state.track || !state.track.url) return;
      addLog("test: reloading player", "warn");
      loadTrack(state.track, state.volume);
    });

    $("forceMse").addEventListener("click", function () {
      if (!state.track || !state.track.url) return;
      addLog("test: forcing MSE/video", "warn");
      state.hlsBroken = false;
      state.tried.mse = false;
      state.mode = "audio";
      loadHlsJs("manual test");
    });

    $("forceMp3").addEventListener("click", function () {
      if (!state.track || !state.track.url || !state.transcoderUrl) {
        showToast("MP3 path needs the transcoder");
        return;
      }
      addLog("test: forcing MP3/audio", "warn");
      state.nativeBroken = false;
      state.tried.mp3 = false;
      state.mode = "audio";
      loadAudioEl("manual test");
    });

    document.addEventListener("keydown", function (event) {
      var tag = (event.target.tagName || "").toLowerCase();
      if (tag === "input" || tag === "textarea") return;
      var key = event.key;

      if (key === "l" || key === "L") {
        var openLog = el.log.className.indexOf("is-open") === -1;
        el.log.className = openLog ? "log is-open" : "log";
        el.logToggle.setAttribute("aria-expanded", openLog ? "true" : "false");
        return;
      }
      if (!state.unlocked) return;

      if (key === "ArrowRight") {
        event.preventDefault();
        command("next");
      } else if (key === "ArrowLeft") {
        event.preventDefault();
        command("prev");
      } else if (key === " " || key === "Enter") {
        event.preventDefault();
        command("toggle");
      }
    });
  }

  /* --- boot --------------------------------------------------------------- */

  state.room = resolveRoom();
  renderRoom(state.room);
  renderClock();
  renderVolume();
  renderTrack(null);
  renderPlayState();
  bind();

  window.setInterval(renderClock, 15000);

  window.setInterval(function () {
    if (state.demo) {
      if (!state.playing) return;
      var demo = DEMO_TRACKS[state.demoIndex];
      state.position += 500;
      if (state.position >= demo.duration) demoCommand("next");
      else renderProgress();
      return;
    }

    if (!state.playing) return;
    if (state.mode === "audio") {
      var current = activeEl().currentTime;
      if (typeof current === "number" && isFinite(current)) {
        state.position = current * 1000;
      }
    }
    renderProgress();
    report(false);
  }, 500);

  // Heartbeat so the phone can tell the TV is still there, even paused.
  window.setInterval(function () {
    if (state.demo) return;
    report(false);
  }, 4000);

  if (state.demo) {
    demoBoot();
  } else {
    addLog("TV started in room " + state.room, "ok");
    try {
      var probeAudio = document.createElement("audio");
      addLog(
        "audio: mp3=" + (probeAudio.canPlayType("audio/mpeg") || "-") +
          " aac=" + (probeAudio.canPlayType('audio/mp4; codecs="mp4a.40.2"') || "-") +
          " hls=" + (probeAudio.canPlayType("audio/mpegurl") || "-"),
        ""
      );
      addLog(
        "video: hls=" + (el.player.canPlayType("application/x-mpegURL") || "-") +
          " vnd=" + (el.player.canPlayType("application/vnd.apple.mpegurl") || "-") +
          " MSE=" + (mediaSource() ? "yes" : "no") +
          " mse-aac=" + (mseAvailable() ? "yes" : "no"),
        ""
      );
    } catch (e) {
      addLog("capability probes unavailable", "warn");
    }
    window.addEventListener("message", onMessage, false);
    poll();
    try {
      el.unlockBtn.focus();
    } catch (e) {
      /* ignore */
    }
  }
})();
