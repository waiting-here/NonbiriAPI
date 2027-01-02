import { createContext, useContext, useLayoutEffect, useState } from 'react';

type Size = readonly [number, number];
// Absolute layer positions use layout pixels. Asset resolution uses the displayed size.
type StageDimensions = { layout: Size; rendered: Size };
export const SizeContext = createContext<StageDimensions | null>(null);
export const windowSize = (): StageDimensions => {
  const size: Size = [innerWidth, innerHeight];
  return { layout: size, rendered: size };
};

export function useStageSize() {
  return useStageDimensions().layout;
}

export function useStageDimensions() {
  const size = useContext(SizeContext);
  const [fallback, setFallback] = useState(windowSize);
  const inStage = size !== null;
  useLayoutEffect(() => {
    if (inStage) return;
    const resize = () => setFallback(windowSize());
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, [inStage]);
  return size ?? fallback;
}
