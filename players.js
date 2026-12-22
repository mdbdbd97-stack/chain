// تسجيل الأسماء، قائمة الصدارة، ومنع تكرار الأسئلة
const SEEN_KEY = "chain_seen_v2";

async function db(path, method = "GET", body) {
  const res = await fetch(`${FIREBASE_DB_URL}/${path}.json`, {
    method, cache: "no-store",
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  if (!res.ok) throw new Error(`Firebase ${res.status}`);
  return res.json();
}

const nameKey = (name) => normalizeArabic(name).toLowerCase();

async function registerPlayer() {
  const err = el("lobbyError");
  if (playerProfile.registered) return true;
  const name = el("playerNameInput").value.trim().replace(/[<>]/g, "").slice(0, 16);
  const key = nameKey(name);
  if (key.length < 2) { err.textContent = "اكتب اسماً من حرفين على الأقل."; return false; }
  try {
    const path = `names/${encodeURIComponent(key)}`;
    const owner = await db(path);
    if (owner && owner !== clientId) { err.textContent = "هذا الاسم مأخوذ، اختر اسماً آخر."; return false; }
    if (!owner) await db(path, "PUT", clientId);
    await db(`players/${clientId}`, "PUT", {
      name, points: playerProfile.points || 0, wins: 0, games: 0
    });
  } catch (_) {
    err.textContent = "تعذر تسجيل الاسم. تأكد من الإنترنت ومن قواعد Firebase.";
    return false;
  }
  playerProfile.name = name;
  playerProfile.registered = true;
  savePlayerProfile();
  lockNameUI();
  loadLeaderboard();
  return true;
}

async function deletePlayer() {
  if (!confirm("حذف الاسم يمسح نقاطك من قائمة الصدارة. متأكد؟")) return;
  try {
    await db(`players/${clientId}`, "DELETE");
    await db(`names/${encodeURIComponent(nameKey(playerProfile.name))}`, "DELETE");
  } catch (_) { el("lobbyError").textContent = "تعذر الحذف، حاول مرة أخرى."; return; }
  Object.assign(playerProfile, { name: "", points: 0, registered: false });
  savePlayerProfile();
  el("playerNameInput").value = "";
  lockNameUI();
  loadLeaderboard();
}

function lockNameUI() {
  el("playerNameInput").readOnly = Boolean(playerProfile.registered);
  el("deleteNameBtn").classList.toggle("hidden-screen", !playerProfile.registered);
}

// الأسبوع يبدأ كل سبت بتوقيت بغداد
const weekId = () => Math.floor((Date.now() + 3 * 3600000 - 2 * 86400000) / 604800000);
let boardMode = "week";
const weekPts = (p) => (p.week === weekId() ? p.weekPoints || 0 : 0);

function setBoard(mode) {
  boardMode = mode;
  el("tabWeek").style.opacity = mode === "week" ? 1 : 0.45;
  el("tabAll").style.opacity = mode === "all" ? 1 : 0.45;
  loadLeaderboard();
}

async function syncMyStats(won, matchPoints) {
  if (!playerProfile.registered) return;
  try {
    const me = await db(`players/${clientId}`);
    if (!me) return;
    await db(`players/${clientId}`, "PATCH", {
      points: playerProfile.points,
      week: weekId(),
      weekPoints: weekPts(me) + matchPoints,
      games: (me.games || 0) + 1,
      wins: (me.wins || 0) + (won ? 1 : 0)
    });
  } catch (_) {}
}

async function loadLeaderboard() {
  const list = el("leaderboardList");
  try {
    const weekly = boardMode === "week";
    const points = (p) => (weekly ? weekPts(p) : p.points || 0);
    const all = Object.entries((await db("players")) || {})
      .filter(([, p]) => !weekly || points(p) > 0)
      .sort((a, b) => points(b[1]) - points(a[1]) || (b[1].wins || 0) - (a[1].wins || 0));
    list.textContent = all.length ? "" : (weekly ? "لا توجد نقاط هذا الأسبوع بعد." : "لا يوجد لاعبون بعد.");
    all.forEach(([id, p], i) => {
      const row = document.createElement("li");
      row.className = `flex justify-between gap-2 rounded-lg px-3 py-1.5 ${id === clientId ? "bg-violet-600/40" : "bg-slate-800/60"}`;
      const who = document.createElement("span");
      who.textContent = `${["🥇", "🥈", "🥉"][i] || i + 1 + "."} ${p.name || "—"}`;
      const score = document.createElement("span");
      score.textContent = weekly ? `${points(p)} نقطة` : `${points(p)} نقطة · ${p.wins || 0} فوز`;
      row.append(who, score);
      list.appendChild(row);
    });
  } catch (_) { list.textContent = "تعذر تحميل القائمة (تأكد من قواعد Firebase)."; }
}

// ---------- الأسئلة ----------
function localSeen() {
  try { return JSON.parse(localStorage.getItem(SEEN_KEY)) || {}; } catch (_) { return {}; }
}

const markedRounds = new Set();
function markSeen(roundId, item) {
  if (!item || markedRounds.has(roundId)) return;
  markedRounds.add(roundId);
  const key = nameKey(item.word);
  const seen = localSeen();
  seen[key] = (seen[key] || 0) + 1;
  try { localStorage.setItem(SEEN_KEY, JSON.stringify(seen)); } catch (_) {}
  db(`seen/${clientId}/${encodeURIComponent(key)}`, "PUT", seen[key]).catch(() => {});
}

// الأقل ظهوراً عند اللاعبين أولاً، وعشوائياً بين المتساوين
async function pickQuestions(pool, count, otherId) {
  let other = {};
  try { if (otherId) other = (await db(`seen/${otherId}`)) || {}; } catch (_) {}
  const mine = localSeen();
  const times = (q) => Math.max(mine[nameKey(q.word)] || 0, other[nameKey(q.word)] || 0);
  return shuffleArray(pool).sort((a, b) => times(a) - times(b)).slice(0, count);
}
