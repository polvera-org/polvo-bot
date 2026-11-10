/** "Keep mine": remembered on this device, per skill and version. Storage may be blocked: all guarded. */
const key = (skillId: string, version: string) => `polvo:skill-update-kept:${skillId}:${version}`;

export function keptVersion(skillId: string, version: string): boolean {
  try {
    return window.localStorage.getItem(key(skillId, version)) === "1";
  } catch {
    return false;
  }
}

export function keepVersion(skillId: string, version: string): void {
  try {
    window.localStorage.setItem(key(skillId, version), "1");
  } catch {
    /* blocked: the choice lasts until the page is closed */
  }
}
