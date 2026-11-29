// Large outputs in list replies (server/utils/chatTrim.ts): the cut's shape,
// shared with the client (app/utils/chatOut.ts) so the "Show all" control and
// a copied selection recognize it.
export const TRIM_LIMIT = 2048
export const TRIM_HEAD = 1536
export const TRIM_TAIL = 512
// Between the head and the tail of a cut output.
export const TRIM_CUT = '\n…\n'
