import type { ParamSpec } from './types';

/** A parameter shown on a logarithmic scale (frequencies, times spanning decades). */
export const isLog = (p: ParamSpec) => !p.options && p.min > 0 && p.max / p.min >= 100;
