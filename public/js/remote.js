/* Phone remote.

   Mirrors the server, never the TV: search, playlists, profile import and
   history all go through our API, playback commands are validated server
   side, playback state comes back from the TV's own reports. */

(function () {
  "use strict";

  const ROOM_RE = /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{4}$/;
  const DEMO = /[?&]demo=1/.test(location.search);

  const DEMO_TRACKS = [
    { title: "Midnight Drive", artist: "Nova Kite", duration: 228000, art: "art--1" },
    { title: "Neon Tide", artist: "Sable Youth", duration: 196000, art: "art--2" },
    { title: "Paper Planes (Reprise)", artist: "Ivo Marchetti", duration: 263000, art: "art--3" },
    { title: "Velvet Static", artist: "Aurora Lane", duration: 204000, art: "art--4" },
    { title: "Golden Hour", artist: "The Quiet Hours", duration: 241000, art: "art--5" },
  ];

  const DEMO_PLAYLISTS = [
    { id: "p1", title: "Late Night Drive", artist: "Nova Kite", trackCount: 12, art: "art--2" },
    { id: "p2", title: "Slow Mornings", artist: "Aurora Lane", trackCount: 8, art: "art--5" },
  ];

  const EMPTY = {
    search:
      "<strong>Search SoundCloud</strong>Type a song or artist, or paste a track link from the SoundCloud app." +
      "<br /><br />Try “lofi”, “synthwave”, “jazz”.",
    playlists:
      "<strong>Search playlists</strong>Type a playlist name or artist. Opening one replaces the queue with its tracks.",
    account:
      "<strong>Import a profile</strong>Type a SoundCloud username or profile link to pull in its public likes and playlists. No login needed.",
    recent:
      "<strong>Nothing played yet</strong>Tracks show up here the moment the TV loads them.",
  };

  const PLACEHOLDER = {
    search: "Search or paste a link…",
    playlists: "Search playlists…",
    account: "soundcloud.com/username",
  };

  const $ = (id) => document.getElementById(id);

  const el = {
    body: document.body,
    roomChip: $("roomChip"),
    roomCode: $("roomCode"),
    status: $("tvStatus"),
    statusText: $("statusText"),
    art: $("phArt"),
    artImg: $("phArtImg"),
    eyebrow: $("phEyebrow"),
    title: $("phTitle"),
    artist: $("phArtist"),
    barWrap: $("phBarWrap"),
    bar: $("phBar"),
    cur: $("phCur"),
    dur: $("phDur"),
    mini: $("miniFill"),
    playBtn: $("playBtn"),
    form: $("searchForm"),
    q: $("q"),
    tabs: Array.prototype.slice.call(document.querySelectorAll(".tab")),
    back: $("backBtn"),
    results: $("results"),
    count: $("count"),
    listLabel: $("listLabel"),
    vol: $("vol"),
    toast: $("toast"),
    join: $("join"),
    joinForm: $("joinForm"),
    joinHint: $("joinHint"),
    codeInputs: Array.prototype.slice.call($("codeInputs").querySelectorAll("input")),
  };

  const state = {
    room: "",
    online: false,
    track: null,
    paused: true,
    volume: 70,
    muted: false,
    position: 0,
    duration: 0,
    queue: [],
    view: "search",
    openList: null,
    lastList: null,
    lastLabel: "Results",
    lastQuery: "",
    anchorAt: 0,
    anchorPos: 0,
    dragging: false,
    busy: false,
    seq: 0,
    optimisticUntil: 0,
  };

  /* --- helpers ------------------------------------------------------------ */

  function fmt(ms) {
    const total = Math.max(0, Math.round(ms / 1000));
    const s = total % 60;
    const m = Math.floor(total / 60);
    return m + ":" + (s < 10 ? "0" : "") + s;
  }

  function hashArt(id) {
    let n = 0;
    const text = String(id || "");
    for (let i = 0; i < text.length; i += 1) n = (n + text.charCodeAt(i)) % 6;
    return "art--" + (n + 1);
  }

  function isPlaylist(item) {
    return Boolean(item) && typeof item.trackCount === "number";
  }

  let toastTimer = null;
  function toast(message) {
    el.toast.textContent = message;
    el.toast.classList.add("is-open");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.toast.classList.remove("is-open"), 2800);
  }

  function setArt(box, img, track) {
    if (track && track.artwork) {
      img.src = track.artwork;
      img.style.display = "block";
      box.className = "art";
    } else {
      img.removeAttribute("src");
      img.style.display = "none";
      box.className = "art " + ((track && track.art) || hashArt(track && track.id));
    }
  }

  function skeletons(n) {
    el.results.textContent = "";
    for (let i = 0; i < n; i += 1) {
      const row = document.createElement("div");
      row.className = "skeleton";
      el.results.appendChild(row);
    }
  }

  function scrollTop() {
    const body = document.querySelector(".ph-body");
    if (body) body.scrollTop = 0;
  }

  /* --- pair --------------------------------------------------------------- */

  function storedRoom() {
    try {
      return localStorage.getItem("sctv:room") || "";
    } catch (e) {
      return "";
    }
  }

  function saveRoom(room) {
    try {
      localStorage.setItem("sctv:room", room);
    } catch (e) {
      /* ignore */
    }
  }

  function readCode() {
    return el.codeInputs.map((i) => i.value).join("").toUpperCase();
  }

  function openJoin(prefill) {
    const code = prefill || "";
    el.codeInputs.forEach((input, i) => {
      input.value = code.charAt(i) || "";
    });
    el.joinHint.innerHTML = 'Nothing on the TV yet? <a href="/tv">Open the TV screen</a>';
    el.join.classList.add("is-open");
    el.codeInputs[0].focus();
  }

  function closeJoin() {
    el.join.classList.remove("is-open");
  }

  function bindCodeInputs() {
    el.codeInputs.forEach((input, index) => {
      input.addEventListener("input", () => {
        const clean = input.value.toUpperCase().replace(/[^A-Z0-9]/g, "");
        input.value = clean.slice(0, 1);
        if (input.value && index < el.codeInputs.length - 1) {
          el.codeInputs[index + 1].focus();
        }
        if (readCode().length === 4) el.joinForm.requestSubmit();
      });

      input.addEventListener("keydown", (event) => {
        if (event.key === "Backspace" && !input.value && index > 0) {
          el.codeInputs[index - 1].focus();
        }
      });

      input.addEventListener("paste", (event) => {
        const text = (event.clipboardData || window.clipboardData).getData("text");
        if (!text) return;
        event.preventDefault();
        const clean = text.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 4);
        el.codeInputs.forEach((field, i) => {
          field.value = clean.charAt(i) || "";
        });
        if (clean.length === 4) el.joinForm.requestSubmit();
        else el.codeInputs[Math.min(clean.length, 3)].focus();
      });
    });

    el.joinForm.addEventListener("submit", (event) => {
      event.preventDefault();
      const code = readCode();
      if (!ROOM_RE.test(code)) {
        el.joinHint.textContent = "That code will not work — I, O, 0 and 1 are never used.";
        return;
      }
      connect(code);
    });
  }

  function connect(room) {
    state.room = room;
    saveRoom(room);
    el.roomCode.textContent = room;
    document.title = "SoundCloud TV — " + room;
    closeJoin();
    try {
      history.replaceState(null, "", "?room=" + room);
    } catch (e) {
      /* ignore */
    }
    setView("search", { quiet: true });
    poll();
  }

  /* --- server ------------------------------------------------------------- */

  async function api(path, options) {
    const res = await fetch(path, Object.assign({ cache: "no-store" }, options));
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "Request failed");
    return data;
  }

  function post(path, payload) {
    return api(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(Object.assign({ room: state.room }, payload)),
    });
  }

  function applyState(snap) {
    if (!snap) return;

    const wasOnline = state.online;
    state.online = Boolean(snap.tvOnline);
    const commanded = Boolean(snap.paused);
    // Trust the TV once it has reported, but give a fresh command a few seconds
    // to land so the phone doesn't flash "Paused" mid-transition.
    state.paused =
      Date.now() < state.optimisticUntil
        ? commanded
        : state.online && typeof snap.tvPlaying === "boolean"
          ? !snap.tvPlaying
          : commanded;
    state.track = snap.track;

    if (typeof snap.volume === "number" && !state.dragging) {
      state.volume = snap.volume;
      state.muted = Boolean(snap.muted);
      renderVolume();
    }

    state.position = snap.position || 0;
    state.duration = snap.duration || (snap.track ? snap.track.duration : 0) || 0;
    // Re-anchor on every snapshot: the TV's report is the truth, and between
    // polls we interpolate forward from here.
    state.anchorAt = Date.now();
    state.anchorPos = state.position;

    renderNow();
    renderStatus();

    if (wasOnline !== state.online && state.online) toast("TV connected");
    if (wasOnline && !state.online) toast("TV went offline");
  }

  async function poll() {
    if (DEMO || !state.room) return;
    try {
      applyState(await api("/api/state?room=" + state.room));
    } catch (err) {
      state.online = false;
      renderStatus();
    }
    setTimeout(poll, 2000);
  }

  /* --- rendering ---------------------------------------------------------- */

  function renderStatus() {
    if (DEMO) {
      el.statusText.textContent = "Preview";
      return;
    }
    el.body.classList.toggle("is-offline", !state.online);
    el.statusText.textContent = state.online ? "TV online" : "TV offline";
    el.status.classList.toggle("is-bad", !state.online);
  }

  function renderNow() {
    const track = state.track;

    if (!track) {
      el.eyebrow.textContent = "Nothing playing";
      el.title.textContent = "Pick a track";
      el.artist.textContent = "Search below to start";
      el.dur.textContent = "0:00";
      setArt(el.art, el.artImg, null);
      renderProgress(0, 0);
    } else {
      el.eyebrow.textContent = state.paused ? "Paused" : "Now playing";
      el.title.textContent = track.title;
      el.artist.textContent = track.artist;
      el.dur.textContent = fmt(state.duration || track.duration);
      setArt(el.art, el.artImg, track);
      renderProgress(currentPosition(), state.duration || track.duration);
    }

    el.body.classList.toggle("is-paused", state.paused && Boolean(track));
    el.playBtn.setAttribute("aria-label", state.paused ? "Play" : "Pause");
    highlight();
  }

  function currentPosition() {
    if (state.paused) return state.position;
    return state.position + (Date.now() - state.anchorAt);
  }

  function renderProgress(position, duration) {
    const ratio = duration ? Math.min(1, position / duration) : 0;
    const pct = ratio * 100;
    el.bar.style.width = pct.toFixed(2) + "%";
    el.mini.style.width = pct.toFixed(2) + "%";
    el.barWrap.setAttribute("aria-valuenow", String(Math.round(pct)));
    el.cur.textContent = fmt(position);
  }

  function renderVolume() {
    const shown = state.muted ? 0 : state.volume;
    el.vol.value = String(state.volume);
    el.vol.style.setProperty("--pct", shown + "%");
  }

  function trackRow(track, queue, index) {
    const row = document.createElement("button");
    row.type = "button";
    row.className = "row" + (track.playable === false ? " is-blocked" : "");
    row.dataset.id = String(track.id || track.url || index);

    const art = document.createElement("span");
    art.className = "art " + hashArt(track.id || track.url);
    if (track.artwork) {
      const img = document.createElement("img");
      img.src = track.artwork;
      img.alt = "";
      img.loading = "lazy";
      art.appendChild(img);
    }

    const meta = document.createElement("span");
    meta.className = "row__meta";
    const title = document.createElement("span");
    title.className = "row__title";
    title.textContent = track.title;
    const sub = document.createElement("span");
    sub.className = "row__sub";
    sub.textContent = track.playable === false ? "Not streamable" : track.artist;
    meta.appendChild(title);
    meta.appendChild(sub);

    const dur = document.createElement("span");
    dur.className = "row__dur";
    dur.textContent = track.playable === false ? "—" : fmt(track.duration);

    row.appendChild(art);
    row.appendChild(meta);
    row.appendChild(dur);
    row.addEventListener("click", () => play(track, queue));

    return row;
  }

  function playlistRow(list) {
    const row = document.createElement("button");
    row.type = "button";
    row.className = "row row--playlist";
    row.dataset.url = list.url;

    const art = document.createElement("span");
    art.className = "art " + hashArt(list.id);
    if (list.artwork) {
      const img = document.createElement("img");
      img.src = list.artwork;
      img.alt = "";
      img.loading = "lazy";
      art.appendChild(img);
    }

    const meta = document.createElement("span");
    meta.className = "row__meta";
    const title = document.createElement("span");
    title.className = "row__title";
    title.textContent = list.title;
    const sub = document.createElement("span");
    sub.className = "row__sub";
    sub.textContent = list.artist;
    meta.appendChild(title);
    meta.appendChild(sub);

    const badge = document.createElement("span");
    badge.className = "row__badge";
    badge.textContent = list.trackCount ? list.trackCount + " tracks" : "set";

    row.appendChild(art);
    row.appendChild(meta);
    row.appendChild(badge);
    row.addEventListener("click", () => openPlaylist(list));

    return row;
  }

  function group(label) {
    const node = document.createElement("div");
    node.className = "group";
    node.textContent = label;
    return node;
  }

  function playAll(playlist, tracks) {
    const row = document.createElement("button");
    row.type = "button";
    row.className = "playall";

    const icon = document.createElement("span");
    icon.className = "playall__icon";
    icon.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 4.8v14.4L20.2 12z"/></svg>';

    const meta = document.createElement("span");
    meta.className = "playall__meta";
    const title = document.createElement("span");
    title.className = "playall__title";
    title.textContent = "Play playlist";
    const sub = document.createElement("span");
    sub.className = "playall__sub";
    sub.textContent = tracks.length + " tracks · " + (playlist.artist || "SoundCloud");
    meta.appendChild(title);
    meta.appendChild(sub);

    row.appendChild(icon);
    row.appendChild(meta);
    row.addEventListener("click", () => {
      if (!tracks.length) return toast("Playlist is empty");
      play(tracks[0], tracks);
    });

    return row;
  }

  function renderList(list, label, options) {
    const opts = options || {};
    const queue = opts.queue || list;
    state.queue = queue;
    state.lastList = list;
    state.lastLabel = label;
    state.seq += 1;

    el.results.textContent = "";
    if (label) el.listLabel.textContent = label;
    el.count.textContent = list.length
      ? list.length + (list.length === 1 ? " item" : " items")
      : "";

    if (!list.length) {
      const empty = document.createElement("div");
      empty.className = "empty";
      empty.innerHTML = opts.empty || EMPTY[state.view] || EMPTY.search;
      el.results.appendChild(empty);
      return;
    }

    list.forEach((item, i) => {
      el.results.appendChild(
        isPlaylist(item) ? playlistRow(item) : trackRow(item, queue, i)
      );
    });
    highlight();
  }

  function highlight() {
    if (!state.track) return;
    const rows = el.results.querySelectorAll(".row[data-id]");
    rows.forEach((row) => {
      const on = row.dataset.id === String(state.track.id || state.track.url);
      row.classList.toggle("is-active", on);
      row.setAttribute("aria-current", on ? "true" : "false");
    });
  }

  /* --- views -------------------------------------------------------------- */

  function setView(view, options) {
    const opts = options || {};
    state.view = view;
    state.openList = null;
    el.back.hidden = true;

    el.tabs.forEach((tab) => {
      tab.setAttribute("aria-selected", tab.dataset.view === view ? "true" : "false");
    });

    const recent = view === "recent";
    el.form.hidden = recent;
    if (!recent) {
      el.q.placeholder = PLACEHOLDER[view] || PLACEHOLDER.search;
      if (!opts.quiet) el.q.value = "";
    }

    if (view === "recent") {
      loadHistory();
      return;
    }

    el.listLabel.textContent =
      view === "playlists" ? "Playlists" : view === "account" ? "Account" : "Results";
    el.count.textContent = "";
    renderList([], el.listLabel.textContent);
    if (!opts.quiet) el.q.focus();
  }

  function restoreList() {
    const list = state.lastList || [];
    el.back.hidden = true;
    state.openList = null;
    renderList(list, state.lastLabel, { kind: state.view });
  }

  /* --- actions ------------------------------------------------------------ */

  async function play(track, queue) {
    if (DEMO) {
      state.track = track;
      state.paused = false;
      state.duration = track.duration;
      state.position = 0;
      state.anchorAt = Date.now();
      state.anchorPos = 0;
      renderNow();
      return;
    }

    if (track.playable === false) {
      toast("That track is not streamable");
      return;
    }
    if (!state.online) {
      toast("TV is offline");
      return;
    }
    if (state.busy) return;

    const list = (queue || [track]).filter((t) => t.playable !== false);
    const at = list.findIndex(
      (t) => (t.id && track.id && t.id === track.id) || t.url === track.url
    );

    state.busy = true;
    state.optimisticUntil = Date.now() + 5000;
    try {
      applyState(await post("/api/cmd", { type: "play", queue: list, index: at < 0 ? 0 : at }));
      toast("Sent to TV — " + track.title);
    } catch (err) {
      toast(err.message);
    } finally {
      state.busy = false;
    }
  }

  async function command(type) {
    if (DEMO) {
      if (type === "toggle") state.paused = !state.paused;
      if (type === "next" || type === "prev") {
        state.position = 0;
        state.anchorAt = Date.now();
      }
      renderNow();
      return;
    }

    if (!state.online) {
      toast("TV is offline");
      return;
    }

    // Optimistic: the next poll corrects us.
    if (type === "toggle") {      state.paused = !state.paused;
      state.position = currentPosition();
      state.anchorAt = Date.now();
      state.anchorPos = state.position;
      renderNow();
    }

    state.optimisticUntil = Date.now() + 5000;

    try {
      applyState(await post("/api/cmd", { type: type }));
    } catch (err) {
      toast(err.message);
      poll();
    }
  }

  let volumeTimer = null;
  function sendVolume(value) {
    if (DEMO) return;
    clearTimeout(volumeTimer);
    volumeTimer = setTimeout(async () => {
      try {
        applyState(await post("/api/cmd", { type: "volume", value: value }));
      } catch (err) {
        toast(err.message);
      }
    }, 260);
  }

  /* --- search ------------------------------------------------------------- */

  let searchTimer = null;

  function demoSearch(query) {
    const needle = query.toLowerCase();
    const hits = DEMO_TRACKS.filter(
      (t) => t.title.toLowerCase().includes(needle) || t.artist.toLowerCase().includes(needle)
    );
    renderList(hits, "Results");
  }

  async function searchTracks(query) {
    if (DEMO) return demoSearch(query);
    if (state.lastQuery === "tracks:" + query) return;
    state.lastQuery = "tracks:" + query;

    el.listLabel.textContent = "Searching…";
    el.count.textContent = "";
    skeletons(5);

    const mine = ++state.seq;
    try {
      const data = await api("/api/search?q=" + encodeURIComponent(query));
      if (mine !== state.seq) return;
      renderList(data.items || [], "Results");
    } catch (err) {
      if (mine !== state.seq) return;
      renderList([], "Results", {
        empty: "<strong>Search unavailable</strong>" + err.message,
      });
    }
  }

  async function searchPlaylists(query) {
    if (DEMO) {
      const needle = query.toLowerCase();
      return renderList(
        DEMO_PLAYLISTS.filter((p) => p.title.toLowerCase().includes(needle)),
        "Playlists",
        { empty: EMPTY.playlists }
      );
    }
    if (state.lastQuery === "sets:" + query) return;
    state.lastQuery = "sets:" + query;

    el.listLabel.textContent = "Searching…";
    el.count.textContent = "";
    skeletons(4);

    const mine = ++state.seq;
    try {
      const data = await api("/api/search?kind=playlists&q=" + encodeURIComponent(query));
      if (mine !== state.seq) return;
      renderList(data.items || [], "Playlists", { empty: EMPTY.playlists });
    } catch (err) {
      if (mine !== state.seq) return;
      renderList([], "Playlists", {
        empty: "<strong>Search unavailable</strong>" + err.message,
      });
    }
  }

  async function importAccount(query) {
    if (DEMO) {
      renderList(DEMO_TRACKS.slice(0, 3), "Likes", { queue: DEMO_TRACKS });
      return;
    }
    state.lastQuery = "";

    el.listLabel.textContent = "Importing…";
    el.count.textContent = "";
    skeletons(5);

    const mine = ++state.seq;
    try {
      const data = await api("/api/account?q=" + encodeURIComponent(query));
      if (mine !== state.seq) return;

      const user = data.user;
      const likes = data.likes || [];
      const playlists = data.playlists || [];

      state.queue = likes;
      state.lastList = likes.concat(playlists);
      state.lastLabel = user.username;

      el.results.textContent = "";
      el.listLabel.textContent = "Account";
      el.count.textContent = likes.length + " likes · " + playlists.length + " sets";

      const card = document.createElement("div");
      card.className = "profile";
      const avatar = document.createElement("div");
      avatar.className = "profile__avatar";
      if (user.avatar) {
        const img = document.createElement("img");
        img.src = user.avatar;
        img.alt = "";
        avatar.appendChild(img);
      }
      const meta = document.createElement("div");
      meta.className = "profile__meta";
      const name = document.createElement("div");
      name.className = "profile__name";
      name.textContent = user.name || user.username;
      const sub = document.createElement("div");
      sub.className = "profile__sub";
      sub.textContent =
        "@" + user.username + " · " + user.followers.toLocaleString() + " followers";
      meta.appendChild(name);
      meta.appendChild(sub);
      card.appendChild(avatar);
      card.appendChild(meta);
      el.results.appendChild(card);

      if (likes.length) {
        el.results.appendChild(group("Likes"));
        likes.forEach((track, i) => el.results.appendChild(trackRow(track, likes, i)));
      }

      if (playlists.length) {
        el.results.appendChild(group("Playlists"));
        playlists.forEach((list) => el.results.appendChild(playlistRow(list)));
      }

      if (!likes.length && !playlists.length) {
        const empty = document.createElement("div");
        empty.className = "empty";
        empty.innerHTML =
          "<strong>Nothing public to import</strong>This profile has no public likes or playlists.";
        el.results.appendChild(empty);
      }

      highlight();
    } catch (err) {
      if (mine !== state.seq) return;
      renderList([], "Account", {
        empty: "<strong>Could not import</strong>" + err.message,
      });
    }
  }

  async function openPlaylist(list) {
    const previous = { list: state.lastList, label: state.lastLabel };

    if (DEMO) {
      renderList(DEMO_TRACKS.slice(0, 4), list.title, { queue: DEMO_TRACKS.slice(0, 4) });
      state.lastList = previous.list;
      state.lastLabel = previous.label;
      el.back.hidden = false;
      return;
    }

    el.listLabel.textContent = "Opening…";
    el.count.textContent = "";
    skeletons(5);

    const mine = ++state.seq;
    try {
      const query = /^\d+$/.test(String(list.id))
        ? "id=" + list.id
        : "url=" + encodeURIComponent(list.url);
      const data = await api("/api/playlist?" + query);
      if (mine !== state.seq) return;

      const tracks = (data.tracks || []).filter((t) => t.playable !== false);
      state.openList = data.playlist;
      state.lastList = previous.list;
      state.lastLabel = previous.label;

      el.results.textContent = "";
      el.listLabel.textContent = data.playlist.title;
      el.count.textContent = tracks.length + (tracks.length === 1 ? " track" : " tracks");
      el.back.hidden = false;

      el.results.appendChild(playAll(data.playlist, tracks));
      tracks.forEach((track, i) => el.results.appendChild(trackRow(track, tracks, i)));

      if (!tracks.length) {
        const empty = document.createElement("div");
        empty.className = "empty";
        empty.innerHTML = "<strong>No playable tracks</strong>This set is empty or region locked.";
        el.results.appendChild(empty);
      }

      highlight();
      scrollTop();
    } catch (err) {
      if (mine !== state.seq) return;
      renderList([], state.lastLabel, {
        empty: "<strong>Could not open that playlist</strong>" + err.message,
      });
    }
  }

  async function loadHistory() {
    if (DEMO) {
      return renderList(DEMO_TRACKS.slice(0, 4), "Recently played", {
        queue: DEMO_TRACKS,
        empty: EMPTY.recent,
      });
    }

    el.listLabel.textContent = "Recently played";
    el.count.textContent = "";
    skeletons(4);

    const mine = ++state.seq;
    try {
      const data = await api("/api/history?room=" + state.room);
      if (mine !== state.seq) return;
      renderList(data.history || [], "Recently played", { empty: EMPTY.recent });
    } catch (err) {
      if (mine !== state.seq) return;
      renderList([], "Recently played", {
        empty: "<strong>History unavailable</strong>" + err.message,
      });
    }
  }

  async function openLink(url) {
    if (DEMO) {
      toast("Link playback needs the live TV");
      return;
    }
    if (!state.online) {
      toast("TV is offline");
      return;
    }

    el.listLabel.textContent = "Resolving link…";
    el.count.textContent = "";
    skeletons(2);

    const mine = ++state.seq;
    try {
      const data = await api("/api/resolve?url=" + encodeURIComponent(url));
      if (mine !== state.seq) return;
      const track = data.track;
      renderList([track], "From that link", { queue: [track] });
      await play(track, [track]);
      el.q.value = "";
    } catch (err) {
      if (mine !== state.seq) return;
      toast(err.message);
      renderList([], "Results");
    }
  }

  /* --- wiring ------------------------------------------------------------- */

  function submit() {
    const value = el.q.value.trim();
    if (!value) {
      el.q.focus();
      return;
    }

    if (state.view === "account") return importAccount(value);
    if (state.view === "playlists") return searchPlaylists(value);
    if (/^https?:\/\//i.test(value)) return openLink(value);
    searchTracks(value);
  }

  function bind() {
    document.querySelectorAll("[data-cmd]").forEach((btn) => {
      btn.addEventListener("click", () => command(btn.dataset.cmd));
    });

    el.tabs.forEach((tab) => {
      tab.addEventListener("click", () => setView(tab.dataset.view));
    });

    el.back.addEventListener("click", restoreList);

    el.form.addEventListener("submit", (event) => {
      event.preventDefault();
      state.lastQuery = "";
      submit();
    });

    el.q.addEventListener("input", () => {
      const value = el.q.value.trim();
      if (state.view === "account" || /^https?:\/\//i.test(value)) return;
      clearTimeout(searchTimer);
      if (value.length < 2) return;
      state.lastQuery = "";
      searchTimer = setTimeout(submit, 380);
    });

    el.vol.addEventListener("input", () => {
      state.dragging = true;
      const value = Number(el.vol.value);
      state.volume = value;
      state.muted = value === 0;
      el.vol.style.setProperty("--pct", value + "%");
      sendVolume(value);
    });

    el.vol.addEventListener("change", () => {
      state.dragging = false;
    });

    el.status.addEventListener("click", async () => {
      if (DEMO || !state.room) return;
      try {
        applyState(await api("/api/state?room=" + state.room));
      } catch (err) {
        toast("Cannot reach the relay");
      }
    });

    el.roomChip.addEventListener("click", () => openJoin(state.room));

    bindCodeInputs();

    setInterval(() => {
      if (!state.track) return;
      renderProgress(currentPosition(), state.duration || state.track.duration);
    }, 500);
  }

  /* --- demo mode ---------------------------------------------------------- */

  function demoBoot() {
    el.join.classList.remove("is-open");
    el.roomChip.style.display = "none";
    state.online = true;
    state.track = DEMO_TRACKS[1];
    state.paused = false;
    state.volume = 64;
    state.duration = DEMO_TRACKS[1].duration;
    state.position = 61000;
    state.anchorAt = Date.now();
    state.anchorPos = 61000;
    state.queue = DEMO_TRACKS;
    renderVolume();
    renderNow();
    renderStatus();
    renderList(DEMO_TRACKS, "Results");
  }

  /* --- boot --------------------------------------------------------------- */

  bind();

  if (DEMO) {
    demoBoot();
    return;
  }

  const params = new URLSearchParams(location.search);
  const fromUrl = (params.get("room") || "").toUpperCase();
  const room = ROOM_RE.test(fromUrl) ? fromUrl : storedRoom();

  if (ROOM_RE.test(room)) {
    connect(room);
  } else {
    el.roomCode.textContent = "····";
    renderStatus();
    setView("search", { quiet: true });
    openJoin("");
  }
})();
