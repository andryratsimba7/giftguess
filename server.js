const http = require('http');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const { Server } = require('socket.io');

const PORT = process.env.PORT || 3000;
const HOST_KEY = process.env.HOST_KEY || 'noel';

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static(path.join(__dirname, 'public')));
app.get('/healthz', (_req, res) => res.send('ok'));

// phase: lobby | voting | reveal | final
const state = {
  phase: 'lobby',
  players: new Map(), // id -> { id, token, name, word, sockets:Set }
  order: [], // player ids in shuffled word order
  idx: 0,
  ownerShown: false,
  votes: [], // votes[i] = Map(voterId -> targetId)
};

const clean = (s, max) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, max);
const shuffle = (a) => {
  for (let i = a.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};

function scores() {
  const pts = new Map([...state.players.keys()].map((id) => [id, { points: 0, correct: 0, fooled: 0 }]));
  state.order.forEach((ownerId, i) => {
    for (const [voter, target] of state.votes[i] || []) {
      if (target === ownerId) {
        if (pts.has(voter)) { pts.get(voter).points++; pts.get(voter).correct++; }
      } else if (pts.has(ownerId)) {
        pts.get(ownerId).points++; // bonus: le propriétaire a trompé quelqu'un
        pts.get(ownerId).fooled++;
      }
    }
  });
  return pts;
}

function publicPlayers() {
  return [...state.players.values()].map((p) => ({ id: p.id, name: p.name, hasWord: !!p.word, online: p.sockets.size > 0 }));
}

function currentWordInfo(viewerId) {
  const ownerId = state.order[state.idx];
  const owner = state.players.get(ownerId);
  const votes = state.votes[state.idx] || new Map();
  const info = {
    index: state.idx,
    total: state.order.length,
    word: owner ? owner.word : '',
    voteCount: votes.size,
    isMine: viewerId === ownerId,
    myVote: viewerId ? votes.get(viewerId) || null : null,
  };
  if (state.phase === 'reveal') {
    const tally = {};
    for (const t of votes.values()) tally[t] = (tally[t] || 0) + 1;
    info.tally = tally;
    if (state.ownerShown) info.owner = { id: ownerId, name: owner.name };
  }
  return info;
}

function viewFor(viewerId, isHost) {
  const view = {
    phase: state.phase,
    players: publicPlayers(),
    me: viewerId,
    host: isHost,
  };
  if (state.phase === 'voting' || state.phase === 'reveal') view.current = currentWordInfo(viewerId);
  if (state.phase === 'reveal' || state.phase === 'final') {
    const sc = scores();
    const upTo = state.phase === 'final' ? state.order.length : state.idx + (state.ownerShown ? 1 : 0);
    const partial = new Map([...state.players.keys()].map((id) => [id, { points: 0, correct: 0, fooled: 0 }]));
    state.order.slice(0, upTo).forEach((ownerId, i) => {
      for (const [voter, target] of state.votes[i] || []) {
        if (target === ownerId) { partial.get(voter).points++; partial.get(voter).correct++; }
        else { partial.get(ownerId).points++; partial.get(ownerId).fooled++; }
      }
    });
    const use = state.phase === 'final' ? sc : partial;
    view.leaderboard = [...state.players.values()]
      .map((p) => ({ id: p.id, name: p.name, ...use.get(p.id) }))
      .sort((a, b) => b.points - a.points || a.name.localeCompare(b.name));
  }
  if (state.phase === 'final') {
    view.recap = state.order.map((ownerId, i) => {
      const owner = state.players.get(ownerId);
      return { word: owner.word, owner: owner.name, correct: [...(state.votes[i] || [])].filter(([, t]) => t === ownerId).length };
    });
  }
  if (!isHost && viewerId) view.myWord = state.players.get(viewerId)?.word || '';
  return view;
}

function broadcast() {
  for (const [sid, sock] of io.sockets.sockets) {
    sock.emit('state', viewFor(sock.data.playerId || null, !!sock.data.isHost));
  }
}

function reset() {
  state.phase = 'lobby';
  state.order = [];
  state.idx = 0;
  state.ownerShown = false;
  state.votes = [];
  state.players.clear();
}

io.on('connection', (socket) => {
  const hostOnly = (fn) => (...args) => {
    if (!socket.data.isHost) return;
    fn(...args);
    broadcast();
  };

  socket.on('host:login', (key, ack) => {
    const ok = typeof key === 'string' && key === HOST_KEY;
    socket.data.isHost = ok;
    if (typeof ack === 'function') ack(ok);
    socket.emit('state', viewFor(null, ok));
  });

  socket.on('player:join', ({ name, word, token } = {}, ack = () => {}) => {
    name = clean(name, 24);
    word = clean(word, 40);
    if (!name) return ack({ error: 'Nom requis.' });
    const existing = [...state.players.values()].find((p) => p.name.toLowerCase() === name.toLowerCase());
    if (existing) {
      if (!token || token !== existing.token) return ack({ error: 'Ce nom est déjà pris.' });
      if (word && state.phase === 'lobby') existing.word = word;
      existing.sockets.add(socket.id);
      socket.data.playerId = existing.id;
      ack({ id: existing.id, token: existing.token });
      return broadcast();
    }
    if (state.phase !== 'lobby') return ack({ error: 'La partie a déjà commencé.' });
    if (!word) return ack({ error: 'Mot requis.' });
    const p = { id: crypto.randomUUID(), token: crypto.randomUUID(), name, word, sockets: new Set([socket.id]) };
    state.players.set(p.id, p);
    socket.data.playerId = p.id;
    ack({ id: p.id, token: p.token });
    broadcast();
  });

  socket.on('player:resume', ({ name, token } = {}, ack = () => {}) => {
    const p = [...state.players.values()].find((x) => x.token === token && x.name === name);
    if (!p) return ack({ error: 'unknown' });
    p.sockets.add(socket.id);
    socket.data.playerId = p.id;
    ack({ id: p.id, name: p.name, word: p.word });
    broadcast();
  });

  socket.on('player:updateWord', (word) => {
    const p = state.players.get(socket.data.playerId);
    word = clean(word, 40);
    if (p && word && state.phase === 'lobby') { p.word = word; broadcast(); }
  });

  socket.on('player:vote', (targetId) => {
    const me = socket.data.playerId;
    if (state.phase !== 'voting' || !me || !state.players.has(targetId)) return;
    if (state.order[state.idx] === me || targetId === me) return;
    state.votes[state.idx].set(me, targetId);
    broadcast();
  });

  socket.on('host:start', hostOnly(() => {
    const ready = [...state.players.values()].filter((p) => p.word);
    if (state.phase !== 'lobby' || ready.length < 2) return;
    state.order = shuffle(ready.map((p) => p.id));
    state.votes = state.order.map(() => new Map());
    state.idx = 0;
    state.phase = 'voting';
  }));

  socket.on('host:kick', hostOnly((id) => {
    if (state.phase === 'lobby') state.players.delete(id);
  }));

  socket.on('host:next', hostOnly(() => {
    if (state.phase === 'voting') {
      if (state.idx < state.order.length - 1) state.idx++;
      else { state.phase = 'reveal'; state.idx = 0; state.ownerShown = false; }
    } else if (state.phase === 'reveal') {
      if (!state.ownerShown) state.ownerShown = true;
      else if (state.idx < state.order.length - 1) { state.idx++; state.ownerShown = false; }
      else state.phase = 'final';
    }
  }));

  socket.on('host:prev', hostOnly(() => {
    if (state.phase === 'voting' && state.idx > 0) state.idx--;
  }));

  socket.on('host:reset', hostOnly(reset));

  socket.on('disconnect', () => {
    const p = state.players.get(socket.data.playerId);
    if (p) { p.sockets.delete(socket.id); broadcast(); }
  });
});

server.listen(PORT, () => console.log(`GiftGuess sur http://localhost:${PORT} (clé animateur: ${HOST_KEY})`));
