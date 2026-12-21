// localStorage that never throws: storage off (private mode, a full quota)
// reads as empty and drops writes.
export const safeStorage = {
  get(k: string): string | null { try { return localStorage.getItem(k) } catch { return null } },
  set(k: string, v: string) { try { localStorage.setItem(k, v) } catch { /* storage unavailable */ } },
  remove(k: string) { try { localStorage.removeItem(k) } catch { /* storage unavailable */ } },
}
