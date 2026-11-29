// The game's chain glue (implements GameClientT3 in src/net/api.ts). The player never sees a wallet: a
// guest key is made in the browser (WebCrypto ed25519), the relayer creates the account and pays all
// gas, and every call is a signed NEP-366 delegate action. Signing in with a real NEAR account is ONE
// wallet redirect (MyNearWallet's login adds our function-call key for the game contract); after that
// it is gasless exactly like a guest. If anything chain-side is unreachable the client drops to mode
// "offline": local seed + t1Roster(), local XP, the game stays fully playable.
import type { BotMarket, CreateGameClient, EconomyInfo, FighterEvent, FighterInfo, GameClientEcon, GameClientT3, Holding, Listing, SeasonRow, ShareMarketRow, LeaderRow, Payout, Progress, SettleResult, Sponsorship, StartResult } from "./api";
import { truncAcct } from "./acctname";
import { ARCHIVED } from "../modes";
import { levelProgress, unlocksForLevel, upgradesForLevel, xpForMatch } from "../sim/progression";
import { SIM_VERSION, type MatchConfig, type MatchRecord, type Personality } from "../sim/types";
import { t1Roster } from "../sim/roster";
import { matchConfigFromChain, specsFromFighters, type ChainMatch, type ChainRosterEntry } from "./roster";
import { ed25519Supported, finalBlockHash, generateKey, inputLogHash, rpc, RpcError, sendTransaction, settleMessage, sha256, signDelegate, signTransaction, Signer, toBase64, viewCall, type StoredKey } from "./near";

const env = ((import.meta as { env?: Record<string, string | undefined> }).env ?? {}) as Record<string, string | undefined>;
/** Per-network defaults: VITE_NEAR_NETWORK=mainnet alone switches every id/link to noxara.near + mainnet explorers. */
export const NETWORK_DEFAULTS = {
  testnet: { rpc: "https://test.rpc.fastnear.com", contract: "royale.br-7e8492.testnet", explorer: "https://testnet.nearblocks.io", wallet: "https://testnet.mynearwallet.com" },
  mainnet: { rpc: "https://free.rpc.fastnear.com", contract: "noxara.near", explorer: "https://nearblocks.io", wallet: "https://app.mynearwallet.com" },
} as const;
// archived builds (src/modes.ts) never call NEAR; their explorer links point at the mainnet history
const NET = (env.VITE_NEAR_NETWORK === "mainnet" || (ARCHIVED && env.VITE_NEAR_NETWORK !== "testnet") ? "mainnet" : "testnet") as "testnet" | "mainnet";
const DEFAULTS = {
  relayer: env.VITE_RELAYER_URL ?? "http://127.0.0.1:8788",
  rpc: env.VITE_NEAR_RPC ?? NETWORK_DEFAULTS[NET].rpc,
  contract: env.VITE_CONTRACT_ID ?? NETWORK_DEFAULTS[NET].contract,
  explorer: env.VITE_EXPLORER ?? NETWORK_DEFAULTS[NET].explorer,
  wallet: env.VITE_WALLET_URL ?? NETWORK_DEFAULTS[NET].wallet,
  network: NET,
};
export const NEAR_NETWORK = NET;
const STORE = "bountyroyale.guest.v1";
const STORE_REAL = "bountyroyale.account.v1";
const STORE_PENDING = "bountyroyale.signin.v1";
const STORE_XP = "bountyroyale.localxp.v1";
/** methods the signed-in account's function-call key may call (the relayer allow-lists the same) */
// NOT list_shares / buy_listing: those need a full wallet signature + 1 yoctoNEAR (a leaked game key must not move shares or NOX)
const REAL_METHODS = ["start_match", "sweep_match", "sponsor", "unsponsor", "claim_welcome", "buy_ipo", "claim_dividends", "cancel_listing", "buy_cosmetic", "prune_listings", "check_in", "claim_quest", "claim_login"];
const ONE = 10n ** 18n;
const YOCTO_PER_CENT = 10n ** 16n; // display with 2 decimals
const START_GAS = 150n * 10n ** 12n; // worst case: retirements + rookie accounts at start (audit #10)

/** yocto-NOX string -> display number with 2 decimals. */
export const toBounty = (y: string | bigint | undefined | null): number => (y === undefined || y === null ? 0 : Number(BigInt(y) / YOCTO_PER_CENT) / 100);

/** signed yocto difference -> display number */
const toBountySigned = (y: bigint): number => (y < 0n ? -toBounty(-y) : toBounty(y));

type Saved = { accountId: string; key: StoredKey; contract: string };
type ChainFighter = {
  account: string;
  name: string;
  personality: string;
  slot: number;
  upgrades: { weaponTier: number; armor: number; skin: number };
  record: { matches: number; wins: number; kills: number; deaths: number; earnings: string };
  generation: number;
  status: "active" | "retired";
  balance: string;
  bounty: boolean;
};
type ChainConfig = { bounty_bps: number; pot_top_up: string; house: string };
type ChainEvent = { event: string; data: Record<string, unknown> };
type MatchResultJson = {
  winner: number | null;
  prize_to: string;
  prize: string;
  burned: string;
  house_cut: string;
  bounty_to: string | null;
  bounty_amount: string;
};

const PERSONALITIES: Personality[] = ["aggressive", "camper", "sniper", "looter", "coward", "balanced"];
const asPersonality = (p: string): Personality => (PERSONALITIES.includes(p as Personality) ? (p as Personality) : "balanced");

function load<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}
function save(key: string, v: unknown) {
  try {
    if (v === null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(v));
  } catch {
    /* still playable this session */
  }
}

/** "12.5" NOX -> yocto string (2 decimals are enough for the UI). */
const toYocto = (amount: number) => ((BigInt(Math.round(amount * 100)) * ONE) / 100n).toString();

/** Contract panics -> sentences a player understands. */
function friendly(msg: string): string {
  const m = msg.toLowerCase();
  if (m.includes("not enough $nox") || m.includes("not enough $bounty")) return "You don't have enough NOX for that.";
  if (m.includes("must play 5 matches")) return "Your stake is locked until this bot plays 5 more matches.";
  if (m.includes("guests can't")) return "Sign in with a NEAR account to sponsor bots.";
  if (m.includes("not an active fighter") || m.includes("broke")) return "This bot has retired.";
  if (m.includes("30%")) return "Sponsors can own at most 30% of a bot: try a smaller stake.";
  if (m.includes("at least 10")) return "The minimum stake is 10 NOX.";
  if (m.includes("at most 3 bots")) return "You can back at most 3 bots at once.";
  if (m.includes("all the sponsors")) return "This bot already has as many sponsors as it can take.";
  if (m.includes("don't sponsor")) return "You don't sponsor this bot.";
  if (m.includes("not allowed") || m.includes("method_not_allowed") || m.includes("allowed method") || m.includes("does not have permission") || m.includes("methodnotallowed")) return "Sign in again to enable shares (your game key predates the share market).";
  if (m.includes("ipo")) return "That IPO is sold out or closed.";
  if (m.includes("listing")) return "That listing is gone: someone else bought or cancelled it.";
  if (m.includes("register first")) return "Your account isn't registered with the game yet: sign in again.";
  return msg;
}

type ChainHist = { match_id: string; at_ms: string; kind: string; amount: string; detail: string };
type ChainMarket = { bot: string; name: string; total_stake: string; sponsors: number; sponsor_cut_bps: number };
type ChainSponsorship = { bot: string; bot_name: string; staked: string; value: string; earned: string; pool_bps: number; cooldown_left: number; bot_active: boolean };
type ChainTop = { account: string; name: string; bot: boolean; wins: number; kills: number; matches: number; earnings: string };
type ChainEconomy = {
  supply: string; genesis: string; minted: string; burned: string; house: string; house_ema: string; floor: string; target: string;
  m_bps: number; house_bps: number; burn_bps: number; brake_bps: number; top_up: string; season: number; season_ends_ms: string;
  season_burned: string; season_rewards: string;
  snapshots: { match_id: string; at_ms: string; supply: string; burned: string; house: string; m_bps: number }[];
};
type ChainShareRow = { bot: string; name: string; status: "active" | "retired"; sold: number; ipo_left: number; ipo_price: string; last_price: string | null; dividends_paid: string; holders: number; wallet: string; season_income: string; season_costs: string };
type ChainHolding = { bot: string; shares: number; claimable: string };
type ChainListing = { expires_ms?: string | number; id: string | number; seller: string; bot: string; shares: number; price_per_share: string };
type ChainSeasonRow = { bot: string; name: string; points: number; wins: number; kills: number; income: string; costs: string };
const bps = (n: number | undefined) => (n ?? 0) / 10_000;
const NEUTRAL_ECONOMY: EconomyInfo = { supply: 0, genesis: 0, minted: 0, burned: 0, house: 0, houseEma: 0, floor: 0, target: 0, m: 0, houseShare: 0, burnShare: 0, brake: 0, topUp: 0, season: 0, seasonEndsAt: 0, seasonBurned: 0, seasonRewards: 0, snapshots: [] };
type ChainProgress = { xp: number; level: number; level_xp: number; next_level_xp: number | null };

async function postJson<T>(url: string, body: unknown, timeoutMs = 30_000): Promise<{ ok: boolean; status: number; json: T & { error?: string } }> {
  const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
  const json = (await r.json().catch(() => ({ error: `HTTP ${r.status}` }))) as T & { error?: string };
  return { ok: r.ok, status: r.status, json };
}

function randomSeed(): number {
  const a = new Uint32Array(1);
  crypto.getRandomValues(a);
  return a[0] || 1;
}

/** Why the client is offline (GameClient.offlineReason). */
export type OfflineReason =
  | "relayer_unreachable" // no answer from /api/health
  | "wrong_contract" // the relayer serves another contract
  | "sim_version_mismatch" // the match server runs another simulation version (it would refuse our records)
  | "no_webcrypto" // the browser can't make ed25519 keys
  | "guests_closed" // the relayer's free budget / daily guest spots are used up (sign-in still works)
  | "chain_error"; // something failed mid-session (guest creation, relay, views)

/** A view that failed: `code` "method_not_found" means the contract really lacks it; anything else is "live data
 *  unavailable right now" (rate limit, timeout, server busy) and must never be shown as a missing feature. */
export class ViewError extends Error {
  code: string;
  status: number;
  constructor(message: string, code: string, status = 0) {
    super(message);
    this.code = code;
    this.status = status;
  }
}
/** True only when the contract has no such view (MethodNotFound), not for rate limits / outages. */
export function isMissingView(e: unknown): boolean {
  if (e instanceof ViewError) return e.code === "method_not_found";
  if (e instanceof RpcError) return /MethodNotFound|MethodResolveError/.test(`${e.message} ${e.detail}`);
  return false;
}
const isFinalViewError = (e: unknown) => isMissingView(e) || (e instanceof ViewError && (e.code === "view_failed" || e.code === "bad_view")) || (e instanceof RpcError && /CONTRACT_EXECUTION_ERROR/.test(e.message));
/** Client-side cache TTLs (the match server caches too): constants long, histories medium, live state short. */
const viewTtl = (method: string) => (method === "get_config" ? 60_000 : method === "get_history" || method === "get_retired" ? 20_000 : 2_000);

class Client implements GameClientT3, GameClientEcon {
  private _mode: "chain" | "offline";
  private _offlineReason: OfflineReason | undefined;
  /** the relayer stopped paying (guest budget mode): real accounts sign their own transactions */
  relayClosed = false;
  /** last chain-side error message (for debugging; never logged) */
  lastError: string | null = null;
  private relayer: string;
  private rpcUrl: string;
  private contract: string;
  /** the game contract account (for explorer links) */
  get contractId(): string {
    return this.contract;
  }
  private explorer: string;
  /** the active session: the signed-in real account if any, else the guest */
  private saved: Saved | null = null;
  private guestSaved: Saved | null = null;
  private realSaved: Saved | null = null;
  private signer: Signer | null = null;
  private nonce = 0n;
  private maxBlockHeight = 0n;
  private synced = false;
  private cfgCache: ChainConfig | null = null;
  private rosters = new Map<string, ChainRosterEntry[]>();
  private localMatches = 0;
  /** views go through the match server's /api/view (cached, coalesced) unless it turned out to be missing */
  private viewProxy: boolean | undefined;
  private viewCache = new Map<string, { at: number; v: Promise<unknown> }>();

  constructor(mode: "chain" | "offline", o: { relayer: string; rpc: string; contract: string }, reason?: OfflineReason, detail?: string) {
    this._mode = mode;
    this._offlineReason = mode === "offline" ? reason : undefined;
    this.lastError = detail ?? null;
    this.relayer = o.relayer.replace(/\/$/, "");
    this.rpcUrl = o.rpc;
    this.contract = o.contract;
    this.explorer = DEFAULTS.explorer;
    const g = load<Saved>(STORE);
    if (g && g.contract === this.contract) this.guestSaved = g;
    const r = load<Saved>(STORE_REAL);
    if (r && r.contract === this.contract) this.realSaved = r;
    this.saved = this.realSaved ?? this.guestSaved;
  }

  private use(s: Saved | null) {
    this.saved = s;
    this.signer = null;
    this.synced = false;
  }

  get mode() {
    return this._mode;
  }

  get offlineReason(): string | undefined {
    return this._offlineReason;
  }

  /** Silent by design (quality gate: 0 console warnings); the UI reads `offlineReason`. */
  private goOffline(why: unknown, reason: OfflineReason = "chain_error") {
    this.lastError = why instanceof Error ? why.message : String(why);
    if (this._mode === "chain") this._offlineReason = reason;
    this._mode = "offline";
  }

  // ------------------------------------------------------------ account

  async account(): Promise<string> {
    if (this._mode === "offline") return this.saved?.accountId ?? "you";
    try {
      return (await this.session()).accountId;
    } catch (e) {
      this.goOffline(e);
      return "you";
    }
  }

  /** true once this browser holds an account (guest or signed in): the first ranked match also creates the guest pass */
  hasSession(): boolean {
    return !!this.saved;
  }

  isGuest(): boolean {
    return !this.realSaved;
  }

  private async session(): Promise<Saved> {
    if (this.saved) {
      this.signer ??= await Signer.load(this.saved.key);
      return this.saved;
    }
    const key = await generateKey();
    const r = await postJson<{ accountId: string }>(`${this.relayer}/api/guest`, { publicKey: key.publicKey });
    if (!r.ok || !r.json.accountId) {
      const code = (r.json as { code?: string }).code;
      // no free guest spot for this network today (audit F-14) / budget spent: practice, clearly labelled
      if (code === "guest_ip_daily" || code === "guests_closed") this.goOffline(r.json.error ?? code, "guests_closed");
      throw new Error(r.json.error ?? "could not create a guest");
    }
    this.guestSaved = { accountId: r.json.accountId, key, contract: this.contract };
    save(STORE, this.guestSaved);
    this.saved = this.guestSaved;
    this.signer = await Signer.load(key);
    return this.saved;
  }

  /** One RPC per session: the key's nonce and a block height for the delegate's expiry. */
  private async sync(force = false) {
    if (this.synced && !force) return;
    const s = await this.session();
    for (let i = 0; i < 40; i++) {
      try {
        const ak = await rpc<{ nonce: number; block_height: number }>(this.rpcUrl, "query", {
          request_type: "view_access_key",
          finality: "optimistic",
          account_id: s.accountId,
          public_key: s.key.publicKey,
        });
        this.nonce = BigInt(ak.nonce);
        this.maxBlockHeight = BigInt(ak.block_height) + 20_000n;
        this.synced = true;
        return;
      } catch {
        await new Promise((r) => setTimeout(r, 250)); // a brand-new account may not be visible yet
      }
    }
    throw new Error("guest key not visible on chain");
  }

  private async relay<T>(methodName: string, args: unknown, retry = true, gas = START_GAS): Promise<{ value: T; tx: string }> {
    await this.sync();
    const s = this.saved!;
    if (this.relayClosed && this.realSaved) return this.direct<T>(methodName, args, gas);
    this.nonce += 1n;
    const payload = await signDelegate(this.signer!, {
      senderId: s.accountId,
      receiverId: this.contract,
      actions: [{ methodName, args, gas }],
      nonce: this.nonce,
      maxBlockHeight: this.maxBlockHeight,
    });
    const r = await postJson<{ value: T; tx: string }>(`${this.relayer}/api/relay`, { payload }, 45_000);
    if (!r.ok) {
      const msg = String(r.json.error ?? "relay failed");
      const code = (r.json as { code?: string }).code;
      if (code === "relay_closed" && this.realSaved) {
        // the relayer's budget is spent: sign the same call ourselves (the key's allowance pays the gas)
        this.relayClosed = true;
        this.nonce -= 1n; // the delegate was never sent
        return this.direct<T>(methodName, args, gas);
      }
      if (code === "guests_closed" && !this.realSaved) this.goOffline(msg, "guests_closed");
      if (retry && /nonce|expired/i.test(msg)) {
        await this.sync(true);
        return this.relay<T>(methodName, args, false, gas);
      }
      // a stored GUEST that no longer works (e.g. a new contract): start over with a fresh guest
      if (retry && !this.realSaved && /unknown key|register first/i.test(msg)) {
        this.guestSaved = null;
        save(STORE, null);
        this.use(null);
        return this.relay<T>(methodName, args, false, gas);
      }
      throw new Error(msg);
    }
    this.afterTx();
    return { value: r.json.value, tx: r.json.tx };
  }

  /** A normal transaction signed with the signed-in account's function-call key (no relayer). */
  private async direct<T>(methodName: string, args: unknown, gas: bigint, retry = true): Promise<{ value: T; tx: string }> {
    await this.sync();
    const s = this.saved!;
    this.nonce += 1n;
    const signed = await signTransaction(this.signer!, {
      signerId: s.accountId,
      nonce: this.nonce,
      receiverId: this.contract,
      blockHash: await finalBlockHash(this.rpcUrl),
      actions: [{ methodName, args, gas }],
    });
    try {
      const out = await sendTransaction<T>(this.rpcUrl, this.contract, signed);
      this.afterTx();
      return out;
    } catch (e) {
      const m = e instanceof Error ? e.message : String(e);
      if (retry && /nonce/i.test(m)) {
        await this.sync(true);
        return this.direct<T>(methodName, args, gas, false);
      }
      throw e instanceof Error ? e : new Error(m);
    }
  }

  // ------------------------------------------------------------ views (audit F-6)

  /** A read-only view of the game contract: deduped + briefly cached here, proxied through the match server
   *  (which caches and serves stale data when the RPC rate-limits), retried twice with backoff when busy. */
  private view<T>(method: string, args: Record<string, unknown> = {}): Promise<T> {
    const key = `${method}:${JSON.stringify(args)}`;
    const hit = this.viewCache.get(key);
    if (hit && Date.now() - hit.at < viewTtl(method)) return hit.v as Promise<T>;
    const entry = { at: Number.POSITIVE_INFINITY, v: null as unknown as Promise<unknown> };
    const p = this.viewRetry<T>(method, args);
    entry.v = p;
    this.viewCache.set(key, entry);
    if (this.viewCache.size > 300) this.viewCache.delete(this.viewCache.keys().next().value!);
    p.then(
      () => (entry.at = Date.now()),
      () => this.viewCache.get(key) === entry && this.viewCache.delete(key),
    );
    return p;
  }

  private async viewRetry<T>(method: string, args: Record<string, unknown>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.viewOnce<T>(method, args);
      } catch (e) {
        if (attempt >= 2 || isFinalViewError(e)) throw e;
        await new Promise((r) => setTimeout(r, 500 * 3 ** attempt + Math.random() * 300));
      }
    }
  }

  private async viewOnce<T>(method: string, args: Record<string, unknown>): Promise<T> {
    if (this.viewProxy !== false && this.relayer) {
      let r: Response;
      try {
        r = await fetch(`${this.relayer}/api/view?method=${encodeURIComponent(method)}&args=${encodeURIComponent(JSON.stringify(args))}`, { signal: AbortSignal.timeout(8000), cache: "no-store" });
      } catch {
        return viewCall<T>(this.rpcUrl, this.contract, method, args); // the server is unreachable: ask the RPC directly
      }
      const j = (await r.json().catch(() => null)) as { result?: T; error?: string; code?: string; status?: number } | null;
      if (r.status === 404 && !j?.code) {
        this.viewProxy = false; // an older server without /api/view
        return viewCall<T>(this.rpcUrl, this.contract, method, args);
      }
      // the server answers 200 with the view's own `status` (a busy RPC isn't a failed HTTP resource)
      const st = j?.status ?? r.status;
      if (!r.ok || !j || st !== 200 || j.error) throw new ViewError(j?.error ?? `HTTP ${r.status}`, j?.code ?? (st === 429 ? "rate_limited" : "unavailable"), st);
      this.viewProxy = true;
      return j.result as T;
    }
    return viewCall<T>(this.rpcUrl, this.contract, method, args);
  }

  /** Our own tx changed the chain: forget the views cached here. The server drops its live-state cache after
   *  the relays/settles it sends; after a self-signed tx its short TTLs (2-10 s) catch up on their own. */
  private afterTx() {
    this.viewCache.clear();
  }

  private async config(): Promise<ChainConfig> {
    this.cfgCache ??= await this.view<ChainConfig>("get_config");
    return this.cfgCache;
  }

  // ------------------------------------------------------------ fighters

  async fighters(): Promise<FighterInfo[]> {
    if (this._mode === "chain") {
      try {
        const [active, retired, cfg] = await Promise.all([
          this.view<ChainFighter[]>("get_fighters"),
          this.view<ChainFighter[]>("get_retired").catch(() => [] as ChainFighter[]),
          this.config(),
        ]);
        const out: FighterInfo[] = [...active, ...retired].map((f) => ({
          slot: f.slot,
          account: f.account,
          name: f.name,
          personality: asPersonality(f.personality),
          balance: toBounty(f.balance),
          upgrades: { ...f.upgrades },
          record: { ...f.record, earnings: toBounty(f.record.earnings) },
          bounty: f.status === "active" && f.bounty,
          bountyValue: f.status === "active" && f.bounty ? toBounty((BigInt(f.balance) * BigInt(cfg.bounty_bps)) / 10_000n) : 0,
          generation: f.generation,
          status: f.status,
        }));
        this.rememberRoster(out);
        return out;
      } catch (e) {
        this.goOffline(e);
      }
    }
    if (this.lastRoster()) return this.lastRoster()!;
    return t1Roster()
      .slice(1)
      .map((f, i) => ({
        slot: i,
        account: f.id,
        name: f.name,
        personality: f.personality,
        balance: 100,
        upgrades: { ...f.upgrades },
        record: { matches: 0, wins: 0, kills: 0, deaths: 0, earnings: 0 },
        bounty: f.bounty,
        bountyValue: f.bounty ? 15 : 0,
        generation: 0,
        status: "active" as const,
      }));
  }

  // last lobby seen on chain: offline practice reuses its names/personalities instead of the stale default roster
  private rosterMem: FighterInfo[] | null = null;
  private rememberRoster(list: FighterInfo[]) {
    if (!specsFromFighters(list)) return;
    this.rosterMem = list;
    try {
      localStorage.setItem("noxara.roster.v1", JSON.stringify(list));
    } catch {
      /* private mode */
    }
  }
  private lastRoster(): FighterInfo[] | null {
    if (this.rosterMem) return this.rosterMem;
    try {
      const raw = localStorage.getItem("noxara.roster.v1");
      const v = raw ? (JSON.parse(raw) as FighterInfo[]) : null;
      if (Array.isArray(v) && specsFromFighters(v)) return (this.rosterMem = v);
    } catch {
      /* ignore */
    }
    return null;
  }

  // ------------------------------------------------------------ matches

  async startMatch(): Promise<StartResult> {
    // a transient chain error (e.g. a 409 from /api/relay) must not leave every later PLAY silently offline: try the chain again
    if (this._mode === "offline" && this._offlineReason === "chain_error") {
      this._mode = "chain";
      this._offlineReason = undefined;
    }
    if (this._mode === "chain") {
      for (let attempt = 0; ; attempt++) {
        try {
          return await this.chainStart();
        } catch (e) {
          if (attempt === 0 && this._mode === "chain") {
            await new Promise((r) => setTimeout(r, 1500)); // one quiet retry
            continue;
          }
          this.goOffline(e);
          break;
        }
      }
    }
    return this.localStart();
  }

  private async chainStart(): Promise<StartResult> {
    const { value: m, tx } = await this.relay<ChainMatch & { match_id: string; pot: string; player_paid: string }>("start_match", {});
    if (!m || !m.seed) throw new Error("start_match returned no seed");
    const cfg = matchConfigFromChain(m, { name: "You" });
    this.rosters.set(m.match_id, m.roster);
    const chainCfg = await this.config().catch(() => null);
    let bountyValue = 0;
    if (m.bounty_idx) {
      const carrier = m.roster[m.bounty_idx - 1]?.account;
      const bal = carrier ? await this.view<string>("ft_balance_of", { account_id: carrier }).catch(() => "0") : "0";
      bountyValue = toBounty((BigInt(bal) * BigInt(chainCfg?.bounty_bps ?? 1500)) / 10_000n);
    }
    return {
      matchId: m.match_id,
      cfg,
      // economy v2: the top-up is 25 x the House multiplier m (get_economy.top_up), added at settle
      pot: toBounty(BigInt(m.pot ?? "0") + BigInt((await this.econView<{ top_up: string } | null>("get_economy", {}, null))?.top_up ?? chainCfg?.pot_top_up ?? "0")),
      entries: toBounty(m.pot ?? "0"),
      bountyIdx: m.bounty_idx ?? null,
      bountyValue,
      playerPaid: toBounty(m.player_paid),
      tx,
    };
  }

  private localStart(): StartResult {
    const cfg: MatchConfig = { seed: randomSeed(), fighters: t1Roster() };
    const cached = specsFromFighters(this.lastRoster());
    if (cached) cfg.fighters = [cfg.fighters[0], ...cached];
    cfg.fighters[0] = { ...cfg.fighters[0], upgrades: upgradesForLevel(levelProgress(localXp()).level) };
    const b = cfg.fighters.findIndex((f) => f.bounty);
    return { matchId: `local-${++this.localMatches}-${cfg.seed}`, cfg, pot: 0, bountyIdx: b >= 0 ? b : null, bountyValue: 0, playerPaid: 0, tx: null };
  }

  async settle(matchId: string, record: MatchRecord): Promise<SettleResult> {
    const unverified: SettleResult = { tx: null, verified: false, winner: record.winner, payouts: [], retired: [], rookies: [], upgrades: [] };
    if (matchId.startsWith("local-") || !this.saved || !this.signer) {
      addLocalXp(record);
      return unverified;
    }
    try {
      const msg = await settleMessage(matchId, await inputLogHash(record.inputs));
      const signature = toBase64(await this.signer.sign(msg));
      const r = await postJson<{ tx: string; result: MatchResultJson; events: ChainEvent[]; code?: string }>(
        `${this.relayer}/api/settle`,
        { match_id: matchId, record, publicKey: this.saved.key.publicKey, signature, simVersion: SIM_VERSION },
        60_000,
      );
      this.afterTx();
      if (!r.ok) {
        this.lastError = `${r.json.code ?? r.status}: ${r.json.error ?? "settle refused"}`;
        // the server was updated to another simulation mid-session: stop committing matches it can't verify
        if (r.json.code === "sim_version_mismatch") this.goOffline(r.json.error, "sim_version_mismatch");
        return unverified;
      }
      return this.describe(matchId, record, r.json.tx, r.json.result, r.json.events ?? []);
    } catch (e) {
      this.lastError = e instanceof Error ? e.message : String(e);
      return unverified;
    }
  }

  /**
   * Daily tournament: prove this run belongs to the current account (ed25519 by the account's function-call key
   * over sha256("noxara:daily:<day>:<input log hash>")). The server checks the key against the account.
   * null when offline or before a session exists (the run is then listed as a guest).
   */
  async signDaily(day: string, inputs: unknown): Promise<{ account: string; publicKey: string; signature: string } | null> {
    if (this._mode !== "chain" || !this.saved || !this.signer) return null;
    const msg = await sha256(`noxara:daily:${day}:${await inputLogHash(inputs)}`);
    return { account: this.saved.accountId, publicKey: this.saved.key.publicKey, signature: toBase64(await this.signer.sign(msg)) };
  }

  private describe(matchId: string, record: MatchRecord, tx: string, res: MatchResultJson, events: ChainEvent[]): SettleResult {
    const names = new Map<string, string>();
    for (const r of this.rosters.get(matchId) ?? []) names.set(r.account, r.name);
    for (const e of events) if (e.event === "fighter_born") names.set(String(e.data.account), String(e.data.name));
    const house = this.cfgCache?.house ?? "";
    if (house) names.set(house, "the House");
    if (this.saved) names.set(this.saved.accountId, "You");
    const nameOf = (a: string) => names.get(a) ?? a.split(".")[0];
    const payouts: Payout[] = [];
    const isHouse = (a: string) => a === house || a.startsWith("house.");
    payouts.push({ account: res.prize_to, name: nameOf(res.prize_to), amount: toBounty(res.prize), reason: isHouse(res.prize_to) ? "house" : "prize" });
    if (res.bounty_to && BigInt(res.bounty_amount) > 0n) {
      payouts.push({ account: res.bounty_to, name: nameOf(res.bounty_to), amount: toBounty(res.bounty_amount), reason: isHouse(res.bounty_to) ? "house" : "bounty" });
    }
    payouts.push({ account: house || "house", name: "the House", amount: toBounty(res.house_cut), reason: "house" });
    payouts.push({ account: "burn", name: "burned", amount: toBounty(res.burned), reason: "burn" });
    const upgrades: { name: string; what: string }[] = [];
    const retired: string[] = [];
    const rookies: string[] = [];
    for (const e of events) {
      const acct = String(e.data.account ?? "");
      if (e.event === "upgrade") {
        upgrades.push({ name: nameOf(acct), what: String(e.data.what) });
        payouts.push({ account: acct, name: nameOf(acct), amount: toBounty(e.data.price as string), reason: "upgrade" });
      } else if (e.event === "retire") retired.push(nameOf(acct));
      else if (e.event === "fighter_born") rookies.push(String(e.data.name));
    }
    this.rosters.delete(matchId);
    return { tx, verified: true, winner: res.winner ?? record.winner, payouts, retired, rookies, upgrades };
  }

  // ------------------------------------------------------------ T3: real accounts

  /**
   * Sign in with a real NEAR account. A key is made here; the wallet adds it as a function-call key for
   * the game contract during sign-in (ONE approval, no deposit, no gas), then everything is relayed and
   * gasless like a guest. Uses @hot-labs/near-connect (HOT, Meteor, Intear, MyNearWallet, …; only wallets
   * that can add the key at sign-in are offered). If the connector itself fails to load or run, falls
   * back to MyNearWallet's login redirect (the page navigates away; `createGameClient` finishes it).
   */
  async signIn(): Promise<string> {
    if (this.realSaved) return this.realSaved.accountId;
    if (this._mode !== "chain" && this._offlineReason !== "guests_closed") throw new Error("The NEAR network is unreachable right now: try again later.");
    if (typeof window === "undefined") throw new Error("Sign-in needs a browser.");
    const key = await generateKey();
    let accountId: string | null = null;
    try {
      const { NearConnector } = await import("@hot-labs/near-connect");
      this.connector ??= new NearConnector({ network: DEFAULTS.network, autoConnect: false });
      const wallet = await this.connector.connect({
        addFunctionCallKey: {
          contractId: this.contract,
          publicKey: key.publicKey,
          allowMethods: { anyMethod: false, methodNames: REAL_METHODS },
          gasAllowance: { kind: "limited", amount: "250000000000000000000000" },
        },
      });
      accountId = (await wallet.getAccounts({ network: DEFAULTS.network }))[0]?.accountId ?? null;
      if (!accountId) throw new Error("the wallet returned no account");
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      this.lastError = msg;
      // the player closed the wallet picker / rejected: no redirect, just say so
      if (/reject|cancel|clos|denied|abort/i.test(msg)) throw new Error("Sign-in was cancelled.");
      return this.redirectSignIn(key);
    }
    await this.completeSignIn(accountId, key);
    if (!this.realSaved) throw new Error(this.lastError ?? "Sign-in failed: try again.");
    return accountId;
  }

  /** Fallback: MyNearWallet's login page adds the key, then sends the player back here. */
  private redirectSignIn(key: StoredKey): Promise<string> {
    if (typeof location === "undefined") throw new Error("Sign-in needs a browser.");
    save(STORE_PENDING, { key, contract: this.contract });
    const back = location.href.split("#")[0];
    const u = new URL("/login/", DEFAULTS.wallet);
    u.searchParams.set("success_url", back);
    u.searchParams.set("failure_url", back);
    u.searchParams.set("public_key", key.publicKey);
    u.searchParams.set("contract_id", this.contract);
    for (const m of REAL_METHODS) u.searchParams.append("methodNames", m);
    location.assign(u.toString());
    return new Promise<string>(() => {});
  }

  /** Called by createGameClient when the wallet's redirect sent the player back with `account_id`. */
  async finishSignIn(accountId: string, publicKey: string): Promise<void> {
    const pending = load<{ key: StoredKey; contract: string }>(STORE_PENDING);
    save(STORE_PENDING, null);
    if (!pending || pending.key.publicKey !== publicKey || pending.contract !== this.contract) return;
    await this.completeSignIn(accountId, pending.key);
  }

  /** The key is on the account: the relayer prepays its storage (the contract adds the one-time welcome
   *  stake), then this account becomes the active session. */
  private async completeSignIn(accountId: string, key: StoredKey): Promise<void> {
    const real: Saved = { accountId, key, contract: this.contract };
    const signer = await Signer.load(real.key);
    const signature = toBase64(await signer.sign(await sha256(`bountyroyale:register:${accountId}`)));
    let ok = false;
    for (let i = 0; i < 10 && !ok; i++) {
      const r = await postJson<{ registered?: boolean; code?: string }>(`${this.relayer}/api/register`, { accountId, publicKey: key.publicKey, signature }).catch(() => null);
      if (r?.ok) ok = true;
      else if (r && r.json.code === "relay_closed") {
        // the relayer can't pay the registration: the wallet pays its own storage deposit (one more approval)
        if (!(await this.selfRegister(accountId))) return;
        ok = true;
      } else if (r && r.json.code === "already_subsidised") {
        // registered before and left: they need their own storage deposit (wallet tx), not ours
        this.lastError = "This account left the game before: re-register it with your wallet (0.02 NEAR storage).";
        return;
      } else if (r && r.json.code !== "unknown_key") {
        this.lastError = r.json.error ?? "register failed";
        return;
      } else await new Promise((res) => setTimeout(res, 800)); // the wallet's AddKey may still be landing
    }
    if (!ok) {
      this.lastError = "The wallet didn't add the game key: try signing in again.";
      return;
    }
    this.realSaved = real;
    save(STORE_REAL, real);
    this.use(real);
    if (this._offlineReason === "guests_closed") {
      // guests are closed, but a signed-in account plays on chain, signing its own transactions
      this._mode = "chain";
      this._offlineReason = undefined;
      this.relayClosed = true;
    }
  }

  /** Storage deposit paid by the player's wallet (only when the relayer is closed). */
  private async selfRegister(accountId: string): Promise<boolean> {
    try {
      const reg = await this.view<unknown>("storage_balance_of", { account_id: accountId }).catch(() => null);
      if (reg) return true;
      if (!this.connector) throw new Error("no wallet connection");
      const cfg = await this.view<{ storage_deposit: string }>("get_config");
      const wallet = await this.connector.wallet();
      await wallet.signAndSendTransaction({
        receiverId: this.contract,
        actions: [{ type: "FunctionCall", params: { methodName: "storage_deposit", args: {}, gas: "30000000000000", deposit: cfg.storage_deposit } }],
      });
      return true;
    } catch (e) {
      this.lastError = `The relayer is closed and your wallet didn't register the account: ${e instanceof Error ? e.message : String(e)}`;
      return false;
    }
  }

  async signOut(): Promise<void> {
    // the function-call key stays on the account (harmless: game calls only, zero deposit); the player
    // can delete it in their wallet. Locally we forget it and go back to the guest.
    this.realSaved = null;
    save(STORE_REAL, null);
    this.use(this.guestSaved);
    await this.connector?.disconnect().catch(() => {});
  }

  /** Welcome credit left (pays match entries only; not NOX). Proposed for GameClientT3. */
  async welcomeCredit(): Promise<number> {
    if (this._mode !== "chain" || !this.realSaved) return 0;
    const v = await this.view<string>("get_welcome_credit", { account_id: this.realSaved.accountId }).catch(() => "0");
    return toBounty(v);
  }

  /** If the day's welcome credits were gone at sign-in: claim it later (once). */
  async claimWelcome(): Promise<number> {
    if (!this.realSaved) throw new Error("Sign in with a NEAR account first.");
    try {
      const r = await this.relay<string>("claim_welcome", {}, true, 30n * 10n ** 12n);
      return toBounty(r.value);
    } catch (e) {
      const m = e instanceof Error ? e.message : String(e);
      throw new Error(/already got/.test(m) ? "You already got your welcome credit." : /gone/.test(m) ? "Today's welcome credits are gone: try again tomorrow." : m);
    }
  }

  async balance(): Promise<number> {
    if (this._mode !== "chain" || !this.realSaved) return 0;
    const b = await this.view<string>("ft_balance_of", { account_id: this.realSaved.accountId }).catch(() => "0");
    return toBounty(b);
  }

  async progress(): Promise<Progress> {
    let xp = localXp();
    if (this._mode === "chain" && this.saved) {
      const p = await this.view<ChainProgress>("get_progress", { account_id: this.saved.accountId }).catch(() => null);
      if (p) xp = p.xp;
    }
    const p = levelProgress(xp);
    const unlocks: string[] = [];
    for (let l = 2; l <= p.level; l++) unlocks.push(...unlocksForLevel(l));
    return { xp, level: p.level, nextLevelXp: p.nextAt ?? p.xp, upgrades: upgradesForLevel(p.level), unlocks };
  }

  async market(): Promise<BotMarket[]> {
    if (this._mode !== "chain") return [];
    const m = await this.view<ChainMarket[]>("get_market").catch(() => [] as ChainMarket[]);
    const cut = (b: ChainMarket) => (b.sponsor_cut_bps || this.sponsorCutBps) / 10_000;
    return m.map((b) => ({ bot: b.bot, totalStake: toBounty(b.total_stake), sponsors: b.sponsors, sponsorCut: cut(b) }));
  }

  private sponsorCutBps = 1000;
  private connector: import("@hot-labs/near-connect").NearConnector | null = null;

  async mySponsorships(): Promise<Sponsorship[]> {
    if (this._mode !== "chain" || !this.realSaved) return [];
    const v = await this.view<ChainSponsorship[]>("get_sponsorships", { account_id: this.realSaved.accountId }).catch(() => [] as ChainSponsorship[]);
    return v.map((x) => ({ bot: x.bot, botName: x.bot_name, stake: toBounty(x.staked), share: x.pool_bps / 10_000, earned: toBounty(x.earned) }));
  }

  async sponsor(bot: string, amount: number): Promise<{ tx: string | null }> {
    if (!this.realSaved) throw new Error("Sign in with a NEAR account to sponsor bots.");
    if (this._mode !== "chain") throw new Error("The NEAR network is unreachable right now: try again later.");
    if (!(amount > 0)) throw new Error("Choose how much NOX to stake.");
    try {
      const r = await this.relay<unknown>("sponsor", { bot, amount: toYocto(amount) }, true, 50n * 10n ** 12n);
      return { tx: r.tx };
    } catch (e) {
      throw new Error(friendly(e instanceof Error ? e.message : String(e)));
    }
  }

  async unsponsor(bot: string): Promise<{ tx: string | null; returned: number }> {
    if (!this.realSaved) throw new Error("Sign in with a NEAR account to sponsor bots.");
    if (this._mode !== "chain") throw new Error("The NEAR network is unreachable right now: try again later.");
    try {
      const r = await this.relay<string>("unsponsor", { bot }, true, 50n * 10n ** 12n);
      return { tx: r.tx, returned: toBounty(r.value) };
    } catch (e) {
      throw new Error(friendly(e instanceof Error ? e.message : String(e)));
    }
  }

  async leaderboard(kind: "bots" | "players"): Promise<LeaderRow[]> {
    if (this._mode !== "chain") {
      if (kind === "players") return [];
      return (await this.fighters()).map((f) => ({ account: f.account, name: f.name, bot: true, wins: f.record.wins, kills: f.record.kills, earnings: f.record.earnings, matches: f.record.matches }));
    }
    // a rate limit / outage throws (the page says "unavailable, try again"); only a missing view means "no rows"
    const rows = await this.view<ChainTop[]>("get_top", { kind, by: "earnings", n: 50 }).catch((e) => {
      if (isMissingView(e)) return [] as ChainTop[];
      throw e;
    });
    const me = this.saved?.accountId;
    return rows.map((r) => ({
      account: r.account,
      name: r.account === me ? "You" : r.bot ? r.name : shortName(r.account),
      bot: r.bot,
      wins: r.wins,
      kills: r.kills,
      earnings: toBounty(r.earnings),
      matches: r.matches,
    }));
  }

  async history(account: string): Promise<FighterEvent[]> {
    if (this._mode !== "chain") return [];
    const h = await this.view<ChainHist[]>("get_history", { account_id: account }).catch(() => [] as ChainHist[]);
    return h.map((e) => histEvent(e));
  }

  /** Raw history with amounts (newest first) for the lobby P&L sparklines. */
  async rawHistory(account: string): Promise<{ match: string; kind: string; amount: number; detail: string }[]> {
    if (this._mode !== "chain") return [];
    const h = await this.view<ChainHist[]>("get_history", { account_id: account }).catch(() => [] as ChainHist[]);
    return h.map((e) => ({ match: e.match_id, kind: e.kind, amount: toBounty(e.amount), detail: e.detail }));
  }

  // ---------------------------------------------------------------- Economy v2 (docs/ECONOMY.md)
  /** A contract without the economy (MethodNotFound) gives neutral data. Other failures (rate limit, outage)
   *  also give neutral data unless `strict`, which throws them so the UI can say "unavailable, try again". */
  private async econView<T>(method: string, args: Record<string, unknown>, neutral: T, strict = false): Promise<T> {
    if (this._mode !== "chain") return neutral;
    try {
      return await this.view<T>(method, args);
    } catch (e) {
      if (strict && !isMissingView(e)) throw e;
      return neutral;
    }
  }

  async economy(): Promise<EconomyInfo> {
    const e = await this.econView<ChainEconomy | null>("get_economy", {}, null, true);
    if (!e) return NEUTRAL_ECONOMY;
    return {
      supply: toBounty(e.supply), genesis: toBounty(e.genesis), minted: toBounty(e.minted), burned: toBounty(e.burned),
      house: toBounty(e.house), houseEma: toBounty(e.house_ema), floor: toBounty(e.floor), target: toBounty(e.target),
      m: bps(e.m_bps), houseShare: bps(e.house_bps), burnShare: bps(e.burn_bps), brake: bps(e.brake_bps),
      topUp: toBounty(e.top_up), season: e.season, seasonEndsAt: Number(e.season_ends_ms), seasonBurned: toBounty(e.season_burned), seasonRewards: toBounty(e.season_rewards),
      snapshots: (e.snapshots ?? []).map((x) => ({ match: String(x.match_id), at: Number(x.at_ms), supply: toBounty(x.supply), burned: toBounty(x.burned), house: toBounty(x.house), m: bps(x.m_bps) })),
    };
  }

  async sharesMarket(): Promise<ShareMarketRow[]> {
    const rows = await this.econView<ChainShareRow[]>("get_shares_market", {}, []);
    return rows.map((r) => ({
      bot: r.bot, name: r.name, status: r.status, sharesSold: r.sold, ipoLeft: r.ipo_left, ipoPrice: toBounty(r.ipo_price),
      lastPrice: r.last_price === null || r.last_price === undefined ? null : toBounty(r.last_price),
      dividendsPaid: toBounty(r.dividends_paid), holders: r.holders, wallet: toBounty(r.wallet),
      seasonPnl: toBountySigned(BigInt(r.season_income ?? "0") - BigInt(r.season_costs ?? "0")),
    }));
  }

  private async botNames(): Promise<Map<string, string>> {
    const m = new Map<string, string>();
    for (const r of await this.sharesMarket()) m.set(r.bot, r.name);
    return m;
  }

  async myShares(): Promise<Holding[]> {
    if (!this.realSaved) return [];
    const [hs, mk] = await Promise.all([this.econView<ChainHolding[]>("get_holdings", { account_id: this.realSaved.accountId }, []), this.sharesMarket()]);
    return hs.map((x) => {
      const row = mk.find((r) => r.bot === x.bot);
      return { bot: x.bot, name: row?.name ?? shortName(x.bot), shares: x.shares, claimable: toBounty(x.claimable), value: x.shares * ((row?.wallet ?? 0) / 1000) };
    });
  }

  async listings(bot?: string): Promise<Listing[]> {
    const [ls, names] = await Promise.all([this.econView<ChainListing[]>("get_listings", bot ? { bot } : {}, []), this.botNames()]);
    const now = Date.now();
    return ls
      .map((l) => ({ id: String(l.id), seller: l.seller, bot: l.bot, name: names.get(l.bot) ?? shortName(l.bot), shares: l.shares, pricePerShare: toBounty(l.price_per_share), expiresAt: l.expires_ms ? Number(l.expires_ms) : undefined }))
      .filter((l) => !l.expiresAt || l.expiresAt > now);
  }

  async seasonStandings(season?: number): Promise<SeasonRow[]> {
    const rows = await this.econView<ChainSeasonRow[]>("get_season_standings", season === undefined ? {} : { season }, []);
    return rows.map((r) => {
      const income = toBounty(r.income), costs = toBounty(r.costs);
      return { bot: r.bot, name: r.name, points: r.points, wins: r.wins, kills: r.kills, income, costs, pnl: Math.round((income - costs) * 100) / 100 };
    });
  }

  private async econCall<T>(method: string, args: unknown): Promise<{ value: T; tx: string }> {
    if (!this.realSaved) throw new Error("Sign in with a NEAR account: guests can't hold shares.");
    if (this._mode !== "chain") throw new Error("The NEAR network is unreachable right now: try again later.");
    try {
      return await this.relay<T>(method, args, true, 50n * 10n ** 12n);
    } catch (e) {
      throw new Error(friendly(e instanceof Error ? e.message : String(e)));
    }
  }
  async buyIpo(bot: string, shares: number) {
    return { tx: (await this.econCall("buy_ipo", { bot, shares })).tx };
  }
  async claimDividends(bot: string) {
    const r = await this.econCall<string>("claim_dividends", { bot });
    return { tx: r.tx, claimed: toBounty(r.value) };
  }
  /** Calls that need the player's own signature + exactly 1 yoctoNEAR (the game key can't make them). */
  private async walletCall(method: string, args: unknown): Promise<string | null> {
    if (!this.realSaved) throw new Error("Sign in with a NEAR account: guests can't hold shares.");
    if (this._mode !== "chain") throw new Error("The NEAR network is unreachable right now: try again later.");
    try {
      const { NearConnector } = await import("@hot-labs/near-connect");
      this.connector ??= new NearConnector({ network: DEFAULTS.network, autoConnect: true });
      const wallet = await this.connector.wallet();
      const r = (await wallet.signAndSendTransaction({
        receiverId: this.contract,
        actions: [{ type: "FunctionCall", params: { methodName: method, args: args as Record<string, unknown>, gas: "60000000000000", deposit: "1" } }],
      })) as unknown;
      this.afterTx();
      const tx = (r as { transaction?: { hash?: string }; transaction_outcome?: { id?: string } } | null) ?? null;
      return tx?.transaction?.hash ?? tx?.transaction_outcome?.id ?? null;
    } catch (e) {
      const m = e instanceof Error ? e.message : String(e);
      if (/no wallet|not signed|connect|account/i.test(m)) throw new Error("Reconnect your wallet (sign out, then sign in) to confirm this one.");
      throw new Error(friendly(m));
    }
  }
  async listShares(bot: string, shares: number, pricePerShare: number) {
    return { tx: await this.walletCall("list_shares", { bot, shares, price_per_share: toYocto(pricePerShare) }), id: "" };
  }
  /** Permissionless housekeeping: drops expired listings (relayed, gasless). */
  async pruneListings(max?: number) {
    return { tx: (await this.econCall("prune_listings", max ? { max } : {})).tx };
  }
  async cancelListing(id: string) {
    return { tx: (await this.econCall("cancel_listing", { id })).tx };
  }
  async buyListing(id: string) {
    return { tx: await this.walletCall("buy_listing", { id }) };
  }
  async buyCosmetic(id: number) {
    return { tx: (await this.econCall("buy_cosmetic", { id })).tx };
  }

  // ---- daily check-in + quests (paid by the House, real accounts only)
  async daily(): Promise<import("./api").DailyInfo> {
    const none = { streak: 0, checkedInToday: false, canCheckIn: false, whyNot: "Sign in with a NEAR account", nextReward: 0, quests: [] };
    if (!this.realSaved) return none;
    type Q = { id: number; title: string; progress: number; goal: number; done: boolean; claimed: boolean; reward: string };
    const d = await this.econView<{ streak: number; checked_in_today: boolean; can_check_in: boolean; why_not: string | null; next_reward: string; quests: Q[] } | null>("get_daily", { account_id: this.realSaved.accountId }, null);
    if (!d) return { ...none, whyNot: "Daily rewards aren't live on this contract yet" };
    return {
      streak: d.streak, checkedInToday: d.checked_in_today, canCheckIn: d.can_check_in, whyNot: d.why_not, nextReward: toBounty(d.next_reward),
      quests: d.quests.map((q) => ({ id: q.id, title: q.title, progress: q.progress, goal: q.goal, done: q.done, claimed: q.claimed, reward: toBounty(q.reward) })),
    };
  }
  /** Daily login reward (contract `claim_login`): once per UTC day for a signed-in real account, paid by the House.
   *  Best effort: returns the NOX paid, or 0 (guest, already claimed, too new, cap reached, an old game key without
   *  the method, network trouble). Checks the view and the key first so it never sends a call that can't pay. */
  async claimLogin(): Promise<number> {
    if (this._mode !== "chain" || !this.realSaved) return 0;
    const acct = this.realSaved.accountId;
    const v = await this.econView<{ can_claim: boolean } | null>("get_login", { account_id: acct }, null);
    if (!v?.can_claim) return 0;
    try {
      // keys made before the login reward existed don't allow `claim_login`: skip instead of failing on chain
      const k = await rpc<{ permission: { FunctionCall?: { method_names: string[] } } | string }>(this.rpcUrl, "query", {
        request_type: "view_access_key", finality: "optimistic", account_id: acct, public_key: this.realSaved.key.publicKey,
      });
      const fc = typeof k.permission === "object" ? k.permission.FunctionCall : undefined;
      if (fc && fc.method_names.length > 0 && !fc.method_names.includes("claim_login")) return 0;
      const r = await this.relay<string>("claim_login", {}, true, 30n * 10n ** 12n);
      return toBounty(r.value);
    } catch {
      return 0;
    }
  }
  async checkIn() {
    const r = await this.econCall<string>("check_in", {});
    return { tx: r.tx, paid: toBounty(r.value) };
  }
  async claimQuest(id: number) {
    const r = await this.econCall<string>("claim_quest", { quest: id });
    return { tx: r.tx, paid: toBounty(r.value) };
  }

  explorerTx(hash: string): string {
    return `${this.explorer}/txns/${hash}`;
  }
  explorerAccount(account: string): string {
    return `${this.explorer}/address/${account}`;
  }
}

export const shortName = (id: string) => truncAcct(id);

const fmt = (y: string) => {
  const v = toBounty(y);
  return Number.isInteger(v) ? String(v) : v.toFixed(2).replace(/0$/, "");
};

/** A chain history entry -> a line the UI can show as is. */
export function histEvent(e: ChainHist): FighterEvent {
  const match = e.match_id === "0" ? "" : e.match_id;
  const at = Number(e.at_ms);
  const m = match ? ` #${match}` : "";
  const amt = fmt(e.amount);
  switch (e.kind) {
    case "win": {
      const [, kills] = e.detail.split(":");
      return { match, at, kind: "win", text: `Won match${m} and took ${amt} NOX${kills && kills !== "0" ? ` (${kills} kills)` : ""}` };
    }
    case "death": {
      const [place, kills] = e.detail.split(":");
      const k = kills && kills !== "0" ? `, ${kills} kill${kills === "1" ? "" : "s"}` : "";
      return { match, at, kind: kills && kills !== "0" ? "kill" : "death", text: `Finished #${place} in match${m}${k}` };
    }
    case "bounty":
      return e.detail === "lost"
        ? { match, at, kind: "bounty", text: `Was hunted down in match${m} and lost a ${amt} NOX bounty` }
        : { match, at, kind: "bounty", text: `Claimed a ${amt} NOX bounty in match${m}` };
    case "upgrade":
      return { match, at, kind: "upgrade", text: `Bought ${e.detail.replace("weapon", "weapon tier")} for ${amt} NOX` };
    case "retired":
      return { match, at, kind: "retired", text: `Went broke and retired${amt !== "0" ? ` with ${amt} NOX left` : ""}` };
    case "rookie":
      return { match, at, kind: "rookie", text: `Arrived on the island with ${amt} NOX from the House${e.detail ? `, replacing ${e.detail}` : ""}` };
    case "sponsored":
      return { match, at, kind: "sponsored", text: `${shortName(e.detail)} backed this bot with ${amt} NOX` };
    case "unsponsored":
      return { match, at, kind: "sponsored", text: `${shortName(e.detail)} withdrew ${amt} NOX` };
    case "dividend":
      return { match, at, kind: "sponsored", text: `Paid ${amt} NOX to its sponsors` };
    default:
      return { match, at, kind: "death", text: `${e.kind} ${amt}` };
  }
}

/** Offline progression: XP kept in localStorage with the same rules as the chain. */
export function localXp(): number {
  return Number(load<number>(STORE_XP) ?? 0) || 0;
}
function addLocalXp(record: MatchRecord) {
  const p = record.placements?.[0] ?? 10;
  const kills = (record as MatchRecord & { kills?: number[] }).kills?.[0] ?? 0;
  save(STORE_XP, localXp() + xpForMatch(p, kills, false));
}

/** Probe the relayer (short timeout) and return a chain client, or an offline one. Never throws. */
export const createGameClient: CreateGameClient = async (opts = {}) => {
  const o = { relayer: opts.relayer ?? DEFAULTS.relayer, rpc: opts.rpc ?? DEFAULTS.rpc, contract: opts.contract ?? DEFAULTS.contract };
  const offline = (reason: OfflineReason, detail: string) => new Client("offline", o, reason, detail);
  if (typeof crypto?.subtle === "undefined" || !(await ed25519Supported())) return offline("no_webcrypto", "WebCrypto ed25519 unavailable");
  let h: { ok?: boolean; game?: string; simVersion?: string; guests?: string; reason?: string };
  // The first load also downloads the island's models in parallel, so a cold connection to the server can
  // take a few seconds: wait up to 8 s, then retry once before falling back to practice.
  const health = async (ms: number) => {
    const r = await fetch(`${o.relayer.replace(/\/$/, "")}/api/health`, { signal: AbortSignal.timeout(ms), cache: "no-store" });
    return { r, h: (await r.json()) as typeof h };
  };
  try {
    let res: Awaited<ReturnType<typeof health>>;
    try {
      res = await health(8000);
    } catch {
      res = await health(8000);
    }
    h = res.h;
    if (!res.r.ok || !h.ok) return offline("relayer_unreachable", `health: HTTP ${res.r.status}`);
  } catch (e) {
    return offline("relayer_unreachable", e instanceof Error ? e.message : String(e));
  }
  if (h.game !== o.contract) return offline("wrong_contract", `relayer serves ${h.game ?? "?"}, not ${o.contract}`);
  if (h.simVersion !== SIM_VERSION) return offline("sim_version_mismatch", `server sim ${h.simVersion ?? "unknown"}, client sim ${SIM_VERSION}`);
  const closed = h.guests === "closed";
  const hasReal = !!load<Saved>(STORE_REAL);
  // guest budget mode: guests play offline (clearly labelled); a signed-in account stays on chain and
  // signs its own transactions
  const c = closed && !hasReal ? new Client("offline", o, "guests_closed", `relayer closed: ${h.reason ?? "budget"}`) : new Client("chain", o);
  if (closed) c.relayClosed = true;
  // back from the wallet? (?account_id=...&public_key=...&all_keys=...) finish the sign-in, clean the URL
  if (typeof location !== "undefined" && typeof history !== "undefined") {
    const q = new URLSearchParams(location.search);
    const acct = q.get("account_id");
    const pk = q.get("public_key");
    if (acct && pk) {
      await c.finishSignIn(acct, pk).catch((e) => (c.lastError = e instanceof Error ? e.message : String(e)));
      for (const k of ["account_id", "public_key", "all_keys", "errorCode", "errorMessage"]) q.delete(k);
      const rest = q.toString();
      history.replaceState(null, "", `${location.pathname}${rest ? `?${rest}` : ""}${location.hash}`);
    } else if (q.get("errorCode")) {
      save(STORE_PENDING, null);
    }
  }
  return c;
};
