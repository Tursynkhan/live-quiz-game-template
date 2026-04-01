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