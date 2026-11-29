;; noxara.near clean-up program (wind-down, 2026-11-29). Deployed and called in ONE transaction signed by
;; noxara.near: [DeployContract(this), FunctionCall(clean, input)]. It replaces the game contract (the name and
;; its full-access key are kept) and returns the account's NEAR to the owner.
;;
;; One method, `clean`, callable ONLY by the account itself (predecessor == current account). Input, raw bytes,
;; little-endian:
;;   u32 beneficiary_len | beneficiary | u128 keep (yoctoNEAR left on the account) | repeated: u32 key_len | key
;; It removes every given storage key, then sends (balance - keep) to the beneficiary from the same receipt.
;; Any problem panics, and a panic reverts the whole transaction (the old code and state stay as they were).
;; Built with binaryen (scripts/clean-noxara.ts pins the sha256 of the result).
(module
  (import "env" "input" (func $input (param i64)))
  (import "env" "register_len" (func $register_len (param i64) (result i64)))
  (import "env" "read_register" (func $read_register (param i64 i64)))
  (import "env" "current_account_id" (func $current_account_id (param i64)))
  (import "env" "predecessor_account_id" (func $predecessor_account_id (param i64)))
  (import "env" "storage_remove" (func $storage_remove (param i64 i64 i64) (result i64)))
  (import "env" "account_balance" (func $account_balance (param i64)))
  (import "env" "promise_batch_create" (func $promise_batch_create (param i64 i64) (result i64)))
  (import "env" "promise_batch_action_transfer" (func $promise_batch_action_transfer (param i64 i64)))
  (import "env" "panic_utf8" (func $panic_utf8 (param i64 i64)))
  ;; memory map: 0..63 messages, 64 current account id, 128 predecessor id, 192 balance u128, 208 amount u128,
  ;; 1024.. input (at most 260,000 bytes; 4 pages = 262,144)
  (memory 4)
  (data (i32.const 0) "not self")
  (data (i32.const 16) "bad input")
  (data (i32.const 32) "balance not above keep")

  (func $fail (param $ptr i64) (param $len i64)
    (call $panic_utf8 (local.get $len) (local.get $ptr))
    unreachable)

  (func (export "clean")
    (local $n i64) (local $i i32) (local $p i32) (local $end i32) (local $blen i32) (local $bp i32) (local $klen i32)
    (local $blo i64) (local $bhi i64) (local $klo i64) (local $khi i64)

    ;; 1. only the account itself may call (the owner's full-access key signs the transaction)
    (call $current_account_id (i64.const 0))
    (call $predecessor_account_id (i64.const 1))
    (local.set $n (call $register_len (i64.const 0)))
    (if (i32.or (i64.ne (local.get $n) (call $register_len (i64.const 1))) (i64.gt_u (local.get $n) (i64.const 64)))
      (then (call $fail (i64.const 0) (i64.const 8))))
    (call $read_register (i64.const 0) (i64.const 64))
    (call $read_register (i64.const 1) (i64.const 128))
    (local.set $i (i32.const 0))
    (block $same
      (loop $cmp
        (br_if $same (i32.ge_u (local.get $i) (i32.wrap_i64 (local.get $n))))
        (if (i32.ne (i32.load8_u offset=64 (local.get $i)) (i32.load8_u offset=128 (local.get $i)))
          (then (call $fail (i64.const 0) (i64.const 8))))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $cmp)))

    ;; 2. read the input
    (call $input (i64.const 2))
    (local.set $n (call $register_len (i64.const 2)))
    (if (i64.gt_u (local.get $n) (i64.const 260000)) (then (call $fail (i64.const 16) (i64.const 9))))
    (call $read_register (i64.const 2) (i64.const 1024))
    (local.set $p (i32.const 1024))
    (local.set $end (i32.add (i32.const 1024) (i32.wrap_i64 (local.get $n))))

    ;; header: beneficiary (2..64 bytes) and keep (u128)
    (if (i32.lt_u (i32.sub (local.get $end) (local.get $p)) (i32.const 4)) (then (call $fail (i64.const 16) (i64.const 9))))
    (local.set $blen (i32.load (local.get $p)))
    (local.set $p (i32.add (local.get $p) (i32.const 4)))
    (if (i32.or (i32.lt_u (local.get $blen) (i32.const 2)) (i32.gt_u (local.get $blen) (i32.const 64)))
      (then (call $fail (i64.const 16) (i64.const 9))))
    (if (i32.lt_u (i32.sub (local.get $end) (local.get $p)) (i32.add (local.get $blen) (i32.const 16)))
      (then (call $fail (i64.const 16) (i64.const 9))))
    (local.set $bp (local.get $p))
    (local.set $p (i32.add (local.get $p) (local.get $blen)))
    (local.set $klo (i64.load (local.get $p)))
    (local.set $khi (i64.load offset=8 (local.get $p)))
    (local.set $p (i32.add (local.get $p) (i32.const 16)))

    ;; 3. remove every given storage key
    (block $keys_done
      (loop $keys
        (br_if $keys_done (i32.ge_u (local.get $p) (local.get $end)))
        (if (i32.lt_u (i32.sub (local.get $end) (local.get $p)) (i32.const 4)) (then (call $fail (i64.const 16) (i64.const 9))))
        (local.set $klen (i32.load (local.get $p)))
        (local.set $p (i32.add (local.get $p) (i32.const 4)))
        (if (i32.gt_u (local.get $klen) (i32.sub (local.get $end) (local.get $p))) (then (call $fail (i64.const 16) (i64.const 9))))
        (drop (call $storage_remove (i64.extend_i32_u (local.get $klen)) (i64.extend_i32_u (local.get $p)) (i64.const 3)))
        (local.set $p (i32.add (local.get $p) (local.get $klen)))
        (br $keys)))

    ;; 4. send (balance - keep) to the beneficiary; refuse unless balance > keep (128-bit compare and subtract)
    (call $account_balance (i64.const 192))
    (local.set $blo (i64.load (i32.const 192)))
    (local.set $bhi (i64.load (i32.const 200)))
    (if (i32.eqz (i32.or (i64.gt_u (local.get $bhi) (local.get $khi))
                         (i32.and (i64.eq (local.get $bhi) (local.get $khi)) (i64.gt_u (local.get $blo) (local.get $klo)))))
      (then (call $fail (i64.const 32) (i64.const 22))))
    (i64.store (i32.const 208) (i64.sub (local.get $blo) (local.get $klo)))
    (i64.store (i32.const 216)
      (i64.sub (i64.sub (local.get $bhi) (local.get $khi)) (i64.extend_i32_u (i64.lt_u (local.get $blo) (local.get $klo)))))
    (call $promise_batch_action_transfer
      (call $promise_batch_create (i64.extend_i32_u (local.get $blen)) (i64.extend_i32_u (local.get $bp)))
      (i64.const 208)))
)
