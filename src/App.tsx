import { useEffect, useRef } from 'react';
import { mountPrototypeScene } from './game/prototypeScene';

export function App() {
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const unmount = mountPrototypeScene(container);
    return () => {
      unmount();
    };
  }, []);

  return (
    <div
      ref={containerRef}
      tabIndex={0}
      onPointerDown={() => window.focus()}
      className="h-screen w-screen overflow-hidden bg-[#242a2e] outline-none"
    />
  );
}

export default App;
