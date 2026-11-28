import { beforeEach, describe, expect, it, vi } from 'vitest';
import { pushNotice, useNotices } from './notifications';

describe('central de notificações', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useNotices.getState().clear();
  });

  it('guarda a mais recente primeiro, como não lida', () => {
    pushNotice('info', 'Campainha', 'Tem alguém na porta.');
    vi.advanceTimersByTime(1000);
    pushNotice('alert', 'Vazamento de gás');
    const { items } = useNotices.getState();
    expect(items.map((n) => n.title)).toEqual(['Vazamento de gás', 'Campainha']);
    expect(items.every((n) => !n.read)).toBe(true);
  });

  it('junta o mesmo aviso repetido em poucos segundos', () => {
    pushNotice('info', 'Movimento detectado');
    vi.advanceTimersByTime(3000);
    pushNotice('info', 'Movimento detectado');
    expect(useNotices.getState().items).toHaveLength(1);
    vi.advanceTimersByTime(10_000);
    pushNotice('info', 'Movimento detectado');
    expect(useNotices.getState().items).toHaveLength(2);
  });

  it('marca todas como lidas e limita o histórico', () => {
    for (let i = 0; i < 60; i++) pushNotice('warn', `Aviso ${i}`);
    useNotices.getState().markAllRead();
    const { items } = useNotices.getState();
    expect(items).toHaveLength(50);
    expect(items[0].title).toBe('Aviso 59');
    expect(items.some((n) => !n.read)).toBe(false);
  });
});
