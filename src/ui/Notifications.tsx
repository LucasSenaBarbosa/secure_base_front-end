import { AlertTriangle, Bell, BellOff, CheckCircle2, Info, ShieldAlert } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import {
  notificationPermission, notificationsSupported, requestRainNotifications, useNotices, type Notice,
} from '../sim/notifications';

const ICON: Record<Notice['level'], typeof Bell> = { alert: ShieldAlert, warn: AlertTriangle, info: Info, ok: CheckCircle2 };

const when = (at: number, now: number) => {
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 10) return 'agora';
  if (s < 60) return `há ${s} s`;
  if (s < 3600) return `há ${Math.floor(s / 60)} min`;
  return new Date(at).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
};

/** Sino do cabeçalho: lista os avisos da casa e permite ativar as notificações do navegador. */
export function NotificationBell() {
  const items = useNotices((s) => s.items);
  const markAllRead = useNotices((s) => s.markAllRead);
  const clear = useNotices((s) => s.clear);
  const [open, setOpen] = useState(false);
  const [perm, setPerm] = useState<NotificationPermission>(() => notificationPermission());
  const [now, setNow] = useState(() => Date.now());
  const box = useRef<HTMLDivElement>(null);
  const unread = items.filter((n) => !n.read).length;

  useEffect(() => {
    if (!open) return;
    setNow(Date.now());
    const tick = setInterval(() => setNow(Date.now()), 15000);
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    const onDown = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    window.addEventListener('keydown', onKey);
    window.addEventListener('pointerdown', onDown);
    return () => {
      clearInterval(tick);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('pointerdown', onDown);
    };
  }, [open]);

  // Abrir a lista conta como leitura; marca ao fechar para o destaque das novas continuar visível enquanto aberta.
  useEffect(() => {
    if (!open) return;
    return () => markAllRead();
  }, [open, markAllRead]);

  return (
    <div className="notif" ref={box}>
      <button
        className="icon-btn notif-btn"
        onClick={() => setOpen((v) => !v)}
        aria-label={unread ? `Notificações (${unread} novas)` : 'Notificações'}
        aria-expanded={open}
      >
        <Bell size={15} />
        {unread > 0 && <span className="notif-badge">{unread > 9 ? '9+' : unread}</span>}
      </button>
      {open && (
        <div className="notif-panel" role="dialog" aria-label="Notificações">
          <header>
            <b>Notificações</b>
            {items.length > 0 && <button onClick={clear}>Limpar</button>}
          </header>
          {notificationsSupported() && perm !== 'granted' && (
            <div className="notif-perm">
              <BellOff size={13} />
              <span>{perm === 'denied' ? 'Alertas do navegador bloqueados nas configurações do site.' : 'Receba os alertas (gás, cartão negado) também fora da página.'}</span>
              {perm === 'default' && <button onClick={() => requestRainNotifications().then(setPerm)}>Ativar</button>}
            </div>
          )}
          {items.length === 0 ? (
            <p className="notif-empty">Nenhuma notificação. Os avisos da casa (gás, chuva, acesso, campainha, movimento) aparecem aqui.</p>
          ) : (
            <ul>
              {items.map((n) => {
                const Icon = ICON[n.level];
                return (
                  <li key={n.id} className={`notif-item ${n.level}${n.read ? '' : ' new'}`}>
                    <Icon size={15} />
                    <div>
                      <b>{n.title}</b>
                      {n.body && <small>{n.body}</small>}
                    </div>
                    <time dateTime={new Date(n.at).toISOString()}>{when(n.at, now)}</time>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
