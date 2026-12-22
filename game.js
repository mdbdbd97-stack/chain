const QUESTIONS_URL = "./data/questions.json";
const HINT_DURATION_MS = 40000;
const ANSWER_DURATION_MS = 10000;
const HINT_POINTS = [50, 30, 15];
const PRESENCE_TTL_MS = 45000;
const ROOM_CLEANUP_DELAY_MS = 6000;

const FIREBASE_DB_URL = "https://botq-1e13f-default-rtdb.asia-southeast1.firebasedatabase.app";

const clientId = (() => {
  let id = localStorage.getItem("chain_player_id_v1");
  if (!id) { id = "p_" + (crypto.randomUUID ? crypto.randomUUID().replace(/-/g, "") : Math.random().toString(36).slice(2) + Date.now().toString(36)); localStorage.setItem("chain_player_id_v1", id); }
  return id;
})();
const PLAYER_PROFILE_KEY = "chain_player_profile_v1";
const SPARK_REWARD_PER_AD = 25;
const EXTRA_HINT_COST = 50;
let roomEntryMode = "join";
let playerProfile = { name: "", sparks: 0, points: 0 };

const ROOM_SYNC = {
  channel: null,
  heartbeatTimer: null,
  pollTimer: null,
  cleanupTimer: null,
  lastRemoteTs: 0,

  startPolling(roomCode, onRoomUpdate) {
    this.stopPolling();
    if (!FIREBASE_DB_URL) return;
    const url = `${FIREBASE_DB_URL}/rooms/${encodeURIComponent(roomCode)}.json`;

    let pulling = false;
    const pull = async () => {
      if (pulling) return;
      pulling = true;
      try {
        const res = await fetch(url, { cache: "no-store" });
        if (!res.ok) {
          if (el("inviteStatusText")) el("inviteStatusText").textContent = `خطأ Firebase: ${res.status}`;
          return;
        }
        const text = await res.text();
        if (!text || text === "null") return;
        const data = JSON.parse(text);
        if (data && typeof data === "object") onRoomUpdate(data);
      } catch (_) {
        if (el("inviteStatusText")) el("inviteStatusText").textContent = "تعذر قراءة بيانات الغرفة";
      } finally {
        pulling = false;
      }
    };

    pull();
    this.pollTimer = setInterval(pull, 1000);
  },

  stopPolling() {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  },

  connect(roomCode, onRoomUpdate) {
    this.disconnect();
    if (FIREBASE_DB_URL) {
      this.startPolling(roomCode, onRoomUpdate);
    } else {
      this.channel = new BroadcastChannel(`bot_challenge_${roomCode}`);
      this.channel.onmessage = (e) => {
        if (e.data?.type === "ROOM_UPDATE" && e.data.room) onRoomUpdate(e.data.room);
      };
    }
  },

  async joinSeat(roomCode, seat, name, isHostInit) {
    const now = Date.now();
    const seatData = { clientId, name, joinedAt: now, lastSeen: now };

    if (FIREBASE_DB_URL) {
      const safeRoom = encodeURIComponent(roomCode);
      if (isHostInit) {
        await fetch(`${FIREBASE_DB_URL}/rooms/${safeRoom}.json`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            roomCode,
            hostId: clientId,
            status: "waiting",
            roundSeq: 0,
            updatedAt: now,
            members: {
              [seat]: seatData
            }
          })
        }).catch(() => {});
      } else {
        await fetch(`${FIREBASE_DB_URL}/rooms/${safeRoom}/members/${seat}.json`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(seatData)
        }).catch(() => {
          if (el("inviteStatusText")) el("inviteStatusText").textContent = "فشل تسجيل المقعد";
        });
      }
    }

    const pushHeartbeat = async () => {
      const ts = Date.now();
      if (FIREBASE_DB_URL) {
        const safeRoom = encodeURIComponent(roomCode);
        await fetch(`${FIREBASE_DB_URL}/rooms/${safeRoom}/members/${seat}/lastSeen.json`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(ts)
        }).catch(() => {});
      } else if (this.channel) {
        this.channel.postMessage({ type: "HEARTBEAT", seat, seatData: { ...seatData, lastSeen: ts } });
      }
    };

    clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = setInterval(pushHeartbeat, 5000);
    if (this.channel) {
      this.channel.postMessage({ type: "JOIN", seat, seatData });
    }
  },

  async fetchLatestRoom(roomCode) {
    if (!FIREBASE_DB_URL) return null;
    try {
      const res = await fetch(`${FIREBASE_DB_URL}/rooms/${encodeURIComponent(roomCode)}.json`, { cache: "no-store" });
      if (!res.ok) return null;
      const text = await res.text();
      if (!text || text === "null") return null;
      return JSON.parse(text);
    } catch (_) {
      return null;
    }
  },

  async sendPatch(roomCode, patchObj) {
    const payload = { ...patchObj, updatedAt: Date.now() };
    this.lastRemoteTs = payload.updatedAt;

    if (FIREBASE_DB_URL) {
      const safeRoom = encodeURIComponent(roomCode);
      await fetch(`${FIREBASE_DB_URL}/rooms/${safeRoom}.json`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      }).catch(() => {});
    } else if (this.channel) {
      this.channel.postMessage({ type: "ROOM_UPDATE", room: payload });
    }
  },

  async leaveSeat(roomCode, seat) {
    clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = null;
    if (FIREBASE_DB_URL && roomCode && seat) {
      const safeRoom = encodeURIComponent(roomCode);
      await fetch(`${FIREBASE_DB_URL}/rooms/${safeRoom}/members/${seat}.json`, {
        method: "DELETE"
      }).catch(() => {});
    }
  },

  async deleteRoom(roomCode) {
    clearTimeout(this.cleanupTimer);
    this.cleanupTimer = null;
    if (!FIREBASE_DB_URL || !roomCode) return;
    await fetch(`${FIREBASE_DB_URL}/rooms/${encodeURIComponent(roomCode)}.json`, {
      method: "DELETE"
    }).catch(() => {});
  },

  scheduleRoomCleanup(roomCode, delayMs = ROOM_CLEANUP_DELAY_MS) {
    clearTimeout(this.cleanupTimer);
    this.cleanupTimer = setTimeout(() => {
      this.deleteRoom(roomCode);
    }, delayMs);
  },

  disconnect() {
    clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = null;
    clearTimeout(this.cleanupTimer);
    this.cleanupTimer = null;
    this.stopPolling();
    if (this.channel) { this.channel.close(); this.channel = null; }
  }
};

async function showRewardedAd() {
  const admob = window.Capacitor?.Plugins?.AdMob;
  const adId = window.CHAIN_REWARDED_AD_UNIT_ID || "";
  if (!admob || !adId || adId.includes("XXXX")) {
    const status = el("adHomeStatus");
    if (status) status.textContent = "الإعلانات غير مهيأة بعد. يلزم إضافة معرّف AdMob الحقيقي وبناء التطبيق؛ لن نمنح نقاطاً وهمية.";
    return false;
  }
  try {
    await admob.prepareRewardVideoAd({ adId });
    const result = await admob.showRewardVideoAd();
    return Boolean(result?.type === "rewarded" || result?.reward || result?.isRewarded);
  } catch (error) {
    const status = el("adHomeStatus");
    if (status) status.textContent = "تعذر عرض الإعلان حالياً. حاول لاحقاً.";
    return false;
  }
}

function loadPlayerProfile() {
  try {
    const saved = JSON.parse(localStorage.getItem(PLAYER_PROFILE_KEY) || "{}");
    playerProfile = { name: String(saved.name || "").slice(0, 16), sparks: Math.max(0, Number(saved.sparks) || 0), points: Math.max(0, Number(saved.points) || 0), registered: Boolean(saved.registered) };
  } catch (_) { playerProfile = { name: "", sparks: 0, points: 0 }; }
  if (el("playerNameInput")) el("playerNameInput").value = playerProfile.name;
  updateWalletUI();
}
function savePlayerProfile() {
  playerProfile.name = String(playerProfile.name || "").trim().slice(0, 16);
  playerProfile.sparks = Math.max(0, Math.floor(Number(playerProfile.sparks) || 0));
  try { localStorage.setItem(PLAYER_PROFILE_KEY, JSON.stringify(playerProfile)); } catch (_) {}
  updateWalletUI();
}
function updateWalletUI() {
  if (el("sparkBalance")) el("sparkBalance").textContent = String(playerProfile.sparks || 0);
  if (el("careerPoints")) el("careerPoints").textContent = String(playerProfile.points || 0);
}
let wordBank = [];
let soundEnabled = true;
let audioCtx = null;

function initAudio() {
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!audioCtx && AC) audioCtx = new AC();
  if (audioCtx?.state === "suspended") audioCtx.resume();
}

function playTone(freq, type, dur, delay = 0, gainVal = 0.14) {
  if (!soundEnabled || !audioCtx) return;
  const osc = audioCtx.createOscillator();
  const gain = audioCtx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, audioCtx.currentTime + delay);
  gain.gain.setValueAtTime(gainVal, audioCtx.currentTime + delay);
  gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + delay + dur);
  osc.connect(gain); gain.connect(audioCtx.destination);
  osc.start(audioCtx.currentTime + delay);
  osc.stop(audioCtx.currentTime + delay + dur);
}

const sfx = {
  buzzer: () => { initAudio(); playTone(520, "triangle", 0.12, 0, 0.2); playTone(740, "triangle", 0.18, 0.06, 0.2); },
  tick: () => { initAudio(); playTone(1000, "square", 0.05, 0, 0.05); },
  hint: () => { initAudio(); playTone(440, "sine", 0.12, 0, 0.09); },
  correct: () => { initAudio(); playTone(523.25, "triangle", 0.15, 0, 0.2); playTone(659.25, "triangle", 0.15, 0.11, 0.2); playTone(783.99, "triangle", 0.28, 0.22, 0.22); },
  wrong: () => { initAudio(); playTone(240, "sawtooth", 0.18, 0, 0.14); playTone(185, "sawtooth", 0.28, 0.14, 0.14); },
  win: () => { initAudio(); [523.25, 659.25, 783.99, 1046.5].forEach((n, i) => playTone(n, "triangle", 0.25, i * 0.12, 0.22)); }
};

function normalizeArabic(text) {
  if (!text) return "";
  return text.trim()
    .replace(/[\u064B-\u065F\u0670\u0640]/g, "")
    .replace(/[أإآ]/g, "ا").replace(/ة/g, "ه").replace(/ى/g, "ي")
    .replace(/ؤ/g, "و").replace(/ئ/g, "ي")
    .replace(/[^\u0621-\u064A0-9a-zA-Z\s]/g, "").replace(/\s+/g, " ")
    .split(" ").map(w => (w.length > 3 && w.startsWith("ال") ? w.slice(2) : w)).join(" ").trim();
}

function isCorrectGuess(input, item) {
  const guess = normalizeArabic(input);
  if (guess.length < 2) return false;
  return [item.word, ...(item.aliases || [])].map(normalizeArabic).includes(guess);
}

const state = {
  roomCode: "TEAM77",
  mySeat: "teamA",
  isHost: false,
  roomStatus: "lobby",
  p1Name: "اللاعب الأول",
  p2Name: "اللاعب الثاني",
  p1Score: 0,
  p2Score: 0,
  totalRounds: 5,
  currentRound: 0,
  roundSeq: 0,
  wordQueue: [],
  selectedCategory: "مختلط",
  currentWordObj: null,
  revealedHints: 0,
  extraHintUsed: false,
  hintTimeLeft: HINT_DURATION_MS,
  hintInterval: null,
  answerTimeLeft: ANSWER_DURATION_MS,
  answerInterval: null,
  activePlayer: null,
  lockedPlayers: { 1: false, 2: false },
  roundActive: false,
  roundEnded: false,
  roundMessage: "",
  roundWinner: null,
  matchFinished: false,
  matchId: "",
  nextRoundTimeout: null,
  lastRenderedHints: 0
};

const el = (id) => document.getElementById(id);
const showScreen = (s) => {
  ["startScreen", "waitingScreen", "gameScreen", "resultScreen"].forEach(id => {
    if (el(id)) el(id).classList.add("hidden-screen");
  });
  if (el(s)) el(s).classList.remove("hidden-screen");
  if (s === "startScreen") loadLeaderboard();
};

function clearTimers() {
  clearInterval(state.hintInterval); state.hintInterval = null;
  clearInterval(state.answerInterval); state.answerInterval = null;
  clearTimeout(state.nextRoundTimeout); state.nextRoundTimeout = null;
}

function shuffleArray(arr) {
  const c = [...arr];
  for (let i = c.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [c[i], c[j]] = [c[j], c[i]];
  }
  return c;
}

function applyInviteFromUrl() {
  const params = new URLSearchParams(window.location.search);
  const invitedRoom = (params.get("room") || "").trim().toUpperCase();
  if (invitedRoom && el("roomCodeInput")) {
    el("roomCodeInput").value = invitedRoom.slice(0, 12);
    el("lobbyError").textContent = `تم تعبئة رمز الغرفة ${invitedRoom} من الرابط — اضغط دخول الغرفة.`;
  }
}

function getInviteLink(roomCode) {
  const url = new URL(window.location.href);
  url.searchParams.set("room", roomCode);
  return url.toString();
}

async function loadBank() {
  const res = await fetch(QUESTIONS_URL, { cache: "no-store" });
  if (!res.ok) throw new Error("تعذر تحميل ملف data/questions.json");
  const data = await res.json();
  wordBank = Array.isArray(data) ? data : (data.words || []);
  // أسئلة إضافية: سطر لكل سؤال في data/extra.txt
  const extra = await fetch("./data/extra.txt", { cache: "no-store" });
  if (extra.ok) {
    const have = new Set(wordBank.map(w => normalizeArabic(w.word)));
    for (const line of (await extra.text()).split(/\r?\n/)) {
      const [word, category, aliases, ...hints] = line.split("|").map(p => p.trim());
      if (!word || word.startsWith("#") || hints.filter(Boolean).length < 3 || have.has(normalizeArabic(word))) continue;
      have.add(normalizeArabic(word));
      wordBank.push({ word, category, aliases: aliases.split(/[،,]/).map(s => s.trim()).filter(Boolean), hints: hints.slice(0, 3) });
    }
  }
  const cats = [...new Set(wordBank.map(w => w.category).filter(Boolean))];
  const sel = el("categorySelect");
  cats.forEach(c => {
    const opt = document.createElement("option");
    opt.value = c; opt.textContent = c;
    sel.appendChild(opt);
  });
}

function isMemberActive(member) {
  if (!member) return false;
  if (member.clientId === clientId) return true;
  const ts = Number(member.lastSeen || member.joinedAt || 0);
  return ts > 0 && (Date.now() - ts) < PRESENCE_TTL_MS;
}

function getMyPlayerNum() {
  return state.mySeat === "teamA" ? 1 : 2;
}

function updateScoresUI() {
  el("p1Score").textContent = state.p1Score;
  el("p2Score").textContent = state.p2Score;
}

function updateBuzzersUI() {
  const myNum = getMyPlayerNum();
  const canBuzz = state.roundActive && !state.roundEnded && state.activePlayer === null;

  el("p1BuzzerBtn").disabled = !canBuzz || Boolean(state.lockedPlayers?.[1]) || myNum !== 1;
  el("p2BuzzerBtn").disabled = !canBuzz || Boolean(state.lockedPlayers?.[2]) || myNum !== 2;

  el("p1StatusBadge").textContent = state.lockedPlayers?.[1]
    ? "🔒 مقفل"
    : (myNum === 1 ? "فريقك" : "خصمك");
  el("p2StatusBadge").textContent = state.lockedPlayers?.[2]
    ? "🔒 مقفل"
    : (myNum === 2 ? "فريقك" : "خصمك");
}

function renderHintCard(idx, text, extra = false) {
  const colors = [
    "border-emerald-500/40 bg-emerald-500/10 text-emerald-100",
    "border-amber-500/40 bg-amber-500/10 text-amber-100",
    "border-sky-500/40 bg-sky-500/10 text-sky-100"
  ];
  const card = document.createElement("div");
  card.className = `animate-hint rounded-2xl border p-3.5 sm:p-4 ${extra ? "border-violet-400/50 bg-violet-500/15 text-violet-100" : colors[idx]}`;
  card.innerHTML = `<div class="text-[11px] font-extrabold opacity-80 mb-1">${extra ? "تلميح إضافي (إعلان)" : `تلميح ${idx + 1} (${HINT_POINTS[idx]} نقطة)`}</div><div class="text-sm sm:text-lg font-bold">${text}</div>`;
  el("hintsContainer").appendChild(card);
}

function renderRoundFeedback(winner, msg) {
  const box = el("roundFeedbackBox");
  if (!box || !msg) return;
  box.classList.remove("hidden-screen", "bg-emerald-500/15", "border-emerald-500/40", "bg-slate-800/80", "border-slate-600");
  box.classList.add(winner ? "bg-emerald-500/15" : "bg-slate-800/80", winner ? "border-emerald-500/40" : "border-slate-600");
  el("feedbackTitle").textContent = winner ? `🎉 ${msg}` : `⏱️ ${msg}`;
  el("feedbackSub").textContent = state.currentRound >= state.totalRounds
    ? "انتهت جميع الجولات! جاري عرض النتيجة النهائية..."
    : "استعد للجولة التالية...";
}

function resetRoundUIForNewRound() {
  el("hintsContainer").innerHTML = "";
  el("roundFeedbackBox").classList.add("hidden-screen");
  el("answerOverlay").classList.add("hidden-screen");
  if (el("extraHintBtn")) el("extraHintBtn").disabled = false;
  state.lastRenderedHints = 0;
  state.revealedHints = 0;
  state.extraHintUsed = false;
  state.roundMessage = "";
  state.roundWinner = null;
  el("hintTimerLabel").textContent = "التلميح التالي خلال...";
  el("hintTimerSeconds").textContent = Math.ceil(HINT_DURATION_MS / 1000) + "ث";
  el("hintProgressBar").style.width = "100%";
}

function openAnswerOverlayFor(playerNum) {
  const myNum = getMyPlayerNum();
  const name = playerNum === 1 ? state.p1Name : state.p2Name;
  const isMine = playerNum === myNum;

  el("activePlayerTag").textContent = isMine
    ? `🔔 دورك أنت (${name}) — أجب الآن!`
    : `⏳ ${name} يكتب الإجابة الآن...`;

  el("activePlayerTag").className = playerNum === 1
    ? "px-4 py-1.5 rounded-full text-sm font-black mb-3 bg-cyan-500/20 text-cyan-300 border border-cyan-500/40"
    : "px-4 py-1.5 rounded-full text-sm font-black mb-3 bg-rose-500/20 text-rose-300 border border-rose-500/40";

  el("answerInput").value = "";
  el("answerInput").disabled = !isMine;
  const submitBtn = el("answerForm").querySelector('button[type="submit"]');
  if (submitBtn) submitBtn.disabled = !isMine;

  el("answerOverlay").classList.remove("hidden-screen");
  if (isMine) setTimeout(() => el("answerInput").focus(), 50);

  clearInterval(state.answerInterval);
  state.answerTimeLeft = ANSWER_DURATION_MS;
  el("answerProgressBar").style.width = "100%";
  el("answerTimerText").textContent = "10 ث";

  state.answerInterval = setInterval(() => {
    state.answerTimeLeft -= 100;
    if (state.answerTimeLeft > 0 && state.answerTimeLeft <= 3000 && state.answerTimeLeft % 1000 === 0) sfx.tick();
    el("answerProgressBar").style.width = Math.max(0, (state.answerTimeLeft / ANSWER_DURATION_MS) * 100) + "%";
    el("answerTimerText").textContent = Math.ceil(Math.max(0, state.answerTimeLeft) / 1000) + " ث";
    if (state.answerTimeLeft <= 0 && isMine) {
      handleWrong(playerNum, "انتهى وقت الإجابة!");
    }
  }, 100);
}

function syncRoundState() {
  ROOM_SYNC.sendPatch(state.roomCode, {
    roundSeq: state.roundSeq,
    p1Name: state.p1Name,
    p2Name: state.p2Name,
    p1Score: state.p1Score,
    p2Score: state.p2Score,
    currentRound: state.currentRound,
    totalRounds: state.totalRounds,
    wordQueue: state.wordQueue,
    revealedHints: state.revealedHints,
    activePlayer: null,
    lockedPlayers: state.lockedPlayers,
    roundEnded: state.roundEnded,
    roundMessage: "",
    roundWinner: null
  });
}

function applyRoomSnapshot(room) {
  if (!room) return;
  // المضيف يتجاهل أي تحديث قديم من المباراة السابقة
  if (state.isHost && state.matchId && room.matchId && room.matchId !== state.matchId) return;
  if (state.matchFinished) {
    if (state.isHost || room.status !== "playing" || !room.matchId || room.matchId === state.matchId) return;
    clearTimers();
    Object.assign(state, { matchFinished: false, currentRound: 0, roundSeq: 0, p1Score: 0, p2Score: 0,
      activePlayer: null, roundEnded: false, roundActive: false, lastRenderedHints: 0 });
  }
  const members = room.members || {};
  const aActive = isMemberActive(members.teamA);
  const bActive = isMemberActive(members.teamB);
  const bothJoined = aActive && bActive;

  state.p1Name = members.teamA?.name || room.p1Name || state.p1Name;
  state.p2Name = members.teamB?.name || room.p2Name || state.p2Name;
  ["p1DisplayName", "p1BuzzerName", "finalP1Name"].forEach(id => { if (el(id)) el(id).textContent = state.p1Name; });
  ["p2DisplayName", "p2BuzzerName", "finalP2Name"].forEach(id => { if (el(id)) el(id).textContent = state.p2Name; });

  if (el("slotAStatus")) el("slotAStatus").textContent = aActive ? `متصل (${state.p1Name})` : "بانتظار الدخول...";
  if (el("slotBStatus")) el("slotBStatus").textContent = bActive ? `متصل (${state.p2Name})` : "بانتظار الدخول...";

  const startBtn = el("hostStartMatchBtn");
  if (startBtn) {
    startBtn.disabled = !bothJoined;
    startBtn.textContent = bothJoined ? "🚀 بدء التحدي الآن" : "بانتظار دخول اللاعب الثاني...";
  }

  if (room.matchId) state.matchId = room.matchId;
  if (room.status === "finished") {
    state.p1Score = Number(room.p1Score ?? state.p1Score);
    state.p2Score = Number(room.p2Score ?? state.p2Score);
    endMatch();
    return;
  }

  const incomingSeq = Number(room.roundSeq || 0);
  const incomingRound = Number(room.currentRound || 0);
  if (incomingSeq && incomingSeq < state.roundSeq && incomingRound <= state.currentRound) {
    return;
  }
  if (incomingSeq > state.roundSeq) state.roundSeq = incomingSeq;

  if (room.status === "playing" && Array.isArray(room.wordQueue) && room.wordQueue.length) {
    state.wordQueue = room.wordQueue;
    state.totalRounds = room.wordQueue.length;
    state.p1Score = Number(room.p1Score ?? state.p1Score);
    state.p2Score = Number(room.p2Score ?? state.p2Score);
    state.lockedPlayers = {
      1: Boolean(room.lockedPlayers?.[1]),
      2: Boolean(room.lockedPlayers?.[2])
    };
    updateScoresUI();

    showScreen("gameScreen");
    el("activeRoomLabel").textContent = state.roomCode;
    el("totalRoundsText").textContent = state.totalRounds;

    const nextRound = Number(room.currentRound || 1);
    const roundChanged = nextRound !== state.currentRound;
    const reopenedRound = state.roundEnded && !Boolean(room.roundEnded);

    state.currentRound = nextRound;
    state.currentWordObj = state.wordQueue[state.currentRound - 1];
    el("currentRoundText").textContent = state.currentRound;
    el("categoryBadge").textContent = state.currentWordObj?.category || "عام";
    markSeen(`${state.matchId}:${state.currentRound}`, state.currentWordObj);

    if (roundChanged || reopenedRound) {
      resetRoundUIForNewRound();
      state.roundActive = true;
      state.roundEnded = false;
      if (!state.isHost) {
        state.hintTimeLeft = HINT_DURATION_MS;
        startHintTimer();
      }
    }

    if (room.roundEnded && !state.roundEnded) {
      if (room.roundWinner && room.roundWinner !== getMyPlayerNum()) sfx.correct();
      else if (!room.roundWinner) sfx.wrong();
    }
    state.roundEnded = Boolean(room.roundEnded);
    state.roundMessage = room.roundMessage || "";
    state.roundWinner = room.roundWinner ?? null;

    const targetHints = Number(room.revealedHints || 0);
    if (state.currentWordObj && Array.isArray(state.currentWordObj.hints) && targetHints > state.lastRenderedHints) {
      for (let i = state.lastRenderedHints; i < targetHints; i++) {
        renderHintCard(i, state.currentWordObj.hints[i]);
      }
      state.lastRenderedHints = targetHints;
      state.revealedHints = targetHints;
      el("currentPointsValue").textContent = HINT_POINTS[Math.min(2, targetHints - 1)];
      el("botStateText").textContent = `يعرض التلميح ${targetHints} من 3`;
      sfx.hint();
    }

    const remoteActive = room.activePlayer ?? null;
    if (remoteActive !== null && !state.roundEnded) {
      if (state.activePlayer !== remoteActive) {
        clearInterval(state.hintInterval); state.hintInterval = null;
        state.activePlayer = remoteActive;
        sfx.buzzer();
        updateBuzzersUI();
        openAnswerOverlayFor(remoteActive);
      }
    } else {
      // الخصم أجاب خطأ: أعد تشغيل المؤقت المتوقف
      const wasActive = state.activePlayer;
      clearInterval(state.answerInterval); state.answerInterval = null;
      state.activePlayer = null;
      if (wasActive !== null && !state.roundEnded && state.lockedPlayers[wasActive]) {
        sfx.wrong();
        renderRoundFeedback(null, room.roundMessage || "إجابة خاطئة!");
        state.hintTimeLeft = HINT_DURATION_MS;
        startHintTimer();
      }
      el("answerOverlay").classList.add("hidden-screen");
      updateBuzzersUI();
    }

    if (state.roundEnded && state.roundMessage) {
      clearInterval(state.hintInterval); state.hintInterval = null;
      el("hintTimerLabel").textContent = "انتهت الجولة";
      el("hintTimerSeconds").textContent = "0ث";
      el("hintProgressBar").style.width = "0%";
      renderRoundFeedback(state.roundWinner, state.roundMessage);

      // المضيف وحده يدير الانتقال. إذا أنهى اللاعب الثاني الجولة، يبدأ المضيف الانتقال عند استلام التحديث.
      if (state.isHost && !state.nextRoundTimeout) {
        finishRound(state.roundWinner, state.roundMessage);
      }

      if (
        Number(state.currentRound || 0) >= Number(state.totalRounds || 0) &&
        room.updatedAt &&
        (Date.now() - Number(room.updatedAt)) > 6000
      ) {
        endMatch();
      }
    }
  }
}

async function enterRoomLobby(createNew = false) {
  initAudio();
  if (!(await registerPlayer())) return;
  let roomCode = (el("roomCodeInput").value || "").trim().toUpperCase();
  if (createNew) {
    roomCode = "CH" + Math.random().toString(36).slice(2, 7).toUpperCase();
    el("roomCodeInput").value = roomCode;
  }
  if (!roomCode) {
    el("lobbyError").textContent = "أدخل رمز الغرفة التي تريد الانضمام إليها.";
    return;
  }

  const cat = el("categorySelect").value;
  state.selectedCategory = cat || "مختلط";
  const pool = state.selectedCategory === "مختلط" ? wordBank : wordBank.filter(w => w.category === state.selectedCategory);
  if (!pool.length) {
    el("lobbyError").textContent = "لا توجد أسئلة في هذا التصنيف.";
    return;
  }
  el("lobbyError").textContent = "";

  state.roomCode = roomCode;
  state.matchFinished = false;
  state.p1Name = playerProfile.name;
  state.p2Name = "بانتظار اللاعب";

  const existing = await ROOM_SYNC.fetchLatestRoom(roomCode);
  const isFinishedRoom = existing?.status === "finished";
  if (createNew) {
    if (existing && !isFinishedRoom) { el("lobbyError").textContent = "تعذر إنشاء رمز غرفة جديد. حاول مرة أخرى."; return; }
    state.mySeat = "teamA";
    state.isHost = true;
  } else {
    if (!existing || isFinishedRoom) {
      el("lobbyError").textContent = "لم نعثر على غرفة نشطة بهذا الرمز. تأكد من الرمز أو أنشئ غرفة جديدة.";
      return;
    }
    if (isMemberActive(existing?.members?.teamB)) {
      el("lobbyError").textContent = "الغرفة ممتلئة بالفعل.";
      return;
    }
    state.mySeat = "teamB";
    state.isHost = false;
    state.p1Name = existing?.members?.teamA?.name || "اللاعب الأول";
  }

  if (state.isHost) {
    state.wordQueue = shuffleArray(pool).slice(0, Math.min(state.totalRounds, pool.length));
    state.totalRounds = state.wordQueue.length;
  } else if (Array.isArray(existing?.wordQueue) && existing.wordQueue.length) {
    state.wordQueue = existing.wordQueue;
    state.totalRounds = existing.wordQueue.length;
  }

  if (el("waitRoomCode")) el("waitRoomCode").textContent = roomCode;
  if (el("inviteStatusText")) el("inviteStatusText").textContent = "";
  showScreen("waitingScreen");

  ROOM_SYNC.connect(roomCode, applyRoomSnapshot);
  await ROOM_SYNC.joinSeat(roomCode, state.mySeat, playerProfile.name, state.isHost);
}

async function hostStartMatch() {
  if (!state.isHost) return;
  clearTimers();
  // كل مباراة تحصل على مجموعة عشوائية جديدة، مع تجنب الأسئلة المستخدمة سابقاً.
  const room = await ROOM_SYNC.fetchLatestRoom(state.roomCode);
  if (!isMemberActive(room?.members?.teamB)) {
    if (state.matchFinished) el("winnerSubtitle").textContent = "الخصم غادر الغرفة.";
    return;
  }
  const pool = state.selectedCategory === "مختلط" ? wordBank : wordBank.filter(w => w.category === state.selectedCategory);
  const rounds = Number(document.querySelector(".round-choice.bg-violet-600")?.dataset.rounds) || 5;
  state.wordQueue = await pickQuestions(pool, rounds, room?.members?.teamB?.clientId);
  if (!state.wordQueue.length) {
    if (el("lobbyError")) el("lobbyError").textContent = "لا توجد أسئلة متاحة في هذا التصنيف.";
    return;
  }
  state.totalRounds = state.wordQueue.length;
  state.matchFinished = false;
  state.p1Score = 0;
  state.p2Score = 0;
  state.currentRound = 1;
  state.roundSeq += 1;
  state.matchId = `${state.roomCode}_${Date.now()}`;
  state.activePlayer = null;
  state.lockedPlayers = { 1: false, 2: false };
  state.roundEnded = false;
  state.roundActive = true;

  resetRoundUIForNewRound();

  await ROOM_SYNC.sendPatch(state.roomCode, {
    status: "playing",
    matchId: state.matchId,
    roundSeq: state.roundSeq,
    p1Name: state.p1Name,
    p2Name: state.p2Name,
    p1Score: 0,
    p2Score: 0,
    currentRound: 1,
    totalRounds: state.totalRounds,
    wordQueue: state.wordQueue,
    revealedHints: 1,
    activePlayer: null,
    lockedPlayers: state.lockedPlayers,
    roundEnded: false,
    roundMessage: "",
    roundWinner: null
  });

  state.currentWordObj = state.wordQueue[0];
  state.hintTimeLeft = HINT_DURATION_MS;
  startHintTimer();
}

function startHintTimer() {
  clearInterval(state.hintInterval);
  el("hintTimerLabel").textContent = state.revealedHints < 3 ? "التلميح التالي خلال..." : "الفرصة الأخيرة...";
  el("hintTimerSeconds").textContent = Math.ceil(state.hintTimeLeft / 1000) + "ث";
  state.hintInterval = setInterval(() => {
    if (state.activePlayer !== null || state.roundEnded) return;
    state.hintTimeLeft -= 100;
    if (state.hintTimeLeft > 0 && state.hintTimeLeft <= 5000 && state.hintTimeLeft % 1000 === 0) sfx.tick();
    el("hintProgressBar").style.width = Math.max(0, (state.hintTimeLeft / HINT_DURATION_MS) * 100) + "%";
    el("hintTimerSeconds").textContent = Math.ceil(Math.max(0, state.hintTimeLeft) / 1000) + "ث";
    if (state.hintTimeLeft <= 0) {
      clearInterval(state.hintInterval); state.hintInterval = null;
      if (state.isHost) {
        if (state.revealedHints < 3) {
          state.revealedHints += 1;
          state.hintTimeLeft = HINT_DURATION_MS;
          syncRoundState();
          startHintTimer();
        } else {
          finishRound(null, `انتهى الوقت! الإجابة: "${state.currentWordObj.word}"`);
        }
      }
    }
  }, 100);
}

async function triggerBuzzer(playerNum) {
  const myNum = getMyPlayerNum();
  if (playerNum !== myNum) return;
  if (!state.roundActive || state.roundEnded || state.activePlayer !== null || state.lockedPlayers[playerNum]) return;

  const latest = await ROOM_SYNC.fetchLatestRoom(state.roomCode);
  if (latest?.activePlayer && latest.activePlayer !== myNum) {
    applyRoomSnapshot(latest);
    return;
  }

  sfx.buzzer();
  state.activePlayer = myNum;
  clearInterval(state.hintInterval); state.hintInterval = null;
  updateBuzzersUI();

  await ROOM_SYNC.sendPatch(state.roomCode, {
    roundSeq: state.roundSeq,
    activePlayer: myNum,
    answerStartedAt: Date.now()
  });

  openAnswerOverlayFor(myNum);
}

function handleWrong(playerNum, msg) {
  clearInterval(state.answerInterval); state.answerInterval = null;
  sfx.wrong();
  state.lockedPlayers[playerNum] = true;
  state.activePlayer = null;
  el("answerOverlay").classList.add("hidden-screen");
  updateBuzzersUI();

  const bothLocked = state.lockedPlayers[1] && state.lockedPlayers[2];
  const wrongMsg = bothLocked
    ? `لم يصب أي فريق! الإجابة: "${state.currentWordObj.word}"`
    : `${msg} (${playerNum === 1 ? state.p1Name : state.p2Name})`;

  ROOM_SYNC.sendPatch(state.roomCode, {
    roundSeq: state.roundSeq,
    lockedPlayers: state.lockedPlayers,
    activePlayer: null,
    roundEnded: bothLocked,
    roundMessage: wrongMsg,
    roundWinner: null
  });

  if (bothLocked) {
    finishRound(null, `لم يصب أي فريق! الإجابة: "${state.currentWordObj.word}"`);
  } else {
    renderRoundFeedback(null, wrongMsg);
    state.hintTimeLeft = HINT_DURATION_MS;
    startHintTimer();
  }
}

function finishRound(winner, msg) {
  // يمنع جدولة الانتقال مرتين إذا وصل تحديث Firebase بالتزامن مع إنهاء الجولة محلياً.
  if (state.roundEnded && state.nextRoundTimeout) return;
  clearTimers();
  state.roundEnded = true;
  state.roundActive = false;
  state.activePlayer = null;
  state.roundMessage = msg;
  state.roundWinner = winner;
  updateBuzzersUI();

  el("hintTimerLabel").textContent = "انتهت الجولة";
  el("hintTimerSeconds").textContent = "0ث";
  el("hintProgressBar").style.width = "0%";
  renderRoundFeedback(winner, msg);

  if (!state.isHost) return;

  if (state.currentRound >= state.totalRounds) {
    (async () => {
      const latest = await ROOM_SYNC.fetchLatestRoom(state.roomCode).catch(() => null);
      if (latest) {
        state.p1Score = Number(latest.p1Score ?? state.p1Score);
        state.p2Score = Number(latest.p2Score ?? state.p2Score);
        updateScoresUI();
      }
      await ROOM_SYNC.sendPatch(state.roomCode, {
        status: "finished",
        roundSeq: state.roundSeq,
        p1Score: state.p1Score,
        p2Score: state.p2Score,
        activePlayer: null,
        roundEnded: true,
        roundMessage: msg,
        roundWinner: winner
      });
    })();
    state.nextRoundTimeout = setTimeout(endMatch, 2200);
    return;
  }

  state.nextRoundTimeout = setTimeout(async () => {
    const latest = await ROOM_SYNC.fetchLatestRoom(state.roomCode).catch(() => null);
    if (latest) {
      state.p1Score = Number(latest.p1Score ?? state.p1Score);
      state.p2Score = Number(latest.p2Score ?? state.p2Score);
      updateScoresUI();
    }

    const nextRoundNum = state.currentRound + 1;
    const nextSeq = Math.max(state.roundSeq, Number(latest?.roundSeq || 0)) + 1;

    state.currentRound = nextRoundNum;
    state.roundSeq = nextSeq;
    state.lockedPlayers = { 1: false, 2: false };
    state.activePlayer = null;
    state.roundEnded = false;
    state.roundActive = true;
    state.hintTimeLeft = HINT_DURATION_MS;

    resetRoundUIForNewRound();

    await ROOM_SYNC.sendPatch(state.roomCode, {
      status: "playing",
      roundSeq: nextSeq,
      p1Name: state.p1Name,
      p2Name: state.p2Name,
      p1Score: state.p1Score,
      p2Score: state.p2Score,
      currentRound: nextRoundNum,
      totalRounds: state.totalRounds,
      wordQueue: state.wordQueue,
      revealedHints: 1,
      activePlayer: null,
      lockedPlayers: state.lockedPlayers,
      roundEnded: false,
      roundMessage: "",
      roundWinner: null
    });

    // انتهى انتقال الجولة؛ اسمح بجدولة انتقال الجولة التالية لاحقاً.
    state.nextRoundTimeout = null;
    startHintTimer();
  }, 2800);
}

function celebrate() {
  for (let i = 0; i < 60; i++) {
    const bit = document.createElement("div");
    bit.textContent = ["🎉", "🎊", "⭐", "🏆"][i % 4];
    bit.style.cssText = `position:fixed;top:-40px;left:${Math.random() * 95}vw;font-size:${16 + Math.random() * 20}px;pointer-events:none;z-index:100`;
    document.body.appendChild(bit);
    bit.animate([{ transform: "translateY(0) rotate(0)" }, { transform: `translateY(110vh) rotate(${Math.random() * 720}deg)` }],
      { duration: 2000 + Math.random() * 2000, delay: Math.random() * 800, fill: "forwards" }).onfinish = () => bit.remove();
  }
}

function endMatch() {
  if (state.matchFinished) return;
  state.matchFinished = true;
  const matchKey = `chain_paid_match_${state.roomCode}_${state.matchId || state.roundSeq}`;
  try {
    if (!localStorage.getItem(matchKey)) {
      playerProfile.points += state.mySeat === "teamA" ? Number(state.p1Score || 0) : Number(state.p2Score || 0);
      savePlayerProfile();
      localStorage.setItem(matchKey, "1");
      syncMyStats(state.mySeat === "teamA" ? state.p1Score > state.p2Score : state.p2Score > state.p1Score,
        Number((state.mySeat === "teamA" ? state.p1Score : state.p2Score) || 0));
    }
  } catch (_) {}
  clearTimers();
  const mine = state.mySeat === "teamA" ? state.p1Score - state.p2Score : state.p2Score - state.p1Score;
  if (mine > 0) { sfx.win(); celebrate(); } else if (mine < 0) sfx.wrong(); else sfx.hint();
  el("playAgainBtn").disabled = false;
  showScreen("resultScreen");
  el("finalP1Score").textContent = state.p1Score;
  el("finalP2Score").textContent = state.p2Score;
  if (state.p1Score > state.p2Score) el("winnerTitle").textContent = `الفائز: ${state.p1Name}!`;
  else if (state.p2Score > state.p1Score) el("winnerTitle").textContent = `الفائز: ${state.p2Name}!`;
  else el("winnerTitle").textContent = "تعادل مثير!";
  el("winnerSubtitle").textContent = `النتيجة النهائية: ${state.p1Score} — ${state.p2Score}`;
}

el("soundToggleBtn").addEventListener("click", () => {
  soundEnabled = !soundEnabled;
  el("soundIcon").textContent = soundEnabled ? "🔊" : "🔇";
  el("soundLabel").textContent = soundEnabled ? "الصوت: يعمل" : "الصوت: مكتوم";
});

document.querySelectorAll(".round-choice").forEach(btn => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".round-choice").forEach(b => b.className = "round-choice flex-1 py-2 rounded-lg text-sm font-bold text-slate-300 cursor-pointer");
    btn.className = "round-choice flex-1 py-2 rounded-lg text-sm font-bold bg-violet-600 text-white cursor-pointer";
    state.totalRounds = parseInt(btn.dataset.rounds, 10);
  });
});

el("startGameBtn").addEventListener("click", () => enterRoomLobby(false));
if (el("createRoomBtn")) el("createRoomBtn").addEventListener("click", () => enterRoomLobby(true));
if (el("watchAdHomeBtn")) el("watchAdHomeBtn").addEventListener("click", async () => {
  const btn = el("watchAdHomeBtn"); btn.disabled = true;
  const rewarded = await showRewardedAd();
  if (rewarded) { playerProfile.sparks += SPARK_REWARD_PER_AD; savePlayerProfile(); el("adHomeStatus").textContent = `تمت إضافة ${SPARK_REWARD_PER_AD} شرارة إلى رصيدك.`; }
  btn.disabled = false;
});

if (el("copyInviteBtn")) {
  el("copyInviteBtn").addEventListener("click", async () => {
    const link = getInviteLink(state.roomCode);
    try {
      await navigator.clipboard.writeText(link);
      if (el("inviteStatusText")) el("inviteStatusText").textContent = "تم نسخ الرابط!";
    } catch (_) {
      window.prompt("انسخ رابط الدعوة:", link);
    }
  });
}

if (el("hostStartMatchBtn")) el("hostStartMatchBtn").addEventListener("click", hostStartMatch);

if (el("leaveRoomBtn")) {
  el("leaveRoomBtn").addEventListener("click", async () => {
    clearTimers();
    if (state.isHost) await ROOM_SYNC.deleteRoom(state.roomCode);
    else await ROOM_SYNC.leaveSeat(state.roomCode, state.mySeat);
    ROOM_SYNC.disconnect();
    state.matchFinished = false;
    showScreen("startScreen");
  });
}

el("playAgainBtn").addEventListener("click", async () => {
  const btn = el("playAgainBtn");
  btn.disabled = true;
  if (state.isHost) {
    await hostStartMatch();
    btn.disabled = false;
  } else {
    const room = await ROOM_SYNC.fetchLatestRoom(state.roomCode);
    el("winnerSubtitle").textContent = room?.hostId
      ? "بانتظار المضيف حتى يضغط إعادة اللعب..."
      : "المضيف غادر الغرفة، ارجع للرئيسية.";
    btn.disabled = false;
  }
});

el("changeNamesBtn").addEventListener("click", async () => {
  clearTimers();
  if (state.isHost) await ROOM_SYNC.deleteRoom(state.roomCode);
  else await ROOM_SYNC.leaveSeat(state.roomCode, state.mySeat);
  ROOM_SYNC.disconnect();
  state.matchFinished = false;
  showScreen("startScreen");
});

el("p1BuzzerBtn").addEventListener("click", () => triggerBuzzer(1));
el("p2BuzzerBtn").addEventListener("click", () => triggerBuzzer(2));

if (el("extraHintBtn")) {
  el("extraHintBtn").addEventListener("click", async () => {
    if (state.extraHintUsed || !state.roundActive || state.roundEnded || !state.currentWordObj) return;
    if (playerProfile.sparks < EXTRA_HINT_COST) {
      if (el("botStateText")) el("botStateText").textContent = `رصيدك غير كافٍ. تحتاج ${EXTRA_HINT_COST} شرارة.`;
      return;
    }
    playerProfile.sparks -= EXTRA_HINT_COST;
    savePlayerProfile();
    state.extraHintUsed = true;
    el("extraHintBtn").disabled = true;
    const w = state.currentWordObj.word.trim();
    renderHintCard(2, `أول حرف: "${w[0]}" — عدد الحروف: ${w.length}`, true);
  });
}

el("answerForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const myNum = getMyPlayerNum();
  if (state.activePlayer !== myNum || state.roundEnded || !state.currentWordObj) return;
  const guess = el("answerInput").value.trim();
  const p = state.activePlayer;
  if (isCorrectGuess(guess, state.currentWordObj)) {
    clearInterval(state.answerInterval); state.answerInterval = null;
    el("answerOverlay").classList.add("hidden-screen");
    const pts = HINT_POINTS[Math.min(2, Math.max(0, state.revealedHints - 1))];
    if (p === 1) state.p1Score += pts; else state.p2Score += pts;
    updateScoresUI();
    sfx.correct();
    const winMsg = `إجابة صحيحة من ${p === 1 ? state.p1Name : state.p2Name}! (+${pts})`;
    await ROOM_SYNC.sendPatch(state.roomCode, {
      roundSeq: state.roundSeq,
      p1Score: state.p1Score,
      p2Score: state.p2Score,
      activePlayer: null,
      roundEnded: true,
      roundWinner: p,
      roundMessage: winMsg
    });
    finishRound(p, winMsg);
  } else {
    handleWrong(p, "إجابة خاطئة!");
  }
});

window.addEventListener("keydown", (e) => {
  if (el("gameScreen").classList.contains("hidden-screen") || document.activeElement === el("answerInput")) return;
  const k = e.key.toLowerCase();
  const myNum = getMyPlayerNum();
  if ((k === "a" || k === "ش") && myNum === 1) triggerBuzzer(1);
  if ((k === "l" || k === "م") && myNum === 2) triggerBuzzer(2);
});

document.addEventListener("visibilitychange", async () => {
  if (document.visibilityState === "visible" && state.roomCode && ROOM_SYNC.heartbeatTimer && FIREBASE_DB_URL) {
    const safeRoom = encodeURIComponent(state.roomCode);
    await fetch(`${FIREBASE_DB_URL}/rooms/${safeRoom}/members/${state.mySeat}/lastSeen.json`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(Date.now())
    }).catch(() => {});
  }
});

window.addEventListener("beforeunload", () => {
  if (state.isHost && state.matchFinished) {
    ROOM_SYNC.deleteRoom(state.roomCode);
  } else {
    ROOM_SYNC.leaveSeat(state.roomCode, state.mySeat);
  }
});

applyInviteFromUrl();
loadPlayerProfile();
lockNameUI();
loadLeaderboard();
el("deleteNameBtn").addEventListener("click", deletePlayer);
loadBank().catch(err => { el("lobbyError").textContent = err.message; });
