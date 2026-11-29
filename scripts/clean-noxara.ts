// Wind-down step 4 (2026-11-29): replace the game contract on `noxara.near` with the tiny clean-up program
// (contracts/cleaner/cleaner.wat), remove all of the contract's state and send the account's NEAR, minus KEEP, to
// `zhasik.near`, in ONE all-or-nothing transaction signed by noxara.near:
//   [DeployContract(cleaner), FunctionCall(clean, beneficiary + keep + every state key)]
// The name noxara.near and its full-access key are kept. If anything fails, the transaction reverts and the game
// contract and its state stay exactly as they were.
//
//   node scripts/clean-noxara.ts                        # dry run: reads NO key, sends nothing
//   node scripts/clean-noxara.ts --check-key            # finds the key in the legacy keychain, prints only the PUBLIC key
//   BR_MAINNET_YES=yes node scripts/clean-noxara.ts --send
//
// Rehearsal (sandbox / testnet): --rehearse with REHEARSE_RPC, REHEARSE_NETWORK, REHEARSE_ACCOUNT,
// REHEARSE_BENEFICIARY, REHEARSE_KEY (a private key, set only in the rehearsal shell), optional REHEARSE_CODE_HASH.
// The mainnet ids, code hash and beneficiary below can't be overridden. Never prints key material.
import { Near, InMemoryKeyStore, parseKey } from "near-kit";
import binaryen from "binaryen";
import { base58 } from "@scure/base";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const has = (f: string) => process.argv.includes(`--${f}`);
const R = has("rehearse");
const NETWORK = R ? process.env.REHEARSE_NETWORK! : "mainnet";
const RPC = R ? process.env.REHEARSE_RPC! : "https://free.rpc.fastnear.com";
const ACCOUNT = R ? process.env.REHEARSE_ACCOUNT! : "noxara.near";
const BENEFICIARY = R ? process.env.REHEARSE_BENEFICIARY! : "zhasik.near";
/** live code on mainnet: the reviewed season-extension release (docs/MAINNET.md §6) */
const EXPECT_CODE_HASH = R ? process.env.REHEARSE_CODE_HASH ?? null : "3zndndRVT2kNgncJq6CfYTSyjw4Jeo6dQvKqjHq9ng48";
/** sha256 of the cleaner built from contracts/cleaner/cleaner.wat with binaryen 123 */
const CLEANER_SHA256 = "c27618d40caf8c4db02ff909e8e61ee710588c04dddc670b82d3125d820cc1a4";
/** NEAR left on noxara.near: its storage after the clean-up (~1 KB = ~0.01 NEAR) plus a margin */
const KEEP = 15n * 10n ** 21n; // 0.015 NEAR
const GAS = "20 Tgas"; // measured 10.4 Tgas in the sandbox copy; more prepaid gas only parks NEAR (pessimistic price) until the refund
if (R && !(NETWORK && RPC && ACCOUNT && BENEFICIARY && process.env.REHEARSE_KEY)) throw new Error("--rehearse needs REHEARSE_NETWORK, REHEARSE_RPC, REHEARSE_ACCOUNT, REHEARSE_BENEFICIARY, REHEARSE_KEY");
if (R && NETWORK === "mainnet") throw new Error("--rehearse is for sandbox / testnet only");

type Acct = { amount: string; locked: string; code_hash: string; storage_usage: number };
async function rpc<T>(method: string, params: unknown): Promise<T> {
  const r = (await (await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) })).json()) as { result?: T; error?: unknown };
  if (r.result === undefined) throw new Error(`RPC ${method}: ${JSON.stringify(r.error)}`);
  return r.result;
}
const q = <T>(p: Record<string, unknown>) => rpc<T>("query", { finality: "final", ...p });
const account = async (id: string) => q<Acct>({ request_type: "view_account", account_id: id }).catch((e: Error) => (/UNKNOWN_ACCOUNT/.test(e.message) ? null : Promise.reject(e)));
const state = async (id: string) => (await q<{ values: { key: string; value: string }[] }>({ request_type: "view_state", account_id: id, prefix_base64: "" })).values;
const fullKeys = async (id: string) => (await q<{ keys: { public_key: string; access_key: { permission: unknown } }[] }>({ request_type: "view_access_key_list", account_id: id })).keys.filter((k) => k.access_key.permission === "FullAccess").map((k) => k.public_key);
const fmt = (y: bigint) => `${(Number(y / 10n ** 18n) / 1e6).toFixed(6)} NEAR`;

// ---- the cleaner (built here, pinned)
const mod = binaryen.parseText(fs.readFileSync(path.join(import.meta.dirname, "..", "contracts", "cleaner", "cleaner.wat"), "utf8"));
if (!mod.validate()) throw new Error("cleaner.wat does not validate");
const cleaner = mod.emitBinary();
const cleanerSha = crypto.createHash("sha256").update(cleaner).digest();
if (cleanerSha.toString("hex") !== CLEANER_SHA256) throw new Error(`cleaner sha256 ${cleanerSha.toString("hex")} != pinned ${CLEANER_SHA256}`);
const cleanerHash = base58.encode(cleanerSha);

// ---- read-only checks (every mode)
const a = await account(ACCOUNT);
const ben = await account(BENEFICIARY);
if (!a) throw new Error(`${ACCOUNT} does not exist`);
if (!ben) throw new Error(`beneficiary ${BENEFICIARY} does not exist: refusing`);
if (BigInt(a.locked) !== 0n) throw new Error(`${ACCOUNT} has a staked balance: refusing`);
if (EXPECT_CODE_HASH && a.code_hash !== EXPECT_CODE_HASH) throw new Error(`${ACCOUNT} runs code ${a.code_hash}, expected ${EXPECT_CODE_HASH}: refusing`);
const keys = await fullKeys(ACCOUNT);
const values = await state(ACCOUNT);
const stateBytes = values.reduce((s, v) => s + Buffer.from(v.key, "base64").length + Buffer.from(v.value, "base64").length + 40, 0);
const balance = BigInt(a.amount);
if (balance <= KEEP + 10n ** 21n) throw new Error(`${ACCOUNT} balance ${fmt(balance)} is too small`);
console.log(JSON.stringify({
  network: NETWORK,
  account: ACCOUNT,
  beneficiary: BENEFICIARY,
  [`${ACCOUNT} balance`]: fmt(balance),
  [`${BENEFICIARY} balance`]: fmt(BigInt(ben.amount)),
  code_hash_now: a.code_hash,
  storage_usage_now: a.storage_usage,
  state_keys: values.length,
  state_bytes_incl_overhead: stateBytes,
  full_access_keys_on_chain: keys,
  cleaner: { bytes: cleaner.length, sha256: CLEANER_SHA256, code_hash: cleanerHash },
  keep_on_account: fmt(KEEP),
  // NEAR parks the prepaid gas at a pessimistic price (~10x for 20 Tgas = 0.02 NEAR) while the call runs; the refund
  // lands back on the account afterwards (rehearsals: ~0.035 NEAR left, 0.0211 less to the beneficiary)
  expected_to_beneficiary: `about ${fmt(balance - KEEP - 2n * 10n ** 22n - 10n ** 21n)}`,
  expected_left_on_account: "about 0.035 NEAR (keep + gas refund; storage needs 0.00978)",
  steps: [`ONE tx signed by ${ACCOUNT}: DeployContract(cleaner, ${cleaner.length} B) + clean(${values.length} keys, keep ${fmt(KEEP)}) -> transfer to ${BENEFICIARY}`],
}, null, 2));
if (!has("check-key") && !has("send")) {
  console.log("dry run: no key read, nothing sent");
  process.exit(0);
}

// ---- the key
function keychainCandidates(): string[] {
  const base = path.join(os.homedir(), `.near-credentials/${NETWORK}`);
  const out: string[] = [];
  const single = path.join(base, `${ACCOUNT}.json`);
  if (fs.existsSync(single)) out.push(JSON.parse(fs.readFileSync(single, "utf8")).private_key as string);
  const dir = path.join(base, ACCOUNT);
  if (fs.existsSync(dir) && fs.statSync(dir).isDirectory())
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".json")).sort()) out.push(JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")).private_key as string);
  return out;
}
const cands = R ? [process.env.REHEARSE_KEY!] : keychainCandidates();
const secret = cands.find((k) => keys.includes(parseKey(k).publicKey.toString()));
if (!secret) throw new Error(`none of the ${cands.length} local key(s) is a full-access key of ${ACCOUNT} on chain`);
const pub = parseKey(secret).publicKey.toString();
console.log(`signer key: ${pub} (full access on ${ACCOUNT})`);
if (has("check-key")) {
  console.log("check-key OK: nothing sent");
  process.exit(0);
}

// ---- send
if (!R && process.env.BR_MAINNET_YES !== "yes") throw new Error("mainnet needs BR_MAINNET_YES=yes");
// state is re-read right before sending, so a late change can't leave a key behind
const fresh = await state(ACCOUNT);
const ben8 = Buffer.from(BENEFICIARY);
const keep16 = Buffer.alloc(16);
keep16.writeBigUInt64LE(KEEP & ((1n << 64n) - 1n), 0);
keep16.writeBigUInt64LE(KEEP >> 64n, 8);
const parts: Buffer[] = [Buffer.alloc(4), ben8, keep16];
parts[0].writeUInt32LE(ben8.length);
for (const v of fresh) {
  const k = Buffer.from(v.key, "base64");
  const len = Buffer.alloc(4);
  len.writeUInt32LE(k.length);
  parts.push(len, k);
}
const input = new Uint8Array(Buffer.concat(parts));
if (input.length > 260_000) throw new Error(`input ${input.length} B is over the cleaner's 260,000 B limit`);
const ben0 = BigInt((await account(BENEFICIARY))!.amount);
const near = new Near({ network: NETWORK as "mainnet", rpcUrl: RPC, keyStore: new InMemoryKeyStore({ [ACCOUNT]: secret }) });
const o = await near.transaction(ACCOUNT).deployContract(ACCOUNT, cleaner).functionCall(ACCOUNT, "clean", input, { gas: GAS }).send({ waitUntil: "FINAL" });
const hash = o.transaction.hash;
console.log(`tx: ${hash}`);
const status = (o as unknown as { status: Record<string, unknown> }).status;
if (!status || "Failure" in status) {
  console.log(`FAILED, nothing changed: ${JSON.stringify(status)}`);
  process.exit(1);
}
await new Promise((r) => setTimeout(r, 4000)); // the transfer and the gas refund land in the next blocks
const a1 = (await account(ACCOUNT))!;
const left = await state(ACCOUNT);
const ben1 = BigInt((await account(BENEFICIARY))!.amount);
const keys1 = await fullKeys(ACCOUNT);
const report = {
  [`${ACCOUNT} code is the cleaner`]: a1.code_hash === cleanerHash,
  [`${ACCOUNT} state keys left`]: left.length,
  [`${ACCOUNT} storage_usage`]: a1.storage_usage,
  [`${ACCOUNT} balance`]: `${fmt(balance)} -> ${fmt(BigInt(a1.amount))}`,
  [`${ACCOUNT} full-access key kept`]: keys1.includes(pub),
  [`${BENEFICIARY}`]: `${fmt(ben0)} -> ${fmt(ben1)}`,
  received: fmt(ben1 - ben0),
};
console.log(JSON.stringify(report, null, 2));
if (a1.code_hash !== cleanerHash || left.length !== 0 || !keys1.includes(pub) || ben1 <= ben0) process.exit(1);
