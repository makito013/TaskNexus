// frontend/src/hooks/useRoute.js
// Roteador mínimo caseiro (ADR-4, .planning/phases/05-tarefas-board-jira/05-ARQUITETO.md
// seção 4.1) — pushState/popstate, sem dependência de lib de rota (nenhuma
// instalada no projeto). Suficiente para alternar entre `/` e `/tarefas` em
// App.jsx sem re-render de página inteira nem perder o estado vivo do
// TerminalProvider (as sessões PTY continuam montadas nas duas árvores).
//
// O hook não tem tabela de rotas: devolve o pathname cru, e é App.jsx quem
// decide o que fazer com um caminho desconhecido (cai no AppV2).

import { useState, useEffect, useCallback } from 'react';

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

export function useRoute() {
  const [location, setLocation] = useState(currentLocation);

  useEffect(() => {
    const onPop = () => setLocation(currentLocation());
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const navigate = useCallback((to) => {
    window.history.pushState({}, '', to);
    setLocation(splitTarget(to));
  }, []);

  // Like navigate, but swaps the current history entry instead of adding one
  // (redirects). Additive third element: App.jsx destructures only two.
  const replace = useCallback((to) => {
    window.history.replaceState({}, '', to);
    setLocation(splitTarget(to));
  }, []);

  // The fourth element (the query string) is additive too.
  return [location.pathname, navigate, replace, location.search];
}
