/* Phone mockup behaviour: search, queue, transport, TV-online states.
   All state is local — the real build gets it from the relay broadcast. */

(function () {
  "use strict";

  var CATALOG = [
    { id: "t1", title: "Midnight Drive", artist: "Nova Kite", ms: 228000, art: "art--1" },
    { id: "t2", title: "Neon Tide", artist: "Sable Youth", ms: 196000, art: "art--2" },
    { id: "t3", title: "Paper Planes (Reprise)", artist: "Ivo Marchetti", ms: 263000, art: "art--3" },
    { id: "t4", title: "Velvet Static", artist: "Aurora Lane", ms: 204000, art: "art--4" },
    { id: "t5", title: "Golden Hour", artist: "The Quiet Hours", ms: 241000, art: "art--5" },
    { id: "x1", title: "Unknown Upload", artist: "Unavailable on SoundCloud", ms: 0, art: "art--6", blocked: true }
  ];

  var state = {
    playing: true,
    position: 0,
    volume: 70,
    offline: false,
    queue: CATALOG.filter(function (t) { return !t.blocked; }),
    index: 0
  };

  var body = document.body;
  var phArt = document.getElementById("phArt");
  var phTitle = document.getElementById("phTitle");
  var phArtist = document.getElementById("phArtist");
  var phBar = document.getElementById("phBar");
  var phCur = document.getElementById("phCur");
  var phDur = document.getElementById("phDur");
  var miniFill = document.getElementById("miniFill");
  var playBtn = document.getElementById("playBtn");
  var results = document.getElementById("results");
  var count = document.getElementById("count");
  var listLabel = document.getElementById("listLabel");
  var form = document.getElementById("searchForm");
  var q = document.getElementById("q");
  var vol = document.getElementById("vol");
  var status = document.getElementById("tvStatus");
  var statusText = document.getElementById("statusText");
  var toast = document.getElementById("toast");

  function fmt(ms) {
    var total = Math.max(0, Math.round(ms / 1000));
    var m = Math.floor(total / 60);
    var s = total % 60;
    return m + ":" + (s < 10 ? "0" : "") + s;
  }

  function current() {
    return state.queue[state.index] || null;
  }

  function showToast(message) {
    toast.textContent = message;
    toast.classList.add("is-open");
    window.clearTimeout(showToast.timer);
    showToast.timer = window.setTimeout(function () {
      toast.classList.remove("is-open");
    }, 2800);
  }

  function renderNow() {
    var t = current();
    if (!t) return;
    phArt.className = "art " + t.art;
    phTitle.textContent = t.title;
    phArtist.textContent = t.artist;
    phDur.textContent = fmt(t.ms);
    phBar.parentNode.setAttribute(
      "aria-valuenow",
      String(t.ms ? Math.round((state.position / t.ms) * 100) : 0)
    );
    renderProgress();
    playBtn.setAttribute("aria-label", state.playing ? "Pause" : "Play");
    body.classList.toggle("is-paused", !state.playing);
    highlight();
  }

  function renderProgress() {
    var t = current();
    var ratio = t && t.ms ? Math.min(1, state.position / t.ms) : 0;
    var pct = (ratio * 100).toFixed(2) + "%";
    phBar.style.width = pct;
    miniFill.style.width = pct;
    phCur.textContent = fmt(state.position);
  }

  function setVolume(v) {
    state.volume = v;
    vol.value = String(v);
    vol.style.setProperty("--pct", v + "%");
  }

  /* --- results ----------------------------------------------------------- */

  function trackRow(t) {
    var row = document.createElement("button");
    row.type = "button";
    row.className = "row" + (t.blocked ? " is-blocked" : "");
    row.setAttribute("data-id", t.id);

    var art = document.createElement("span");
    art.className = "art " + t.art;
    art.setAttribute("aria-hidden", "true");

    var meta = document.createElement("span");
    meta.className = "row__meta";

    var title = document.createElement("span");
    title.className = "row__title";
    title.textContent = t.title;

    var sub = document.createElement("span");
    sub.className = "row__sub";
    sub.textContent = t.artist;

    meta.appendChild(title);
    meta.appendChild(sub);

    var dur = document.createElement("span");
    dur.className = "row__dur";
    dur.textContent = t.blocked ? "—" : fmt(t.ms);

    row.appendChild(art);
    row.appendChild(meta);
    row.appendChild(dur);

    row.addEventListener("click", function () {
      playTrack(t);
    });

    return row;
  }

  function renderResults(list, label) {
    results.textContent = "";
    listLabel.textContent = label || "Results";
    count.textContent = list.length
      ? list.length + (list.length === 1 ? " track" : " tracks")
      : "no matches";

    if (!list.length) {
      var empty = document.createElement("div");
      empty.className = "empty";
      empty.innerHTML =
        "<strong>Nothing found</strong>Try a different search, or paste a full soundcloud.com link.";
      results.appendChild(empty);
      return;
    }

    list.forEach(function (t) {
      results.appendChild(trackRow(t));
    });

    highlight();
  }

  function highlight() {
    var t = current();
    var rows = results.querySelectorAll(".row");
    for (var i = 0; i < rows.length; i++) {
      var on = t && rows[i].getAttribute("data-id") === t.id;
      rows[i].classList.toggle("is-active", !!on);
      rows[i].setAttribute("aria-current", on ? "true" : "false");
    }
  }

  /* --- playback ---------------------------------------------------------- */

  function playTrack(t) {
    if (state.offline) {
      showToast("TV is offline — nothing to play");
      return;
    }
    if (t.blocked) {
      showToast("Track unavailable on SoundCloud");
      return;
    }

    var queue = state.queue.filter(function (item) { return !item.blocked; });
    var at = -1;
    for (var i = 0; i < queue.length; i++) if (queue[i].id === t.id) at = i;

    if (at === -1) {
      queue.push(t);
      at = queue.length - 1;
    }

    state.queue = queue;
    state.index = at;
    state.position = 0;
    state.playing = true;
    renderNow();
    showToast("Sent to TV — " + t.title);
  }

  function step(delta) {
    if (state.offline) return;
    var n = state.queue.length;
    if (!n) return;
    state.index = (state.index + delta + n) % n;
    state.position = 0;
    state.playing = true;
    renderNow();
  }

  function toggle() {
    if (state.offline || !current()) return;
    state.playing = !state.playing;
    renderNow();
  }

  function resolveLink(url) {
    var clean = url.replace(/[?#].*$/, "").replace(/\/+$/, "");
    var slug = clean.split("/").pop() || "Pasted track";
    slug = decodeURIComponent(slug).replace(/[-_]+/g, " ").trim();
    slug = slug.replace(/\b\w/g, function (c) { return c.toUpperCase(); }).slice(0, 60);

    return {
      id: "link-" + Date.now(),
      title: slug || "Pasted track",
      artist: "From a SoundCloud link",
      ms: 214000,
      art: "art--3"
    };
  }

  /* --- wiring ------------------------------------------------------------ */

  document.querySelectorAll("[data-cmd]").forEach(function (btn) {
    btn.addEventListener("click", function () {
      var cmd = btn.getAttribute("data-cmd");
      if (cmd === "toggle") toggle();
      else if (cmd === "next") step(1);
      else if (cmd === "prev") step(-1);
    });
  });

  form.addEventListener("submit", function (event) {
    event.preventDefault();
    var value = q.value.trim();

    if (!value) {
      state.queue = CATALOG.filter(function (t) { return !t.blocked; });
      state.index = 0;
      state.position = 0;
      renderResults(CATALOG, "Results");
      showToast("Showing what is popular right now");
      return;
    }

    if (/^https?:\/\//i.test(value)) {
      var linked = resolveLink(value);
      playTrack(linked);
      renderResults([linked].concat(CATALOG.slice(0, 2)), "Link");
      q.value = "";
      return;
    }

    var needle = value.toLowerCase();
    var hits = CATALOG.filter(function (t) {
      return t.title.toLowerCase().indexOf(needle) > -1 ||
        t.artist.toLowerCase().indexOf(needle) > -1;
    });

    renderResults(hits, "Results");
    if (hits.length === 1 && !hits[0].blocked) playTrack(hits[0]);
  });

  vol.addEventListener("input", function () {
    setVolume(Number(vol.value));
  });

  status.addEventListener("click", function () {
    state.offline = !state.offline;
    body.classList.toggle("is-offline", state.offline);
    statusText.textContent = state.offline ? "TV offline" : "TV online";
    if (state.offline) {
      state.playing = false;
      renderNow();
      showToast("TV went offline — controls disabled");
    } else {
      showToast("TV reconnected");
    }
  });

  /* --- tick -------------------------------------------------------------- */

  window.setInterval(function () {
    if (!state.playing || state.offline) return;
    var t = current();
    if (!t) return;
    state.position += 500;
    if (state.position >= t.ms) {
      state.position = 0;
      state.index = (state.index + 1) % state.queue.length;
      renderNow();
      return;
    }
    renderProgress();
  }, 500);

  /* --- boot -------------------------------------------------------------- */

  setVolume(state.volume);
  renderNow();
  renderResults(CATALOG, "Results");
})();
