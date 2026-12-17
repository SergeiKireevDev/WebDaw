import { useId } from 'react';

/** The app's mark (the same drawing as favicon.svg), for headers and the sign-in page. */
export function BrandMark({ size = 26 }: { size?: number }) {
  const id = useId().replace(/:/g, '');
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden style={{ flex: 'none', display: 'block' }}>
      <defs>
        <linearGradient id={`${id}bg`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#5b3ff0" /><stop offset=".55" stopColor="#9a4cf5" /><stop offset="1" stopColor="#f0569e" />
        </linearGradient>
        <linearGradient id={`${id}sh`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#fff" stopOpacity=".2" /><stop offset=".55" stopColor="#fff" stopOpacity="0" />
        </linearGradient>
      </defs>
      <rect width="16" height="16" rx="3.5" fill={`url(#${id}bg)`} />
      <rect width="16" height="16" rx="3.5" fill={`url(#${id}sh)`} />
      <g fill="#fff">
        <rect x="3" y="6" width="2" height="4" rx=".75" />
        <rect x="7" y="3" width="2" height="10" rx=".75" />
        <rect x="11" y="5" width="2" height="6" rx=".75" />
      </g>
    </svg>
  );
}
