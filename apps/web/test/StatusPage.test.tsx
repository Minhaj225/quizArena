import { configureStore } from '@reduxjs/toolkit';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Provider } from 'react-redux';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { StatusPage } from '../src/pages/StatusPage';
import { connectionReducer, type ConnectionState } from '../src/store/connectionSlice';

afterEach(cleanup);

function renderWith(state: Partial<ConnectionState>) {
  const initial = connectionReducer(undefined, { type: 'init' });
  const store = configureStore({
    reducer: { connection: connectionReducer },
    preloadedState: { connection: { ...initial, ...state } },
  });
  const dispatch = vi.spyOn(store, 'dispatch');
  render(
    <Provider store={store}>
      <StatusPage />
    </Provider>,
  );
  return { dispatch };
}

describe('StatusPage', () => {
  it('shows status, instance and round-trip time', () => {
    renderWith({ status: 'connected', instance: 'server-2', rttMs: 42 });
    expect(screen.getByText('Connected')).toBeTruthy();
    expect(screen.getByText('server-2')).toBeTruthy();
    expect(screen.getByText('42 ms')).toBeTruthy();
  });

  it('announces reconnecting', () => {
    renderWith({ status: 'reconnecting' });
    expect(screen.getByRole('status').textContent).toBe('Reconnecting…');
  });

  it('asks to refresh after a protocol mismatch', () => {
    renderWith({ status: 'error', lastError: 'PROTOCOL_MISMATCH' });
    expect(screen.getByRole('status').textContent).toBe('A new version is available — refresh');
  });

  it('connects when opened', () => {
    const { dispatch } = renderWith({ status: 'idle' });
    expect(dispatch).toHaveBeenCalledWith({
      type: 'connection/connectRequested',
      payload: 'play',
    });
  });

  it('requests a connection when Reconnect is pressed', () => {
    const { dispatch } = renderWith({ status: 'idle' });
    dispatch.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Reconnect' }));
    expect(dispatch).toHaveBeenCalledWith({
      type: 'connection/connectRequested',
      payload: 'play',
    });
  });
});
