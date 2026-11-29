// Wind-down step 2 (2026-11-29): delete the mainnet relayer account `relay.noxara.near` and send its whole
// balance to the owner's wallet `zhasik.near`. Both ids are fixed here on purpose (nothing to mistype).
//
//   node scripts/delete-relay.ts                     # dry run: reads NO key, sends nothing, prints the plan
//   node scripts/delete-relay.ts --check-key         # reads .env.mainnet, prints only the PUBLIC key, sends nothing
//   BR_MAINNET_YES=yes node scripts/delete-relay.ts --send   # ONE tx: DeleteAccount(beneficiary zhasik.near)
//
// Refuses unless: the beneficiary exists (NEAR burns the balance if it doesn't), the relay has no contract code
// and no staked balance, and the key in .env.mainnet is a FULL-ACCESS key of relay.noxara.near on chain.
// Never prints key material.
import { Near, InMemoryKeyStore, parseKey } from "near-kit";
import fs from "node:fs";
import path from "node:path";

const has = (f: string) => process.argv.includes(`--${f}`);
// --testnet: rehearsal of this exact script on a throwaway testnet account (REHEARSE_RELAY, REHEARSE_BENEFICIARY,
// REHEARSE_ENV); the mainnet ids below can't be overridden.
const TESTNET = has("testnet");
const NETWORK = TESTNET ? "testnet" : "mainnet";
const RELAY = TESTNET ? process.env.REHEARSE_RELAY! : "relay.noxara.near";
const BENEFICIARY = TESTNET ? process.env.REHEARSE_BENEFICIARY! : "zhasik.near";
const RPC = TESTNET ? "https://test.rpc.fastnear.com" : "https://free.rpc.fastnear.com";
const EXPLORER = TESTNET ? "https://testnet.nearblocks.io" : "https://nearblocks.io";
const ENV_FILE = TESTNET ? process.env.REHEARSE_ENV! : path.join(import.meta.dirname, "..", ".env.mainnet");
if (TESTNET && !(RELAY?.endsWith(".testnet") && BENEFICIARY?.endsWith(".testnet") && ENV_FILE)) throw new Error("--testnet needs REHEARSE_RELAY, REHEARSE_BENEFICIARY (both *.testnet) and REHEARSE_ENV");
const EMPTY_CODE = "11111111111111111111111111111111";

type Acct = { amount: string; locked: string; code_hash: string; storage_usage: number };
async function query<T>(params: Record<string, unknown>): Promise<T | null> {
  const r = (await (await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "query", params: { finality: "final", ...params } }) })).json()) as { result?: T; error?: { cause?: { name?: string } } };
  if (r.result) return r.result;
  if (r.error?.cause?.name === "UNKNOWN_ACCOUNT") return null;
  throw new Error(`RPC error: ${JSON.stringify(r.error)}`);
}
const account = (id: string) => query<Acct>({ request_type: "view_account", account_id: id });
const near = (yocto: string) => (Number(BigInt(yocto) / 10n ** 18n) / 1e6).toFixed(6);

// ---- read-only checks (every mode)
const relay = await account(RELAY);
const ben = await account(BENEFICIARY);
if (!relay) throw new Error(`${RELAY} does not exist (already deleted?)`);
if (!ben) throw new Error(`beneficiary ${BENEFICIARY} does not exist: refusing (the balance would be burned)`);
if (relay.code_hash !== EMPTY_CODE) throw new Error(`${RELAY} has contract code: refusing`);
if (BigInt(relay.locked) !== 0n) throw new Error(`${RELAY} has a staked balance: refusing`);
const keys = (await query<{ keys: { public_key: string; access_key: { permission: unknown } }[] }>({ request_type: "view_access_key_list", account_id: RELAY }))!.keys;
const fullKeys = keys.filter((k) => k.access_key.permission === "FullAccess").map((k) => k.public_key);
console.log(JSON.stringify({
  network: NETWORK,
  delete: RELAY,
  beneficiary: BENEFICIARY,
  [`${RELAY} balance`]: `${near(relay.amount)} NEAR`,
  [`${BENEFICIARY} balance`]: `${near(ben.amount)} NEAR`,
  [`${RELAY} full-access keys on chain`]: fullKeys,
  steps: [`ONE tx signed by ${RELAY}: DeleteAccount(beneficiary ${BENEFICIARY})`],
}, null, 2));
if (!has("check-key") && !has("send")) {
  console.log("dry run: no key read, nothing sent");
  process.exit(0);
}

// ---- the key (check-key and send)
const env = fs.readFileSync(ENV_FILE, "utf8");
const envAcct = /^RELAYER_ACCOUNT_ID=(.*)$/m.exec(env)?.[1].trim();
if (envAcct !== RELAY) throw new Error(`env file RELAYER_ACCOUNT_ID is "${envAcct}", expected ${RELAY}`);
const secret = /^RELAYER_PRIVATE_KEY=(.*)$/m.exec(env)?.[1].trim();
if (!secret) throw new Error(".env.mainnet has no RELAYER_PRIVATE_KEY");
const pub = parseKey(secret).publicKey.toString();
if (!fullKeys.includes(pub)) throw new Error(`the key in .env.mainnet (${pub}) is not a full-access key of ${RELAY} on chain`);
console.log(`signer key: ${pub} (full access on ${RELAY})`);
if (has("check-key")) {
  console.log("check-key OK: nothing sent");
  process.exit(0);
}

// ---- send
if (!TESTNET && process.env.BR_MAINNET_YES !== "yes") throw new Error("mainnet needs BR_MAINNET_YES=yes");
const client = new Near({ network: NETWORK, rpcUrl: RPC, keyStore: new InMemoryKeyStore({ [RELAY]: secret }) });
const o = await client.transaction(RELAY).deleteAccount({ beneficiary: BENEFICIARY }).send({ waitUntil: "FINAL" });
console.log(`DeleteAccount tx: ${o.transaction.hash}  ${EXPLORER}/txns/${o.transaction.hash}`);
for (let i = 0; i < 10; i++) {
  if (!(await account(RELAY))) break;
  await new Promise((r) => setTimeout(r, 2000));
}
const relayAfter = await account(RELAY);
const benAfter = (await account(BENEFICIARY))!;
console.log(JSON.stringify({
  [`${RELAY} deleted`]: relayAfter === null,
  [`${BENEFICIARY} before`]: `${near(ben.amount)} NEAR`,
  [`${BENEFICIARY} after`]: `${near(benAfter.amount)} NEAR`,
  received: `${near((BigInt(benAfter.amount) - BigInt(ben.amount)).toString())} NEAR`,
}, null, 2));
if (relayAfter !== null) process.exit(1);
