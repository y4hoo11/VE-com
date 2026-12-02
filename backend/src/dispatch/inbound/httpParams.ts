// dispatch/inbound/httpParams.ts
// HTTP の値（パス・クエリ・本文）を読むための小さな道具

/** string | string[] から、単一の string を取り出す（無ければ undefined） */
export const getStringParam = (param: unknown): string | undefined => {
  if (typeof param === 'string') return param;
  if (Array.isArray(param) && typeof param[0] === 'string') return param[0];
  return undefined;
};
