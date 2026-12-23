import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';

/** Still readable from the back of a classroom. Longer texts have to be scrolled. */
const MIN_PX = 20;

function fit(element: HTMLElement): void {
  element.style.fontSize = '';
  let size = parseFloat(getComputedStyle(element).fontSize);
  while (document.documentElement.scrollHeight > window.innerHeight && size > MIN_PX) {
    size = Math.max(MIN_PX, size * 0.95);
    element.style.fontSize = `${size}px`;
  }
}

/** Fills the screen, with text that gets smaller until the page needs no scrolling. */
export function FitText({ className, children }: { className: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);

  // After every render, because any change of the content can change its height.
  useLayoutEffect(() => {
    if (ref.current) fit(ref.current);
  });
  useEffect(() => {
    const onResize = () => ref.current && fit(ref.current);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  return (
    <div ref={ref} data-fit="" className={`flex flex-1 flex-col ${className}`}>
      {children}
    </div>
  );
}
