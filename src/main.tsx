import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import './arcade.css';
import { playSound, unlockAudio } from './arcadeAudio';
import App from './App';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <div onClickCapture={(event) => {
      unlockAudio();
      if (event.target instanceof Element && event.target.closest('button:not(.sound-toggle)')) playSound('tap');
    }}><App /></div>
  </StrictMode>
);
