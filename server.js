// server.js
const express = require("express");
const http = require("http");
const { Server } = require("socket.io");

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: "*" } });

const PORT = process.env.PORT || 3000;
app.use(express.static("public"));

/* -------------------------- Voting configuration -------------------------- */

const TEST_OPTIONS = ["Frog Croak","Beer Clink","Ca Ching","Cat Meow","Frying Pan","Lightning"];

const ROUNDS = [
  { label: "Round 1", subtitle: "ANTE UP",       theme: "teal",   options: ["Violin","Saxophone","Orchestra","Flutes","Flamenco Guitar","Harp"] },
  { label: "Round 2", subtitle: "DOUBLE DOWN",   theme: "purple", options: ["B1","B2","B3","B4","B5","B6"] },
  { label: "Round 3", subtitle: "JACKPOT ROUND", theme: "gold",   options: ["C1","C2","C3","C4","C5","C6"] },
  // Round 4 is Chat (no options)
];

const VOTE_MS = 20000;

// Phase pointer: 0=test, 1=R1, 2=R2, 3=R3, 4=Chat. After 4, Space does nothing.
let nextPhaseIndex = 0;

/* -------------------------------- App state ------------------------------- */

let clients = new Set();          // audience socket IDs
let displays = new Set();         // display socket IDs
let roleBySocket = new Map();     // socket.id -> "client" | "display"

let voteActive = false;
let endTime = null;
let votesBySocket = new Map();

let currentOptions = TEST_OPTIONS.slice();
let currentMeta = { label: null, subtitle: null, theme: "teal" };
let tally = Object.fromEntries(currentOptions.map(o => [o, 0]));

// Chat state
let chatActive = false;
let usernames = new Map(); // socket.id -> username
function makeUsername() {
  const a = ["Neon","Velvet","Silver","Crimson","Turbo","Echo","Nova","Pixel","Sonic","Lucky"];
  const b = ["Tiger","Falcon","Panther","Otter","Koala","Fox","Panda","Raven","Mantis","Lemur"];
  return `${a[Math.floor(Math.random()*a.length)]}${b[Math.floor(Math.random()*b.length)]}${Math.floor(100+Math.random()*900)}`;
}

/* -------------------------------- Helpers -------------------------------- */

function loadPhase(phaseIndex) {
  chatActive = false;
  if (phaseIndex === 0) {
    currentOptions = TEST_OPTIONS.slice();
    currentMeta = { label: null, subtitle: null, theme: "teal" };
  } else if (phaseIndex >= 1 && phaseIndex <= 3) {
    const r = ROUNDS[phaseIndex - 1];
    currentOptions = r.options.slice();
    currentMeta   = { label: r.label, subtitle: r.subtitle, theme: r.theme };
  } else if (phaseIndex === 4) {
    // Chat round: no voting options
    currentOptions = [];
    currentMeta = { label: "FINAL ROUND", subtitle: " ", theme: "teal" };
    chatActive = true;
  }
}

function resetVote() {
  voteActive = false;
  endTime = null;
  votesBySocket.clear();
  tally = Object.fromEntries(currentOptions.map(o => [o, 0]));
}

function broadcastCounts() {
  io.emit("stats:counts", { audienceCount: clients.size });
}

function sendVoteStart() {
  io.emit("vote:start", {
    options: currentOptions,
    endTime,
    serverNow: Date.now(),
    durationMs: VOTE_MS,
    roundLabel: currentMeta.label,
    roundSubtitle: currentMeta.subtitle,
    theme: currentMeta.theme
  });
}

function sendVoteUpdate() {
  io.emit("vote:update", { tally, total: [...votesBySocket.values()].length });
}

function getSortedTop(n = 3) {
  const arr = currentOptions.map(opt => ({ option: opt, count: tally[opt] || 0 }));
  arr.sort((a, b) => b.count - a.count);
  return arr.slice(0, n);
}

function computeWinner() {
  const top = getSortedTop(1);
  return top.length ? top[0].option : currentOptions[0];
}

function startVoteForPhase(phaseIndex, durationMs = VOTE_MS) {
  // Voting phases only (0..3). Chat phase handled separately.
  if (phaseIndex === 4) return startChatRound();
  if (voteActive) return;
  loadPhase(phaseIndex);
  tally = Object.fromEntries(currentOptions.map(o => [o, 0]));
  voteActive = true;
  endTime = Date.now() + durationMs;
  sendVoteStart();
  setTimeout(() => { if (voteActive) endVote(); }, durationMs + 50);
}

function endVote() {
  voteActive = false;
  endTime = null;
  const winner = computeWinner();
  const top3 = getSortedTop(3);
  io.emit("vote:end", { tally, winner, top: top3, roundLabel: currentMeta.label });
  if (currentMeta.label === "Round 3") {
    nextPhaseIndex = 4; // next Space starts Chat
  }
}

/* ------------------------------ Chat Round -------------------------------- */

function startChatRound() {
  loadPhase(4);           // sets chatActive=true and label to FINAL ROUND
  // Tell displays to show chat UI; clients get an input box only
  for (const id of displays) io.to(id).emit("chat:start", { title: "FINAL ROUND" });
  for (const id of clients)  io.to(id).emit("chat:start", { title: "FINAL ROUND" });
  // After chat begins, Space should do nothing (advance stops at 4)
  nextPhaseIndex = 5;
}

function emitChatMessageToDisplays(msg) {
  for (const id of displays) io.to(id).emit("chat:message", msg);
}

/* --------------------------- Socket.IO wiring ---------------------------- */

io.on("connection", (socket) => {
  socket.on("role:join", ({ role }) => {
    roleBySocket.set(socket.id, role);

    if (role === "client") {
      clients.add(socket.id);
      if (!usernames.has(socket.id)) usernames.set(socket.id, makeUsername());
      socket.emit("client:username", { username: usernames.get(socket.id) });

      if (voteActive) {
        socket.emit("vote:start", {
          options: currentOptions,
          endTime,
          serverNow: Date.now(),
          durationMs: VOTE_MS,
          roundLabel: currentMeta.label,
          roundSubtitle: currentMeta.subtitle,
          theme: currentMeta.theme
        });
        socket.emit("vote:update", { tally, total: [...votesBySocket.values()].length });
      }
      if (chatActive) {
        socket.emit("chat:start", { title: "FINAL ROUND" });
      }

      socket.emit("client:joined", { ok: true });
      broadcastCounts();
    }

    if (role === "display") {
      displays.add(socket.id);
      socket.emit("stats:counts", { audienceCount: clients.size });

      if (voteActive) {
        socket.emit("vote:start", {
          options: currentOptions,
          endTime,
          serverNow: Date.now(),
          durationMs: VOTE_MS,
          roundLabel: currentMeta.label,
          roundSubtitle: currentMeta.subtitle,
          theme: currentMeta.theme
        });
        socket.emit("vote:update", { tally, total: [...votesBySocket.values()].length });
      }
      if (chatActive) {
        socket.emit("chat:start", { title: "FINAL ROUND" });
      }
    }
  });

  // Audience voting
  socket.on("vote:cast", ({ choice }) => {
    if (!voteActive) return;
    if (!currentOptions.includes(choice)) return;

    const prev = votesBySocket.get(socket.id);
    if (prev && tally[prev] > 0) tally[prev] -= 1;

    votesBySocket.set(socket.id, choice);
    tally[choice] += 1;

    sendVoteUpdate();
  });

  // Space from display: advance phases; after Chat, do nothing
  socket.on("display:triggerVote", () => {
    if (roleBySocket.get(socket.id) !== "display") return;
    if (voteActive) return;
    if (nextPhaseIndex > 5) return;

    startVoteForPhase(nextPhaseIndex, VOTE_MS);

    if (nextPhaseIndex < 5) nextPhaseIndex += 1; // 0→1→2→3→4 then stop
  });

  // Enter from display: reset everything to idle/test
  socket.on("display:reset", () => {
    if (roleBySocket.get(socket.id) !== "display") return;

    nextPhaseIndex = 0;
    currentOptions = TEST_OPTIONS.slice();
    currentMeta = { label: null, subtitle: null, theme: "teal" };
    resetVote();
    chatActive = false;

    io.emit("vote:reset");   // both displays & clients return to idle
    broadcastCounts();
  });

  // Chat from clients
  socket.on("chat:send", ({ text }) => {
    if (!chatActive) return;
    if (typeof text !== "string") return;
    const t = text.trim();
    if (!t) return;
    const username = usernames.get(socket.id) || "Guest";
    emitChatMessageToDisplays({ username, text: t, role: "client", ts: Date.now() });
  });

  // Chat from display (server screen)
  socket.on("chat:sendServer", ({ text }) => {
    if (roleBySocket.get(socket.id) !== "display") return;
    if (!chatActive) return;
    if (typeof text !== "string") return;
    const t = text.trim();
    if (!t) return;
    emitChatMessageToDisplays({ username: "authors", text: t, role: "server", ts: Date.now() });
  });

  socket.on("disconnect", () => {
    const role = roleBySocket.get(socket.id);
    roleBySocket.delete(socket.id);

    if (role === "client") {
      clients.delete(socket.id);
      const prev = votesBySocket.get(socket.id);
      if (prev && tally[prev] > 0) {
        tally[prev] -= 1;
        votesBySocket.delete(socket.id);
        if (voteActive) sendVoteUpdate();
      }
      usernames.delete(socket.id);
      broadcastCounts();
    }
    if (role === "display") {
      displays.delete(socket.id);
    }
  });
});

server.listen(PORT, () => {
  console.log(`Server listening on http://localhost:${PORT}`);
  console.log(`Server screen: http://localhost:${PORT}/server`);
  console.log(`Client screen: http://localhost:${PORT}/client`);
});
