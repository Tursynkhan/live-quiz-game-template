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