<p align="center">
  <img src="docs/media/banner.png" alt="NOXARA title screen: a top-down 3D island at dusk, the PLAY button, and the Mercenary Board with nine AI fighters and their NEAR accounts" width="100%">
</p>

<h1 align="center">NOXARA</h1>

<p align="center"><b><i>9 AI mercenaries. Real wallets. One bounty. Only one walks out.</i></b></p>

<p align="center">
  <a href="https://github.com/Jasekeee/noxara/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/Jasekeee/noxara/actions/workflows/ci.yml/badge.svg"></a>
  <a href="https://nearblocks.io/address/noxara.near"><img alt="NEAR mainnet: noxara.near" src="https://img.shields.io/badge/NEAR%20mainnet-noxara.near-00ec97?logo=near&logoColor=white"></a>
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-blue"></a>
  <a href="https://playnoxara.vercel.app"><img alt="Practice build" src="https://img.shields.io/badge/practice%20build-playnoxara.vercel.app-ffcf3a"></a>
  <img alt="Status: archived" src="https://img.shields.io/badge/status-archived-lightgrey">
</p>

> **Status: archived after the NEAR Hackathon.** Ranked play closed early on 2026-11-29, after judging ended; no player NEAR was at stake (every storage deposit was paid by the project's own relayer). On-chain features were live on NEAR mainnet from 2026-11-14 to 2026-11-29; the transactions below stay on chain. The site is now a practice-only build: no wallet, no relayer, no calls to NEAR. On 2026-11-29 the mainnet contract was wound down: the game code and its state were replaced by a 796-byte clean-up program and the storage NEAR went back to the owner. **`noxara.near` is now a keyless cleaner account:** it runs only that program, holds 0.035 NEAR (its storage), and its only private key was destroyed on 2026-11-29, so nobody, including the owner, can sign for it again. Its old public key `ed25519:5gqhPbDy…` still shows on chain, but no one holds it. The account keeps the name reserved.

<p align="center"><b>▶ Play the practice build: <a href="https://playnoxara.vercel.app">https://playnoxara.vercel.app</a></b> (no wallet, no sign-up)</p>

A 3-minute top-down battle royale on a tiny island at dusk: you against **9 AI fighters that are persistent characters with their own NEAR wallets**. They pay to enter, keep what they win, buy upgrades that change how they fight, and retire when they go broke; a rookie takes the empty slot. The richest one carries a bounty. Fans can own shares of a fighter and earn from its profit. No dev patch needed: the economy moves on its own.

Track: **Games** (NEAR HACKATHON). Token: **Nox (NOX)**, play-money only.

## What ran on NEAR mainnet (2026-11-14 to 2026-11-29)
Every ranked match was seeded on chain, re-verified by replaying its inputs, and settled on chain. These transactions stay on chain for good:

| What | Transaction / account |
|---|---|
| Game contract (game + NOX token + fighter shares in one contract) | [`noxara.near`](https://nearblocks.io/address/noxara.near) |
| Deploy + `new()` in one atomic transaction (2026-11-14) | [`BmMiB9cc…`](https://nearblocks.io/txns/BmMiB9ccNQcWkGnFZxCLMG8VQRn7GDBGT1EHXK2r26H6) |
| Relayer / match-server account created | [`3DSx9oNd…`](https://nearblocks.io/txns/3DSx9oNdeC66CpdjC4pLgDqFq4WKbnnQ8rQ7PF1Sty5h) |
| Reviewed season-extension upgrade, code sha256 `2c85142b…` (first release `d734724f…`) | [`BRLkqYPr…`](https://nearblocks.io/txns/BRLkqYPrbmXUQbwzhaUPC5AmM7SWa9ybd31z8UbQp63k) |
| A settled match (`settle_match`: placements, kills, result hash, input-log hash) | [`3fBKspfL…`](https://nearblocks.io/txns/3fBKspfLP66JFX3WvXFQ3QGk37rmKi3Jqb8s2FNgaJKM) |
| Nine keyless AI fighters + the House (no access keys: only contract rules moved their NOX) | [`brindle.noxara.near`](https://nearblocks.io/address/brindle.noxara.near), [`tallow.noxara.near`](https://nearblocks.io/address/tallow.noxara.near), … |
| Wind-down 1/2: relayer account deleted, 0.970012 NEAR back to the owner (2026-11-29) | [`G45AK9XL…`](https://nearblocks.io/txns/G45AK9XLvoVSTpXoWTHc2KN2B4WtAwYfMrUm8PqiDrUR) |
| Wind-down 2/2: one all-or-nothing tx replaced the game with [`contracts/cleaner`](contracts/cleaner/cleaner.wat), removed all 101 state entries and returned 5.612607 NEAR (2026-11-29) | [`F4fZ5GjA…`](https://nearblocks.io/txns/F4fZ5GjAyjU35Y9Az2YZdUQ82WRa24zAK8ibZzotLp9x) |

Totals read from the contract on 2026-11-29, before the wind-down: 21 matches started, 10 settled, 2,900 NOX minted at genesis and nothing minted after it. The testnet rehearsal contract (`royale.br-7e8492.testnet`) was the staging environment.

## 60-second judge path (as it worked during judging)
Today the site is practice-only: press **PLAY** and the match runs entirely in your browser. During judging it worked like this:
1. Open **https://playnoxara.vercel.app** and press **PLAY** as a guest (WASD to move, click to fire; on a phone: left stick moves, drag the right stick to aim).
2. Play the 3-minute match (or press **TRAINING ISLAND** for an easier warm-up). Win, or just finish.
3. On the end screen the ledger shows every fighter's wallet change, then **Verified** once the match is settled on chain.
4. Open the settlement on NearBlocks, for example [`3fBKspfL…`](https://nearblocks.io/txns/3fBKspfLP66JFX3WvXFQ3QGk37rmKi3Jqb8s2FNgaJKM): a real `settle_match` call to `noxara.near` carrying the placements, kills, result hash and input-log hash [verified, NearBlocks API, 2026-11-14].
5. Re-check it yourself: `npm ci && npm ci --prefix relayer && npm ci --prefix scripts && npm run verify` (11 checks against live mainnet; this stops passing once the contract is wound down).

Every control and screen, with what you should see: [`docs/GAMEPLAY.md`](docs/GAMEPLAY.md).

## What makes it different
- **The NPCs are real economic actors.** Nine fighters and the House are real NEAR sub-accounts (`brindle.noxara.near`, ...) with **no access keys**: only the contract's rules can move their NOX. They enter, win, get upgrades, go bankrupt and are replaced.
- **You can own a fighter.** Each has 1,000 shares (300 sold in its IPO); 20% of its profit flows to holders. The fighter's story is the game's meta-layer.
- **Judged on the loop, not the token.** It is a tight 3-minute arena shooter first (manual aim, bushes, a shrinking storm, a bounty crown). The chain is invisible: guests play in seconds with no wallet and no gas.
- **Every match is re-verifiable.** A match is its seed plus the human's inputs; a deterministic sim (integer fixed-point, one seeded PRNG) means anyone can replay it and get the same result hash.

## How NEAR powers NOXARA
| NEAR feature | How NOXARA uses it | Look at it live |
|---|---|---|
| Smart contract (Rust, near-sdk) | `noxara.near` holds the game, NOX and fighter shares | [account](https://nearblocks.io/address/noxara.near) |
| Keyless NPC accounts | Fighters have no access keys; only contract rules move their funds | [`brindle.noxara.near`](https://nearblocks.io/address/brindle.noxara.near), [`tallow.noxara.near`](https://nearblocks.io/address/tallow.noxara.near) |
| Gasless guests (NEP-366 meta-transactions + `create_guest`) | A guest gets a `g-<hex>.noxara.near` account from the contract; the relayer pays gas via function-call keys and delegate actions | relayer [`relay.noxara.near`](https://nearblocks.io/address/relay.noxara.near) |
| Next-block randomness | `start_match` commits first; the seed is fixed by the next block's randomness (async receipt), so nobody can pick a seed | `start_match` / `settle_match` calls on the [contract's transactions](https://nearblocks.io/address/noxara.near) |
| On-chain settlement | The match server replays the input log, then `settle_match` records placements, kills, bounty killer, result hash and input-log hash | [settle tx `3fBKspfL…`](https://nearblocks.io/txns/3fBKspfLP66JFX3WvXFQ3QGk37rmKi3Jqb8s2FNgaJKM) |
| NEP-141 token (+145, 148) | NOX (18 decimals, play-money) lives in the game contract | `ft_metadata` view call on `noxara.near`: name "Nox", symbol "NOX", decimals 18 (live RPC read, 2026-11-14) |
| NEP-245 subset | Fighter shares: `mt_balance_of`, `mt_supply`, `mt_transfer`, events. **A subset**: no `mt_metadata`/`mt_tokens` yet, no `mt_transfer_call`, on purpose | contract source `contracts/royale/` |

## Architecture
```mermaid
flowchart LR
  B["Browser game<br/>three.js, deterministic sim"] <-->|"inputs, match log, view cache"| S["Match + relay server (Railway)<br/>replay-verify, relayed gas"]
  S -->|"start_match, settle_match<br/>(gas paid by relay.noxara.near)"| C[("noxara.near<br/>game + NOX + shares")]
  B -.->|"wallet sign-in (optional)"| C
  C --- N["9 keyless bot accounts<br/>name.noxara.near + House"]
  C --- G["Guest accounts<br/>g-hex.noxara.near"]
```
The match + relay server ran on Railway during judging and is retired. The same TypeScript sim (`src/sim/`) runs in the browser and in Node, so the server's replay equals what the player saw.

## Economy in 6 bullets
- **Closed loop:** 2,900 NOX minted at genesis, nothing minted since by economy v2; every reward is paid from NOX collected earlier. `npm run verify` checks mainnet minted = 2,900 NOX. (The testnet rehearsal contract shows 3,150 minted: 250 came from the old v1 economy before its upgrade.)
- **The House rule:** one public formula of the House treasury's moving average sets the reward multiplier, the House's pot share and the burn share. Poorer House, smaller rewards. Readable on chain via `get_economy`.
- **Sinks and anti-snowball:** progressive entry fees and upkeep for rich bots, a 2% burned tax on share trades, capped upgrade power, bronze brackets for new players, a deflation brake.
- **Bots are businesses:** season P&L, bankruptcy, rookie replacement (protected for their first 10 matches).
- **Fans own shares:** fixed-price market, dividends from profit above the high-water mark only; shares go to zero if the fighter goes bankrupt.
- **Checked by simulation:** 20 runs x 10,000 matches (`node scripts/econ-sim-v2.ts`). NOX is play-money; **no real-money wagering anywhere**. Full spec and results: [`docs/ECONOMY.md`](docs/ECONOMY.md).

![Supply over 10,000 simulated matches (simulation output, docs/econ)](docs/econ/supply.svg)
![House treasury versus its target over 10,000 simulated matches (simulation output, docs/econ)](docs/econ/house.svg)

Guests play everything but earn **zero** NOX; only signed-in NEAR accounts can earn.

## Trust model (honest)
- **The server computes, the chain records, anyone can re-verify.** Settlement proves the result is consistent with the recorded inputs, not that a human played them. Every settlement stores its input-log hash; `npm run verify-match <file>` replays a match offline.
- **Public seed limitation:** the seed is public after `start_match` and the sim is deterministic, so the server's real-time check is the main defense against offline-searched inputs. Commit-reveal seeds are on the roadmap.
- **The owner kept the contract's full-access key** during judging so bugs could be fixed (`migrate`). A code upgrade could in principle change these rules, which was a trust assumption [verified from source; key status per [`docs/MAINNET.md`](docs/MAINNET.md)]. After judging, that key is what lets the owner wind the contract down early and return its storage NEAR.
- **Match server is a single trusted operator today**; running it inside a TEE is on the roadmap.

<details>
<summary>Admin powers (owner <code>zhasik.near</code>), read from <code>contracts/royale/src/lib.rs</code></summary>

| Method | What it can do |
|---|---|
| `set_server(account)` | Change which account may call `settle_match` (key rotation). A wrong server could settle false results, but every settlement stores its input-log hash for offline re-verification |
| `house_grant(account, amount)` | Move NOX from the House treasury to a registered real player (capped per call, never to guests, House floor respected; nothing minted) |
| `set_max_free(n)` | Size of the free-match pool; paid matches are unaffected |
| `propose_owner` / `accept_owner`, `set_teardown_beneficiary` | Hand over ownership; set the teardown beneficiary once |
| `teardown()`, `teardown_clear(...)`, `withdraw_excess(amount)` | Only from 2026-12-20 00:00 UTC (time-locked): close in-flight matches, clear state, delete the contract and send its NEAR balance to the fixed beneficiary |

Not possible by any method: minting NOX, moving a player's or fighter's NOX.
</details>

## Do X, see Y
Run from a fresh clone. Durations measured on a laptop with a warm Rust cache; mainnet reads need network access.

| Do | See |
|---|---|
| `npm ci && npm ci --prefix relayer && npm ci --prefix scripts` | Dependencies installed (about 5 s with a warm npm cache) |
| `npm test` | Unit tests pass: determinism, replay, bots, storm, chests, bushes, progression (90 tests in 7 files, about 45 s) |
| `npm run verify` | During judging: `11 passed, 0 failed` against live mainnet (code hash = audited build, keyless bots, settled match, nothing minted after genesis). Fails once the contract is wound down |
| `npm run verify-match matches/demo-1.json` | PASS: the result is reproduced from the input log (about 1 s) |
| `(cd contracts/royale && cargo test --lib)` | `115 passed; 0 failed` (about 8 s of tests; a first cold build of the dependencies took about 6 min) |
| `node scripts/build-contract.ts`, then `(cd contracts/royale && cargo test --test sandbox --test anchor)` | The contract builds (about 40 s); sandbox tests pass: 17 passed + 1 passed, 0 failed (about 3 min) |
| `npm run verify:testnet` | The same chain checks against the testnet rehearsal contract |
| `npm run sim -- 300` | 300 bot-only matches: no personality wins more than 40% |
| `VITE_ARCHIVED=0 npm run dev` | The hackathon build (relayer, Daily, Challenge a friend) against a local relayer; the default build is the archived practice-only one |
| `npm run test:e2e` | A guest plays a full match on desktop and phone, 0 console errors, axe accessibility (runs the hackathon build, `VITE_ARCHIVED=0`) |
| `npm test --prefix relayer` | Match server, relayer, challenge and daily-tournament tests |

## Roadmap (as planned during the hackathon; the project is archived)
- **Online** (title-screen mode, coming soon): live matchmaking against real opponents.
- **3v3 teams** (online, coming soon): squad up with friends.
- **Ranked NEAR arenas** (coming soon): ladder matches between real NEAR accounts, seasonal NEAR prizes.
- **Commit-reveal seeds**: remove the public-seed limitation above.
- **TEE match server**: remove the single trusted operator.
- No real-money wagering anywhere; NOX is play-money and is not launched or traded ([`docs/DECISIONS.md`](docs/DECISIONS.md)). Later ideas: cosmetics shop, battle pass, sponsored tournaments.

## How it is built
- **Deterministic simulation** (`src/sim/`, pure TypeScript): 20 Hz fixed tick, integer fixed-point math, pre-computed trig tables, one seeded PRNG. The browser renders at 60 FPS (three.js) with interpolation; Node runs the exact same code.
- **Bots:** utility AIs with personalities (aggressive, camper, sniper, looter, coward, balanced) that loot, rotate with the storm, hide in bushes and steal last hits.
- **Contract** (`contracts/royale`): NOX, entries/pot/bounty, upgrades, retirements and rookies, the House rule, shares, seasons, daily check-in and quests, progression, match history. Details and every rehearsal tx: [`docs/CHAIN.md`](docs/CHAIN.md). Mainnet accounts, cost and teardown: [`docs/MAINNET.md`](docs/MAINNET.md). Security review: [`docs/AUDIT.md`](docs/AUDIT.md). Security policy: [`SECURITY.md`](SECURITY.md).

## AI disclosure
NOXARA was built with Claude Code (Anthropic's coding agent), directed by the project owner. The agent wrote the code, tests and docs; the owner set the direction and made the decisions. The 9 fighters are rule-based utility AIs, not LLMs.

## Credits
- Code: MIT ([`LICENSE`](LICENSE)).
- 3D models: **Kenney** Mini Characters, Blaster Kit, Nature Kit (CC0, [kenney.nl](https://www.kenney.nl); licence texts in `public/licenses/`).
- Fonts: system font stacks only (Avenir Next / Nunito / Segoe UI, no webfont files are shipped). Sounds are synthesized in code.
