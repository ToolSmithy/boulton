// Stand-in for the two things the engine takes from node:crypto, so the
// same engine code runs inside the browser.
export function randomUUID(): string { return crypto.randomUUID(); }
export function randomBytes(n: number) {
  const b = crypto.getRandomValues(new Uint8Array(n));
  return {
    toString(enc?: string) {
      if (enc === "hex") return [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
      let s = ""; for (const x of b) s += String.fromCharCode(x);
      const b64 = btoa(s);
      return enc === "base64url" ? b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "") : b64;
    },
  };
}
