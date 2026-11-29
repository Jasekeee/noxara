// Feature flags for the optional game modes on the title screen.
const env = ((import.meta as { env?: Record<string, string | undefined> }).env ?? {}) as Record<string, string | undefined>;

/**
 * Big Island (cfg.map = "big"): an offline mode on a ~3.3x larger island with dense cover, more loot and
 * a slower storm (~7–8 min matches). false = the title button shows a "coming soon" badge and does nothing,
 * and ?map=big is ignored.
 */
export const BIG_ISLAND_ENABLED = true;

/**
 * Archived portfolio build (default since 2026-11-29, after judging ended): practice only. No game client,
 * no relayer, no NEAR RPC, no Daily / Challenge a friend / Weekly Cup: the page makes no network calls beyond
 * its own static files. `VITE_ARCHIVED=0` restores the hackathon build (local dev against testnet, chain e2e).
 */
export const ARCHIVED = env.VITE_ARCHIVED !== "0";

/** The archive banner on the title screen (past tense: ranked play closed on 2026-11-29). */
export const ARCHIVE_NOTE = "Hackathon build: on-chain features were live on NEAR mainnet Nov 14–29, 2026.";
