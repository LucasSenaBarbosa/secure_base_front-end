import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useCallback, useState } from 'react';

/** Painel lateral minimizado em cada tela (fica salvo no navegador). */
export function useDockMin(page: string) {
  const key = `securebase.dock-min.${page}`;
  const [min, setMin] = useState(() => {
    try {
      return localStorage.getItem(key) === '1';
    } catch {
      return false;
    }
  });
  const toggle = useCallback(() => {
    setMin((was) => {
      const next = !was;
      try {
        localStorage.setItem(key, next ? '1' : '0');
      } catch {
        /* sem armazenamento: vale só nesta visita */
      }
      return next;
    });
  }, [key]);
  return [min, toggle] as const;
}

/** Alça na divisa entre a cena e o painel da direita: minimiza ou mostra o painel. */
export function DockToggle({ min, onToggle }: { min: boolean; onToggle: () => void }) {
  const label = min ? 'Mostrar painel' : 'Minimizar painel';
  return (
    <button type="button" className="dock-toggle" onClick={onToggle} aria-expanded={!min} aria-label={label} title={label}>
      {min ? <ChevronLeft size={15} /> : <ChevronRight size={15} />}
    </button>
  );
}
