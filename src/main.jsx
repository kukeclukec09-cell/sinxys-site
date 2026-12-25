import React from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/syne';
import '@fontsource-variable/space-grotesk';
import '@fontsource/dm-mono/400.css';
import '@fontsource/dm-mono/500.css';
import './styles.css';
import './extras.css';
import Root from './Root.jsx';

createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <Root />
  </React.StrictMode>,
);
