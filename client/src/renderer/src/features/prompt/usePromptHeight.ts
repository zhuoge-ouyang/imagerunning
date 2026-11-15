import { useEffect, useState } from 'react';

export const MIN_PROMPT_HEIGHT = 106;
const DEFAULT_PROMPT_HEIGHT = 260;
const HEIGHT_KEY = 'garment-studio.prompt-height';

function viewportLimit() {
  return Math.max(MIN_PROMPT_HEIGHT, Math.floor(window.innerHeight * 0.6));
}

export function usePromptHeight() {
  const [preferred, setPreferred] = useState(() => {
    const saved = Number(window.localStorage.getItem(HEIGHT_KEY));
    return Number.isFinite(saved) && saved >= MIN_PROMPT_HEIGHT ? saved : DEFAULT_PROMPT_HEIGHT;
  });
  const [maxHeight, setMaxHeight] = useState(viewportLimit);

  useEffect(() => {
    const sync = () => setMaxHeight(viewportLimit());
    window.addEventListener('resize', sync);
    return () => window.removeEventListener('resize', sync);
  }, []);

  return {
    height: Math.min(preferred, maxHeight),
    maxHeight,
    resize(height: number) {
      const next = Math.round(Math.max(MIN_PROMPT_HEIGHT, Math.min(maxHeight, height)));
      setPreferred(next);
      window.localStorage.setItem(HEIGHT_KEY, String(next));
    },
  };
}
