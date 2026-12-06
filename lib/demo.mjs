// Demo mode (DEMO_MODE=1): used only by the public live demo. A normal shop never sets it.
// The page then shows a "Live demo, no payment needed" banner and a button that loads a real,
// recent USDT transfer to the (public, third-party) demo receiver, so visitors can watch the
// unchanged on-chain verification pass without paying anything.

/** True when DEMO_MODE is switched on ("1", "true" or "yes"). */
export function isDemoMode(env = {}) {
  return /^(1|true|yes)$/i.test(String(env.DEMO_MODE || "").trim());
}

/** Extra public info the page needs in demo mode, or null when demo mode is off. */
export function demoInfo(env = {}) {
  if (!isDemoMode(env)) return null;
  const receiverLabel = String(env.DEMO_RECEIVER_LABEL || "").trim() || "a public exchange wallet";
  return { receiverLabel };
}
