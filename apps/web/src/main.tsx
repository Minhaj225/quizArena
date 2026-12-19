import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { Provider } from 'react-redux';
import { App } from './App';
import './index.css';
import { store } from './store';
import { connectionActions } from './store/connectionSlice';

const root = document.getElementById('root');
if (!root) throw new Error('Missing #root element');

store.dispatch(connectionActions.connectRequested());
createRoot(root).render(
  <StrictMode>
    <Provider store={store}>
      <App />
    </Provider>
  </StrictMode>,
);
