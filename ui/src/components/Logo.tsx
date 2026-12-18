import { BrandMark } from './BrandMark';

/** The app's mark (the favicon's waveform tile). */
export function Logo({ size = 26 }: { size?: number }) {
  return <BrandMark size={size} />;
}

/** Where the API reference (Redoc, served at /docs/api/) lives. */
export const API_DOCS_URL = '/docs/api/';
