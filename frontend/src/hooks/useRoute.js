// frontend/src/hooks/useRoute.js
// Roteador mínimo caseiro (ADR-4, .planning/phases/05-tarefas-board-jira/05-ARQUITETO.md
// seção 4.1) — pushState/popstate, sem dependência de lib de rota (nenhuma
// instalada no projeto). Suficiente para alternar entre `/` e `/tarefas` em
// App.jsx sem re-render de página inteira nem perder o estado vivo do
// TerminalProvider (as sessões PTY continuam montadas nas duas árvores).
//
// O hook não tem tabela de rotas: devolve o pathname cru, e é App.jsx quem
// decide o que fazer com um caminho desconhecido (cai no AppV2).

import { useState, useEffect, useCallback, useRef } from 'react';

const currentLocation = () => ({
  pathname: window.location.pathname,
  search: window.location.search,
});

// `to` may carry a query string (and a hash, which the router ignores). `path` stays the bare
// pathname, so route tables keep matching; the query is exposed apart as `search` ('' or '?a=b').
function splitTarget(to) {
  const url = new URL(to, window.location.origin);
  return { pathname: url.pathname, search: url.search };
}

// Options of one instance (App.jsx passes none, and nothing changes for it):
//   blockPop(next): called on the browser's back/forward with the location it went to. Returning true keeps the
//   screen where it is: the address that was left is pushed back on top (pushState fires no popstate) and the
//   location does not change. Whoever blocked decides later whether to really go (e.g. history.back()).
export function useRoute({ blockPop = null } = {}) {
  const [location, setLocation] = useState(currentLocation);
  // What the screen shows right now: on a popstate the address already moved, so it cannot be read from window.
  const shownRef = useRef(location);
  const blockPopRef = useRef(blockPop);
  useEffect(() => {
    blockPopRef.current = blockPop;
  }, [blockPop]);

  const show = useCallback((next) => {
    shownRef.current = next;
    setLocation(next);
  }, []);

  useEffect(() => {
    const onPop = () => {
      const next = currentLocation();
      if (blockPopRef.current?.(next)) {
        const shown = shownRef.current;
        window.history.pushState({}, '', shown.pathname + shown.search);
        return;
      }
      show(next);
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [show]);

  // `state` is what the history entry keeps, through a reload and back/forward too.
  const navigate = useCallback((to, state = {}) => {
    window.history.pushState(state, '', to);
    show(splitTarget(to));
  }, [show]);

  // Like navigate, but swaps the current history entry instead of adding one
  // (redirects). Additive third element: App.jsx destructures only two.
  const replace = useCallback((to, state = {}) => {
    window.history.replaceState(state, '', to);
    show(splitTarget(to));
  }, [show]);

  // The fourth element (the query string) is additive too.
  return [location.pathname, navigate, replace, location.search];
}
