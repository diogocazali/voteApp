const express = require('express');
const http = require('http');
const path = require('path');
const fs = require('fs');
const { networkInterfaces } = require('os');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

const DATA_DIR = path.join(__dirname, 'data');
const STATE_FILE = path.join(DATA_DIR, 'session.json');
const PORT = process.env.PORT || 3010;

app.use(express.static(__dirname));

function ensureDataFile() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }

  if (!fs.existsSync(STATE_FILE)) {
    fs.writeFileSync(
      STATE_FILE,
      JSON.stringify(defaultState(), null, 2),
      'utf8'
    );
  }
}

function defaultState() {
  return {
    task: '',
    leader: '',
    roundActive: false,
    revealed: false,
    participants: []
  };
}

function normalizeState(raw) {
  const base = defaultState();
  const state = typeof raw === 'object' && raw ? raw : base;

  return {
    task: String(state.task || '').slice(0, 200),
    leader: String(state.leader || '').slice(0, 60),
    roundActive: Boolean(state.roundActive),
    revealed: Boolean(state.revealed),
    participants: Array.isArray(state.participants)
      ? state.participants
          .map((p) => ({
            name: String((p && p.name) || '').trim().slice(0, 60),
            voted: Boolean(p && p.voted),
            hours: Number.isFinite(Number(p && p.hours)) ? Math.round(Number(p.hours) * 10) / 10 : null
          }))
          .filter((p) => p.name)
      : []
  };
}

function loadState() {
  ensureDataFile();
  try {
    const raw = fs.readFileSync(STATE_FILE, 'utf8');
    return normalizeState(JSON.parse(raw));
  } catch {
    return defaultState();
  }
}

let session = loadState();

function saveState() {
  fs.writeFileSync(STATE_FILE, JSON.stringify(session, null, 2), 'utf8');
}

function getPublicState() {
  return {
    task: session.task,
    leader: session.leader,
    roundActive: session.roundActive,
    revealed: session.revealed,
    participants: session.participants.map((p) => ({
      name: p.name,
      voted: p.voted,
      hours: session.revealed ? p.hours : null
    }))
  };
}

function allVoted() {
  return session.participants.length > 0 && session.participants.every((p) => p.voted);
}

function emitState() {
  io.emit('state', {
    ...getPublicState(),
    allVoted: allVoted()
  });
}

function sanitizeName(name) {
  return String(name || '').trim().replace(/\s+/g, ' ').slice(0, 60);
}

io.on('connection', (socket) => {
  socket.data.userName = '';

  socket.emit('state', {
    ...getPublicState(),
    allVoted: allVoted()
  });

  socket.on('join', ({ name }) => {
    const userName = sanitizeName(name);
    if (!userName) {
      socket.emit('errorMessage', 'Informe um nome valido.');
      return;
    }

    socket.data.userName = userName;

    let participant = session.participants.find((p) => p.name.toLowerCase() === userName.toLowerCase());
    if (!participant) {
      participant = { name: userName, voted: false, hours: null };
      session.participants.push(participant);
    }

    if (!session.leader) {
      session.leader = participant.name;
    }

    saveState();
    emitState();
  });

  socket.on('setTask', ({ task }) => {
    const isLeader = socket.data.userName && socket.data.userName === session.leader;
    if (!isLeader) return;

    session.task = String(task || '').slice(0, 200);
    saveState();
    emitState();
  });

  socket.on('startRound', () => {
    const isLeader = socket.data.userName && socket.data.userName === session.leader;
    if (!isLeader) return;
    if (session.participants.length < 2) {
      socket.emit('errorMessage', 'Adicione pelo menos 2 participantes.');
      return;
    }

    session.roundActive = true;
    session.revealed = false;
    session.participants.forEach((p) => {
      p.voted = false;
      p.hours = null;
    });

    saveState();
    emitState();
  });

  socket.on('vote', ({ hours }) => {
    const userName = socket.data.userName;
    if (!userName || !session.roundActive || session.revealed) return;

    const parsed = parseFloat(hours);
    if (Number.isNaN(parsed) || parsed <= 0 || parsed > 9999) {
      socket.emit('errorMessage', 'Informe uma estimativa valida em horas.');
      return;
    }

    const participant = session.participants.find((p) => p.name === userName);
    if (!participant) {
      socket.emit('errorMessage', 'Voce nao esta na sessao.');
      return;
    }

    participant.hours = Math.round(parsed * 10) / 10;
    participant.voted = true;

    saveState();
    emitState();
  });

  socket.on('reveal', () => {
    const isLeader = socket.data.userName && socket.data.userName === session.leader;
    if (!isLeader || !session.roundActive) return;

    if (!allVoted()) {
      socket.emit('errorMessage', 'So e possivel revelar quando todos votarem.');
      return;
    }

    session.revealed = true;
    saveState();
    emitState();
  });

  socket.on('newRound', () => {
    const isLeader = socket.data.userName && socket.data.userName === session.leader;
    if (!isLeader) return;

    session.roundActive = true;
    session.revealed = false;
    session.participants.forEach((p) => {
      p.voted = false;
      p.hours = null;
    });

    saveState();
    emitState();
  });

  socket.on('resetAll', () => {
    const isLeader = socket.data.userName && socket.data.userName === session.leader;
    if (!isLeader) return;

    session = defaultState();
    saveState();
    emitState();
  });
});

function getLocalIP() {
  const nets = networkInterfaces();
  for (const iface of Object.values(nets)) {
    for (const net of iface || []) {
      if (net.family === 'IPv4' && !net.internal) return net.address;
    }
  }
  return 'localhost';
}

server.listen(PORT, '0.0.0.0', () => {
  console.log('Servidor iniciado');
  console.log(`Local: http://localhost:${PORT}`);
  console.log(`Rede:  http://${getLocalIP()}:${PORT}`);
});
