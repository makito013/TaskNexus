// frontend/src/hooks/useRoute.test.js
// Covers the minimal pushState/popstate router (ADR-4,
// .planning/phases/05-tarefas-board-jira/05-ARQUITETO.md seção 4.1): initial
// path reflects window.location, navigate() updates both the returned path
// and browser history, and a manual `popstate` (browser back button) updates
// the path without navigate() being called.

import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useRoute } from './useRoute.js';

describe('useRoute — initial state', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it('reflects window.location.pathname on mount', () => {
    window.history.pushState({}, '', '/tarefas');
    const { result } = renderHook(() => useRoute());
    const [path] = result.current;
    expect(path).toBe('/tarefas');
  });
});

describe('useRoute — navigate', () => {
  beforeEach(() => { window.history.pushState({}, '', '/'); });
  afterEach(() => { vi.restoreAllMocks(); });

  it('updates the returned path and calls window.history.pushState', () => {
    const pushStateSpy = vi.spyOn(window.history, 'pushState');
    const { result } = renderHook(() => useRoute());

    act(() => { result.current[1]('/tarefas'); });

    const [path] = result.current;
    expect(path).toBe('/tarefas');
    expect(pushStateSpy).toHaveBeenCalledWith({}, '', '/tarefas');
    expect(window.location.pathname).toBe('/tarefas');
  });
});

describe('useRoute — popstate (browser back/forward)', () => {
  beforeEach(() => { window.history.pushState({}, '', '/'); });
  afterEach(() => { vi.restoreAllMocks(); });

  it('updates the path when a popstate event fires, without calling navigate', () => {
    const { result } = renderHook(() => useRoute());

    act(() => { result.current[1]('/tarefas'); });
    expect(result.current[0]).toBe('/tarefas');

    // Simulate the browser back button: history moves back to '/' and fires
    // popstate WITHOUT any navigate() call from app code.
    window.history.pushState({}, '', '/');
    act(() => {
      window.dispatchEvent(new PopStateEvent('popstate'));
    });

    const [path] = result.current;
    expect(path).toBe('/');
  });
});

describe('useRoute — replace', () => {
  beforeEach(() => { window.history.pushState({}, '', '/'); });
  afterEach(() => { vi.restoreAllMocks(); });

  it('updates the returned path with replaceState and without a new history entry', () => {
    const pushStateSpy = vi.spyOn(window.history, 'pushState');
    const replaceStateSpy = vi.spyOn(window.history, 'replaceState');
    const { result } = renderHook(() => useRoute());

    act(() => { result.current[2]('/tasks'); });

    expect(result.current[0]).toBe('/tasks');
    expect(replaceStateSpy).toHaveBeenCalledWith({}, '', '/tasks');
    expect(pushStateSpy).not.toHaveBeenCalled();
    expect(window.location.pathname).toBe('/tasks');
  });
});

describe('useRoute — search (query string)', () => {
  beforeEach(() => { window.history.pushState({}, '', '/'); });
  afterEach(() => { vi.restoreAllMocks(); });

  it('reads window.location.search on mount', () => {
    window.history.pushState({}, '', '/projects/chats?state=running');
    const { result } = renderHook(() => useRoute());
    expect(result.current[0]).toBe('/projects/chats');
    expect(result.current[3]).toBe('?state=running');
  });

  it('keeps only the pathname in path when navigating to a path with a query', () => {
    const { result } = renderHook(() => useRoute());
    act(() => { result.current[1]('/projects/chats?state=running'); });
    expect(result.current[0]).toBe('/projects/chats');
    expect(result.current[3]).toBe('?state=running');
    expect(window.location.pathname + window.location.search).toBe('/projects/chats?state=running');
  });

  it('clears search when the next navigation has no query', () => {
    const { result } = renderHook(() => useRoute());
    act(() => { result.current[1]('/projects/chats?q=pix'); });
    act(() => { result.current[1]('/projects'); });
    expect(result.current[0]).toBe('/projects');
    expect(result.current[3]).toBe('');
  });

  it('replace swaps the history entry and updates search', () => {
    const { result } = renderHook(() => useRoute());
    act(() => { result.current[1]('/projects/chats'); });
    const before = window.history.length;
    act(() => { result.current[2]('/projects/chats?q=pix'); });
    expect(window.history.length).toBe(before);
    expect(result.current[0]).toBe('/projects/chats');
    expect(result.current[3]).toBe('?q=pix');
  });

  it('updates search on popstate', () => {
    const { result } = renderHook(() => useRoute());
    act(() => { result.current[1]('/projects/chats?q=pix'); });
    window.history.pushState({}, '', '/projects/chats?state=running');
    act(() => { window.dispatchEvent(new PopStateEvent('popstate')); });
    expect(result.current[3]).toBe('?state=running');
  });

  it('ignores a hash fragment', () => {
    const { result } = renderHook(() => useRoute());
    act(() => { result.current[1]('/projects/chats?q=pix#top'); });
    expect(result.current[0]).toBe('/projects/chats');
    expect(result.current[3]).toBe('?q=pix');
  });
});

describe('useRoute — blockPop option (card 412)', () => {
  beforeEach(() => { window.history.replaceState({}, '', '/'); });
  afterEach(() => { vi.restoreAllMocks(); });

  it('keeps the screen and puts the address back when blockPop answers true', () => {
    const blockPop = vi.fn(() => true);
    const { result } = renderHook(() => useRoute({ blockPop }));
    act(() => { result.current[1]('/automations/7?x=1'); });
    const pushStateSpy = vi.spyOn(window.history, 'pushState');

    window.history.replaceState({}, '', '/automations');
    act(() => { window.dispatchEvent(new PopStateEvent('popstate')); });

    expect(blockPop).toHaveBeenCalledWith({ pathname: '/automations', search: '' });
    expect(result.current[0]).toBe('/automations/7');
    expect(result.current[3]).toBe('?x=1');
    expect(pushStateSpy).toHaveBeenCalledWith({}, '', '/automations/7?x=1');
    expect(window.location.pathname).toBe('/automations/7');
  });

  it('follows the popstate when blockPop answers false, and reads the latest callback', () => {
    let blocking = true;
    const { result, rerender } = renderHook(({ block }) => useRoute({ blockPop: block }), { initialProps: { block: () => blocking } });
    act(() => { result.current[1]('/b'); });
    blocking = false;
    rerender({ block: () => false });
    window.history.replaceState({}, '', '/a');
    act(() => { window.dispatchEvent(new PopStateEvent('popstate')); });
    expect(result.current[0]).toBe('/a');
  });

  it('without the option a popstate is followed as before', () => {
    const pushStateSpy = vi.spyOn(window.history, 'pushState');
    const { result } = renderHook(() => useRoute());
    window.history.replaceState({}, '', '/elsewhere');
    act(() => { window.dispatchEvent(new PopStateEvent('popstate')); });
    expect(result.current[0]).toBe('/elsewhere');
    expect(pushStateSpy).not.toHaveBeenCalled();
  });
});
