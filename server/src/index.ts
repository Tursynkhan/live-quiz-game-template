import { WebSocketServer, WebSocket } from 'ws';
import type {
  Player,
  Game,
  User,
  WSMessage,
  RegData,
  CreateGameData,
  JoinGameData,
  StartGameData,
  AnswerData,
} from './types';

const PORT = process.env.PORT ? parseInt(process.env.PORT) : 3000;
const BASE_POINTS = 1000;

const wss = new WebSocketServer({ port: PORT });

const users = new Map<string, User>(); 
const games = new Map<string, Game>();
const gamesByCode = new Map<string, string>(); 
const wsToUser = new Map<WebSocket, string>(); 

let userIdCounter = 1;
let gameIdCounter = 1;

function send(ws: WebSocket, type: string, data: unknown): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ type, data, id: 0 }));
  }
}

function broadcast(wsList: (WebSocket | undefined)[], type: string, data: unknown): void {
  for (const ws of wsList) {
    if (ws) send(ws, type, data);
  }
}

function generateCode(): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  let code = '';
  for (let i = 0; i < 6; i++) {
    code += chars[Math.floor(Math.random() * chars.length)];
  }
  return code;
}

function getUserByWs(ws: WebSocket): User | undefined {
  const id = wsToUser.get(ws);
  if (!id) return undefined;
  for (const user of users.values()) {
    if (user.index === id) return user;
  }
  return undefined;
}

function getAllWsInGame(game: Game): (WebSocket | undefined)[] {
  const hostUser = [...users.values()].find((u) => u.index === game.hostId);
  return [hostUser?.ws, ...game.players.map((p) => p.ws)];
}

function broadcastUpdatePlayers(game: Game): void {
  const data = game.players.map((p) => ({ name: p.name, index: p.index, score: p.score }));
  broadcast(getAllWsInGame(game), 'update_players', data);
}

function broadcastQuestion(game: Game): void {
  const q = game.questions[game.currentQuestion];
  const data = {
    questionNumber: game.currentQuestion + 1,
    totalQuestions: game.questions.length,
    text: q.text,
    options: q.options,
    timeLimitSec: q.timeLimitSec,
  };
  broadcast(getAllWsInGame(game), 'question', data);
}

function handleReg(ws: WebSocket, data: RegData): void {
  const { name, password } = data;

  let existing = users.get(name);
  if (existing) {
    if (existing.password !== password) {
      send(ws, 'reg', { name, index: '', error: true, errorText: 'Wrong password' });
      return;
    }

    existing.ws = ws;
    wsToUser.set(ws, existing.index);
    send(ws, 'reg', { name: existing.name, index: existing.index, error: false, errorText: '' });
    return;
  }

  const index = String(userIdCounter++);
  const user: User = { name, password, index, ws };
  users.set(name, user);
  wsToUser.set(ws, index);

  send(ws, 'reg', { name, index, error: false, errorText: '' });
}

function handleCreateGame(ws: WebSocket, data: CreateGameData): void {
  const user = getUserByWs(ws);
  if (!user) {
    send(ws, 'error', { message: 'Not registered' });
    return;
  }

  const gameId = String(gameIdCounter++);
  let code = generateCode();
  while (gamesByCode.has(code)) code = generateCode();

  const game: Game = {
    id: gameId,
    code,
    hostId: user.index,
    questions: data.questions,
    players: [],
    currentQuestion: -1,
    status: 'waiting',
    playerAnswers: new Map(),
  };

  games.set(gameId, game);
  gamesByCode.set(code, gameId);

  send(ws, 'game_created', { gameId, code });
}

function handleJoinGame(ws: WebSocket, data: JoinGameData): void {
  const user = getUserByWs(ws);
  if (!user) {
    send(ws, 'error', { message: 'Not registered' });
    return;
  }

  const gameId = gamesByCode.get(data.code.toUpperCase());
  if (!gameId) {
    send(ws, 'error', { message: 'Game not found' });
    return;
  }

  const game = games.get(gameId);
  if (!game) {
    send(ws, 'error', { message: 'Game not found' });
    return;
  }

  if (game.status !== 'waiting') {
    send(ws, 'error', { message: 'Game already started' });
    return;
  }

  if (game.players.some((p) => p.index === user.index)) {
    send(ws, 'game_joined', { gameId });
    return;
  }

  const player: Player = { name: user.name, index: user.index, score: 0, ws, hasAnswered: false };
  game.players.push(player);

  send(ws, 'game_joined', { gameId });

  broadcast(getAllWsInGame(game), 'player_joined', {
    playerName: user.name,
    playerCount: game.players.length,
  });

  broadcastUpdatePlayers(game);
}

function endQuestion(game: Game): void {
  if (game.questionTimer) {
    clearTimeout(game.questionTimer);
    game.questionTimer = undefined;
  }

  const qId = game.currentQuestion;
  const q = game.questions[qId];
  const now = Date.now();
  const startTime = game.questionStartTime ?? now;

  const playerResults = game.players.map((p) => {
    const answer = game.playerAnswers.get(p.index);
    let correct = false;
    let pointsEarned = 0;

    if (answer !== undefined) {
      correct = answer.answerIndex === q.correctIndex;
      if (correct) {
        const elapsed = (answer.timestamp - startTime) / 1000;
        const timeRemaining = Math.max(0, q.timeLimitSec - elapsed);
        pointsEarned = Math.round(BASE_POINTS * (timeRemaining / q.timeLimitSec));
        p.score += pointsEarned;
      }
    }

    return {
      name: p.name,
      answered: answer !== undefined,
      correct,
      pointsEarned,
      totalScore: p.score,
    };
  });

  broadcast(getAllWsInGame(game), 'question_result', {
    questionIndex: qId,
    correctIndex: q.correctIndex,
    playerResults,
  });

  game.playerAnswers.clear();
  for (const p of game.players) {
    p.hasAnswered = false;
  }

  const nextIdx = game.currentQuestion + 1;
  if (nextIdx < game.questions.length) {
    game.currentQuestion = nextIdx;
    startQuestion(game);
  } else {
    game.status = 'finished';
    const sorted = [...game.players].sort((a, b) => b.score - a.score);
    const scoreboard = sorted.map((p, i) => ({ name: p.name, score: p.score, rank: i + 1 }));
    broadcast(getAllWsInGame(game), 'game_finished', { scoreboard });
  }
}

function startQuestion(game: Game): void {
  game.questionStartTime = Date.now();
  broadcastQuestion(game);

  const q = game.questions[game.currentQuestion];
  game.questionTimer = setTimeout(() => endQuestion(game), q.timeLimitSec * 1000);
}

function handleStartGame(ws: WebSocket, data: StartGameData): void {
  const user = getUserByWs(ws);
  if (!user) {
    send(ws, 'error', { message: 'Not registered' });
    return;
  }

  const game = games.get(data.gameId);
  if (!game) {
    send(ws, 'error', { message: 'Game not found' });
    return;
  }

  if (game.hostId !== user.index) {
    send(ws, 'error', { message: 'Only the host can start the game' });
    return;
  }

  if (game.status !== 'waiting') {
    send(ws, 'error', { message: 'Game already started' });
    return;
  }

  if (game.players.length === 0) {
    send(ws, 'error', { message: 'No players in game' });
    return;
  }

  game.status = 'in_progress';
  game.currentQuestion = 0;
  startQuestion(game);
}

function handleAnswer(ws: WebSocket, data: AnswerData): void {
  const user = getUserByWs(ws);
  if (!user) return;

  const game = games.get(data.gameId);
  if (!game || game.status !== 'in_progress') return;
  if (data.questionIndex !== game.currentQuestion) return;

  const player = game.players.find((p) => p.index === user.index);
  if (!player || player.hasAnswered) return;

  player.hasAnswered = true;
  game.playerAnswers.set(user.index, { answerIndex: data.answerIndex, timestamp: Date.now() });

  send(ws, 'answer_accepted', { questionIndex: data.questionIndex });

  const allAnswered = game.players.every((p) => p.hasAnswered);
  if (allAnswered) endQuestion(game);
}

function handleDisconnect(ws: WebSocket): void {
  const user = getUserByWs(ws);
  if (!user) return;

  wsToUser.delete(ws);
  user.ws = undefined;

  for (const game of games.values()) {
    const idx = game.players.findIndex((p) => p.index === user.index);
    if (idx !== -1) {
      game.players.splice(idx, 1);
      if (game.status === 'waiting') {
        broadcastUpdatePlayers(game);
      }
      break;
    }
  }
}

wss.on('connection', (ws) => {
  console.log('New client connected');

  ws.on('message', (raw) => {
    let msg: WSMessage;
    try {
      msg = JSON.parse(raw.toString()) as WSMessage;
      if (typeof msg.data === 'string') {
        msg.data = JSON.parse(msg.data);
      }
    } catch {
      console.error('Invalid message format');
      return;
    }

    switch (msg.type) {
      case 'reg':
        handleReg(ws, msg.data as RegData);
        break;
      case 'create_game':
        handleCreateGame(ws, msg.data as CreateGameData);
        break;
      case 'join_game':
        handleJoinGame(ws, msg.data as JoinGameData);
        break;
      case 'start_game':
        handleStartGame(ws, msg.data as StartGameData);
        break;
      case 'answer':
        handleAnswer(ws, msg.data as AnswerData);
        break;
      default:
        console.warn(`Unknown message type: ${msg.type}`);
    }
  });

  ws.on('close', () => {
    console.log('Client disconnected');
    handleDisconnect(ws);
  });

  ws.on('error', (err) => {
    console.error('WebSocket error:', err);
  });
});

console.log(`WebSocket server running on port ${PORT}`);