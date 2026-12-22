// البحث عن لاعب، عجلة الحظ، وبطاقة اللاعب
let searchTimer = null;
let searching = false;

function stopSearch() {
  clearInterval(searchTimer); searchTimer = null;
  if (searching) db(`queue/${clientId}`, "DELETE").catch(() => {});
  searching = false;
}

// الحجز ينجح للاعب واحد فقط (قواعد Firebase تمنع الثاني)
const claim = (room) => db(`claims/${room}`, "PUT", clientId).then(() => true, () => false);

async function openRooms() {
  const q = (await db("queue")) || {};
  return Object.entries(q).filter(([id, e]) => id !== clientId && Date.now() - e.ts < 20000);
}

async function joinRoom(room) {
  el("roomCodeInput").value = room;
  await enterRoomLobby(false);
}

async function findPlayer() {
  if (searching || !(await registerPlayer())) return;
  stopSearch();
  try {
    for (const [, e] of await openRooms()) {
      if (await claim(e.room)) { await joinRoom(e.room); if (state.roomCode === e.room && !state.isHost) return; }
    }
    await enterRoomLobby(true);
    if (!state.isHost) return;
    const myRoom = state.roomCode;
    searching = true;
    el("inviteStatusText").textContent = "ندوّر لك على لاعب... لحظات ويدخل عليك خصم";
    let busy = false;
    const tick = async () => {
      if (busy || !searching) return;
      busy = true;
      try {
        const room = await ROOM_SYNC.fetchLatestRoom(myRoom);
        if (!searching) return;
        if (isMemberActive(room?.members?.teamB)) { stopSearch(); await hostStartMatch(); return; }
        await db(`queue/${clientId}`, "PUT", { room: myRoom, ts: Date.now() });
        // إذا بحث اثنان بنفس اللحظة، صاحب المعرف الأكبر ينتقل لغرفة الآخر
        const other = (await openRooms()).find(([id]) => id < clientId);
        if (other && searching && await claim(myRoom) && await claim(other[1].room)) {
          stopSearch();
          ROOM_SYNC.disconnect();
          await ROOM_SYNC.deleteRoom(myRoom);
          await joinRoom(other[1].room);
        }
      } catch (_) {
      } finally { busy = false; }
    };
    searchTimer = setInterval(tick, 2000);
    tick();
  } catch (_) {
    el("lobbyError").textContent = "تعذر البحث. تأكد من تحديث قواعد Firebase.";
  }
}

// ---------- عجلة الحظ ----------
const PRIZES = [10, 50, 15, 100, 20, 25, 30, 200];
const ODDS = [22, 8, 20, 4, 18, 15, 12, 1];
const SPINS_PER_DAY = 5;
let wheelTurn = 0;

function spinsLeft() {
  let s = {};
  try { s = JSON.parse(localStorage.getItem("chain_wheel_v1")) || {}; } catch (_) {}
  return SPINS_PER_DAY - (s.day === new Date().toDateString() ? s.used : 0);
}

function showSpins(msg = "") {
  el("wheelInfo").textContent = `${msg} باقي لك اليوم ${spinsLeft()} من ${SPINS_PER_DAY} محاولات.`;
  el("spinBtn").disabled = spinsLeft() <= 0;
}

function spin() {
  if (spinsLeft() <= 0) return;
  let r = Math.random() * 100, i = 0;
  while (r >= ODDS[i]) r -= ODDS[i++];
  // النتيجة تُحفظ فوراً حتى لا تضيع أو تتكرر عند إغلاق الصفحة
  localStorage.setItem("chain_wheel_v1", JSON.stringify({ day: new Date().toDateString(), used: SPINS_PER_DAY - spinsLeft() + 1 }));
  playerProfile.sparks += PRIZES[i];
  savePlayerProfile();
  el("spinBtn").disabled = true;
  wheelTurn += 1800 + (360 - (i * 45 + 22.5)) - (wheelTurn % 360);
  el("wheel").style.transform = `rotate(${wheelTurn}deg)`;
  setTimeout(() => { sfxWin(); showSpins(`ربحت ${PRIZES[i]} شرارة!`); }, 4100);
}
const sfxWin = () => sfx.correct();

async function openProfile() {
  if (!playerProfile.registered) { el("lobbyError").textContent = "سجل اسمك أولاً (ابدأ بحث أو أنشئ غرفة)."; return; }
  let me = {};
  try { me = (await db(`players/${clientId}`)) || {}; } catch (_) {}
  el("profileAvatar").textContent = playerProfile.name[0];
  el("profileName").textContent = playerProfile.name;
  el("profileStats").textContent = `فزت ${me.wins || 0} من ${me.games || 0} مباراة · ${playerProfile.points} نقطة`;
  el("profileBox").classList.remove("hidden-screen");
}

function initFeatures() {
  const colors = ["#ef4444", "#06b6d4", "#eab308", "#8b5cf6"];
  el("wheel").style.background = `conic-gradient(${PRIZES.map((_, i) => `${colors[i % 4]} ${i * 45}deg ${(i + 1) * 45}deg`).join(",")})`;
  PRIZES.forEach((p, i) => {
    const t = document.createElement("span");
    t.textContent = p;
    t.style.cssText = `position:absolute;left:50%;top:50%;font-weight:900;color:#fff;transform:translate(-50%,-50%) rotate(${i * 45 + 22.5}deg) translateY(-90px)`;
    el("wheel").appendChild(t);
  });
  el("findPlayerBtn").onclick = () => { initAudio(); findPlayer(); };
  el("wheelBtn").onclick = () => { initAudio(); showSpins(); el("wheelBox").classList.remove("hidden-screen"); };
  el("profileBtn").onclick = openProfile;
  el("spinBtn").onclick = spin;
  document.querySelectorAll(".close-box").forEach(b => b.onclick = () => b.closest(".box").classList.add("hidden-screen"));
  el("leaveRoomBtn").addEventListener("click", stopSearch);
  window.addEventListener("beforeunload", stopSearch);
}
initFeatures();
