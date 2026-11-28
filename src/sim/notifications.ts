/**
 * Avisos ao usuário: chuva (notificação do navegador + evento para o toast in-app) e a
 * central de notificações do sino, alimentada pelo firmware.
 */
import { create } from 'zustand';
import type { NoticeLevel } from './types';

export interface RainEvent {
  pct: number;
  at: number;
}

type Listener = (e: RainEvent) => void;
const listeners = new Set<Listener>();

export function onRainEvent(cb: Listener): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

export function emitRainEvent(pct: number) {
  const event: RainEvent = { pct, at: Date.now() };
  listeners.forEach((cb) => cb(event));
}

export function notificationsSupported(): boolean {
  return typeof window !== 'undefined' && 'Notification' in window;
}

export function notificationPermission(): NotificationPermission {
  return notificationsSupported() ? Notification.permission : 'denied';
}

export async function requestRainNotifications(): Promise<NotificationPermission> {
  if (!notificationsSupported()) return 'denied';
  if (Notification.permission !== 'default') return Notification.permission;
  try {
    return await Notification.requestPermission();
  } catch {
    return 'denied';
  }
}

export function sendRainNotification(pct: number) {
  if (!notificationsSupported() || Notification.permission !== 'granted') return;
  try {
    const n = new Notification('🌧️ Chuva na SecureBase', {
      body: `Sensor de vapor em ${pct}% · a janela está fechando automaticamente.`,
      tag: 'ks5009-rain',
    });
    n.onclick = () => window.focus();
  } catch {
    /* Safari/iOS sem PWA instalada pode recusar — o toast in-app já cobre o aviso. */
  }
}

/** Central de notificações (sino do cabeçalho): eventos da casa gerados pelo firmware. */
export interface Notice {
  id: number;
  at: number;
  level: NoticeLevel;
  title: string;
  body?: string;
  read: boolean;
}

interface NoticeState {
  items: Notice[];
  markAllRead(): void;
  clear(): void;
}

const MAX_NOTICES = 50;
/** O mesmo aviso repetido em poucos segundos (ex.: PIR oscilando) vira um só. */
const REPEAT_MS = 8000;
let noticeId = 0;

export const useNotices = create<NoticeState>()((set) => ({
  items: [],
  markAllRead: () => set((s) => (s.items.some((n) => !n.read) ? { items: s.items.map((n) => (n.read ? n : { ...n, read: true })) } : s)),
  clear: () => set({ items: [] }),
}));

export function pushNotice(level: NoticeLevel, title: string, body?: string) {
  const at = Date.now();
  const { items } = useNotices.getState();
  if (items.some((n) => n.title === title && n.body === body && at - n.at < REPEAT_MS)) return;
  const notice: Notice = { id: ++noticeId, at, level, title, body, read: false };
  useNotices.setState({ items: [notice, ...items].slice(0, MAX_NOTICES) });
  // Só os alertas viram notificação do sistema, para não encher o celular de avisos.
  if (level === 'alert') sendBrowserNotification(title, body);
}

function sendBrowserNotification(title: string, body?: string) {
  if (!notificationsSupported() || Notification.permission !== 'granted') return;
  try {
    const n = new Notification(`SecureBase · ${title}`, { body, tag: `securebase-${title}` });
    n.onclick = () => window.focus();
  } catch {
    /* Navegador recusou (ex.: iOS sem PWA); o aviso continua no sino. */
  }
}
