'use strict';
// Admin-triggered Paystack payouts for queued withdrawals.
// The house desk presses "Send via Paystack" on one withdrawal. The
// server checks the player's saved bank (bank list -> code, resolve ->
// name), shows both names for a confirm, then sends ONE transfer from
// the Paystack balance with a reference derived from the withdrawal id,
// so a retry, a double tap or a crash can never pay it twice.
// queued -> sending -> processing (Paystack pending) -> paid
//                   -> otp (Paystack wants a transfer OTP)
// processing/otp -> paid (transfer.success) | failed (failed/reversed,
// the money goes back to the player's winnings exactly once).
// A Paystack refusal (insufficient balance, bad recipient...) leaves the
// withdrawal queued with no money moved.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const IN_FLIGHT = new Set(['sending', 'processing', 'otp']);

function createAdminPayouts(deps) {
  const {
    DATA_DIR, payMode, balancesStore, detailsStore, payouts,
    bankDetailsFor, balanceOf, adjustFunded, ledgerMove, withBalanceLock,
    appendAudit, naira
  } = deps;
  const secret = String(process.env.PAYSTACK_SECRET_KEY || '').trim();
  const base = String(process.env.PAYSTACK_API_BASE || 'https://api.paystack.co').replace(/\/+$/, '');
  const timeoutMs = Number(process.env.PAYSTACK_TIMEOUT_MS) || 15000;
  const enabled = !!secret;
  const cacheFile = path.join(DATA_DIR, 'paystack-payout-cache.json');
  let cache = { banks: null, banksAt: 0, recipients: {} };
  try {
    const parsed = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
    if (parsed && typeof parsed === 'object') cache = Object.assign(cache, parsed);
    if (!cache.recipients || typeof cache.recipients !== 'object') cache.recipients = {};
  } catch (e) { /* first boot */ }
  function saveCache() {
    try {
      fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
      const tmp = cacheFile + '.' + process.pid + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(cache));
      fs.renameSync(tmp, cacheFile);
    } catch (e) { console.log('Paystack payout cache could not be saved.'); }
  }

  // Raw Paystack call. Never logs the key. Network failure -> network:true.
  async function call(method, route, body) {
    try {
      const res = await fetch(base + route, {
        method,
        headers: { Authorization: 'Bearer ' + secret, 'Content-Type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(timeoutMs)
      });
      let data = null;
      try { data = await res.json(); } catch (e) { data = null; }
      return { ok: !!res.ok && !!data && data.status === true, http: res.status, data,
        message: (data && data.message) || ('Paystack answered HTTP ' + res.status + '.') };
    } catch (e) {
      return { ok: false, network: true, http: 0, data: null, message: 'Paystack did not answer. Try Check status in a moment.' };
    }
  }

  // ---- banks ----------------------------------------------------------
  async function listBanks() {
    if (cache.banks && Date.now() - cache.banksAt < 12 * 3600 * 1000) return { ok: true, banks: cache.banks };
    const all = [];
    for (let page = 1; page <= 10; page++) {
      const r = await call('GET', '/bank?country=nigeria&perPage=100&page=' + page);
      const list = r.data && Array.isArray(r.data.data) ? r.data.data : null;
      if (!r.ok || !list) {
        if (cache.banks) return { ok: true, banks: cache.banks };
        return { ok: false, message: r.message || 'Could not load the bank list from Paystack.' };
      }
      for (const b of list) if (b && b.code && b.name && b.is_deleted !== true) all.push({ code: String(b.code), name: String(b.name), active: b.active !== false });
      const meta = r.data.meta || {};
      if (list.length < 100 || (meta.pageCount && page >= meta.pageCount)) break;
    }
    if (!all.length) return { ok: false, message: 'Paystack returned an empty bank list.' };
    cache.banks = all; cache.banksAt = Date.now(); saveCache();
    return { ok: true, banks: all };
  }

  const BANK_STOP = new Set(['bank', 'banks', 'plc', 'limited', 'ltd', 'nigeria', 'of', 'the', 'mfb', 'microfinance', 'digital', 'services', 'service', 'company']);
  const BANK_ALIAS = {
    opay: 'opay', palmpay: 'palmpay', kuda: 'kuda', moniepoint: 'moniepoint', 'monie point': 'moniepoint',
    fcmb: 'first city monument', gtb: 'guaranty trust', gtbank: 'guaranty trust', uba: 'united bank for africa',
    'first bank': 'first bank nigeria', zenith: 'zenith', access: 'access', sterling: 'sterling', fidelity: 'fidelity',
    union: 'union', wema: 'wema', alat: 'alat', stanbic: 'stanbic ibtc', 'stanbic ibtc': 'stanbic ibtc',
    vfd: 'vfd', paga: 'paga', fairmoney: 'fairmoney', carbon: 'carbon', rubies: 'rubies', '9psb': '9 payment service',
    '9 payment': '9 payment service', polaris: 'polaris', ecobank: 'ecobank', keystone: 'keystone', jaiz: 'jaiz',
    providus: 'providus', globus: 'globus', lotus: 'lotus', premiumtrust: 'premiumtrust', taj: 'taj', sparkle: 'sparkle'
  };
  function bankKey(name) {
    const parens = [...String(name || '').matchAll(/\(([^)]+)\)/g)].map((m) => m[1]).join(' ');
    const s = (String(name || '') + ' ' + parens).toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9 ]+/g, ' ');
    return s.split(/\s+/).filter((t) => t && !BANK_STOP.has(t));
  }
  function bankNorm(name) { return bankKey(name).join(' '); }
  function matchBank(storedName, banks) {
    const want = bankNorm(storedName);
    if (!want) return null;
    const exactName = banks.find((b) => b.name.toLowerCase().trim() === String(storedName).toLowerCase().trim());
    if (exactName) return exactName;
    const exact = banks.filter((b) => bankNorm(b.name) === want);
    if (exact.length) return exact.find((b) => b.active) || exact[0];
    for (const [alias, target] of Object.entries(BANK_ALIAS)) {
      const re = new RegExp('(^| )' + alias.replace(/ /g, ' +') + '( |$)');
      if (re.test(want)) {
        const hit = banks.find((b) => bankNorm(b.name).includes(target)) || banks.find((b) => re.test(bankNorm(b.name)));
        if (hit) return hit;
      }
    }
    const wt = new Set(bankKey(storedName));
    let best = null; let bestScore = 0;
    for (const b of banks) {
      const bt = new Set(bankKey(b.name));
      let inter = 0; for (const t of wt) if (bt.has(t)) inter++;
      const score = inter / Math.max(1, Math.min(wt.size, bt.size));
      if (inter && score > bestScore) { bestScore = score; best = b; }
    }
    return bestScore >= 0.99 || (bestScore >= 0.5 && wt.size >= 1 && bestScore > 0.66) ? best : null;
  }

  // ---- names ------------------------------------------------------------
  const HONORIFICS = new Set(['MR', 'MRS', 'MISS', 'MS', 'DR', 'ENGR', 'CHIEF', 'ALHAJI', 'HAJIA', 'PASTOR', 'BARR']);
  function nameTokens(s) {
    return String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase()
      .replace(/[^A-Z0-9 ]+/g, ' ').split(/\s+/).filter((t) => t && !HONORIFICS.has(t));
  }
  // Lenient match: same words in any order, extra middle names, initials.
  // Clear mismatch: no shared name word, or only one shared word while
  // both sides carry another, different word.
  function namesMatch(stored, resolved) {
    const a = nameTokens(stored); const b = nameTokens(resolved);
    if (!a.length || !b.length) return false;
    if (a.join(' ') === b.join(' ')) return true;
    const used = new Set();
    let matches = 0;
    for (const t of a) {
      const i = b.findIndex((u, idx) => !used.has(idx) && (u === t || (t.length === 1 && u.startsWith(t)) || (u.length === 1 && t.startsWith(u))));
      if (i >= 0) { used.add(i); matches++; }
    }
    const aLeft = a.length - matches; const bLeft = b.length - matches;
    if (matches >= 2) return true;
    if (matches === 1) return aLeft === 0 || bLeft === 0;
    return false;
  }

  // ---- balance ------------------------------------------------------------
  let balCache = { at: 0, value: null };
  async function balance(force) {
    if (!enabled) return { ok: false, balanceKobo: null, message: 'Paystack is not set up on this server.' };
    if (!force && balCache.value && Date.now() - balCache.at < 20000) return balCache.value;
    const r = await call('GET', '/balance');
    const list = r.data && Array.isArray(r.data.data) ? r.data.data : null;
    if (!r.ok || !list) return { ok: false, balanceKobo: null, message: r.message || 'Could not read the Paystack balance.' };
    const ngn = list.find((x) => String(x.currency || '').toUpperCase() === 'NGN') || list[0];
    const value = { ok: true, balanceKobo: ngn ? Math.round(Number(ngn.balance) || 0) : 0, currency: 'NGN', at: Date.now() };
    balCache = { at: Date.now(), value };
    return value;
  }

  // ---- withdrawal helpers ----------------------------------------------
  function findWithdrawal(id) {
    const all = balancesStore.doc.withdrawals || {};
    return all[id] || Object.values(all).find((x) => x.payoutId === id) || null;
  }
  function baseStatus(w) {
    const s = String(w && w.status || 'queued');
    if (s === 'paid' || s === 'paid-manual') return 'paid';
    if (s === 'rejected' || s === 'returned') return 'returned';
    if (s === 'failed') return 'failed';
    return 'open';
  }
  function psState(w) { return (w && w.ps && w.ps.state) || null; }
  function referenceFor(w) {
    return 'kpwd_' + crypto.createHash('sha256').update('whot-withdrawal:' + w.id).digest('hex').slice(0, 30);
  }
  function ensurePs(w) {
    if (!w.ps) w.ps = { state: 'queued', reference: referenceFor(w), attempts: 0 };
    if (!w.ps.reference) w.ps.reference = referenceFor(w);
    return w.ps;
  }
  function byReference(ref) {
    if (!ref) return null;
    return Object.values(balancesStore.doc.withdrawals || {}).find((w) => w.ps && w.ps.reference === ref) || null;
  }
  function save() { balancesStore.save(); }

  // Money back to the player's winnings, exactly once: the ledger id is
  // shared with the manual "Return to wallet", so neither can refund twice.
  function refundOnce(w, reason) {
    const entry = ledgerMove(w.accountId, {
      id: 'withdraw-reject:' + w.id,
      kind: 'withdraw-rejected',
      deltaKobo: w.amountKobo,
      roomCode: 'WALLET',
      gameKey: 'withdraw-' + w.id,
      why: 'Withdrawal returned to winnings: ' + reason
    });
    if (w.fundedRestoreKobo && !w.fundedRestoredAt) {
      adjustFunded(w.accountId, w.fundedRestoreKobo);
      w.fundedRestoredAt = Date.now();
    }
    if (w.payoutId) { try { const row = payouts.get(w.payoutId); if (row && row.status !== 'paid' && row.status !== 'paid-manual') { row.status = 'rejected'; } } catch (e) {} }
    return entry;
  }

  function markPaid(w, via) {
    if (baseStatus(w) === 'paid') return false;
    const now = Date.now();
    w.status = 'paid'; w.paidAt = now; w.updatedAt = now;
    const ps = ensurePs(w); ps.state = 'paid'; ps.paidVia = via; ps.failReason = null;
    if (w.payoutId) { try { const row = payouts.get(w.payoutId); if (row) row.status = 'paid'; } catch (e) {} }
    save();
    appendAudit({ who: 'paystack', action: 'withdrawal.paystack.paid', target: w.id, reason: 'Paid by Paystack (' + via + ')', after: { status: 'paid', reference: ps.reference, amountKobo: w.amountKobo } });
    return true;
  }
  function markFailed(w, reason, via) {
    if (baseStatus(w) === 'failed' || baseStatus(w) === 'returned') return false;
    if (baseStatus(w) === 'paid' && via !== 'webhook-reversed' && via !== 'check-reversed') return false;
    const now = Date.now();
    w.status = 'failed'; w.failedAt = now; w.updatedAt = now; w.note = String(reason || 'Transfer failed').slice(0, 200);
    const ps = ensurePs(w); ps.state = 'failed'; ps.failReason = w.note;
    refundOnce(w, w.note);
    ps.refundedAt = now;
    save();
    appendAudit({ who: 'paystack', action: 'withdrawal.paystack.failed', target: w.id, reason: w.note + ' (' + via + '), returned to winnings', after: { status: 'failed', reference: ps.reference, amountKobo: w.amountKobo, balanceKobo: balanceOf(w.accountId) } });
    return true;
  }

  // Apply a Paystack transfer status to a withdrawal.
  function applyTransferStatus(w, status, via, detail) {
    const st = String(status || '').toLowerCase();
    const ps = ensurePs(w);
    if (st === 'success') { markPaid(w, via); return 'paid'; }
    if (st === 'failed' || st === 'reversed' || st === 'abandoned' || st === 'blocked' || st === 'rejected') {
      if (!IN_FLIGHT.has(ps.state) && baseStatus(w) !== 'paid') return ps.state;
      markFailed(w, 'Paystack transfer ' + st + (detail ? ': ' + detail : '') + '.', via + (st === 'reversed' ? '-reversed' : ''));
      return 'failed';
    }
    if (st === 'otp') { if (baseStatus(w) === 'open') { ps.state = 'otp'; w.status = 'processing'; w.updatedAt = Date.now(); save(); } return 'otp'; }
    if (['pending', 'received', 'processing', 'ongoing', 'queued'].includes(st)) {
      if (baseStatus(w) === 'open' && ps.state !== 'otp') { ps.state = 'processing'; w.status = 'processing'; w.updatedAt = Date.now(); save(); }
      return ps.state;
    }
    return ps.state;
  }

  // ---- locks --------------------------------------------------------------
  const locks = new Set();
  async function withLock(id, fn) {
    if (locks.has(id)) return { status: 409, body: { ok: false, error: 'busy', message: 'This withdrawal is already being sent. It will not be sent twice.' } };
    locks.add(id);
    try { return await fn(); } finally { locks.delete(id); }
  }

  function payoutView(w) {
    const ps = w.ps || null;
    return ps ? {
      state: ps.state || 'queued',
      reference: ps.reference || null,
      failReason: ps.failReason || null,
      lastError: ps.lastError || null,
      resolvedName: ps.resolvedName || null,
      storedName: ps.storedName || null,
      bankName: ps.bankName || null,
      sentAt: ps.sentAt || null,
      attempts: ps.attempts || 0
    } : null;
  }

  // ---- preview (confirm sheet) -------------------------------------------
  async function checkBank(w) {
    const details = bankDetailsFor(w.accountId);
    if (!details) return { ok: false, status: 409, message: 'This player has no saved bank details. Pay by hand or return it to the wallet.' };
    const banks = await listBanks();
    if (!banks.ok) return { ok: false, status: 502, message: banks.message };
    const bank = matchBank(details.bankName, banks.banks);
    if (!bank) return { ok: false, status: 409, message: 'Could not match the bank "' + details.bankName + '" on Paystack. Pay by hand or return it to the wallet.' };
    const r = await call('GET', '/bank/resolve?account_number=' + encodeURIComponent(details.accountNumber) + '&bank_code=' + encodeURIComponent(bank.code));
    const d = r.data && r.data.data;
    if (!r.ok || !d || !d.account_name) {
      return { ok: false, status: r.network ? 502 : 409, message: 'Paystack could not verify the account: ' + (r.message || 'no match') };
    }
    const resolvedName = String(d.account_name);
    const match = namesMatch(details.accountName, resolvedName);
    return {
      ok: true, match, bank, details, resolvedName,
      preview: {
        withdrawalId: w.id,
        amountKobo: w.amountKobo,
        bankName: details.bankName,
        paystackBankName: bank.name,
        accountNumber: details.accountNumber,
        storedName: details.accountName,
        resolvedName,
        nameMatch: match
      }
    };
  }

  function guardSendable(w) {
    if (!w) return { status: 404, body: { ok: false, message: 'Withdrawal not found.' } };
    const b = baseStatus(w);
    if (b === 'paid') return { status: 409, body: { ok: false, message: 'This withdrawal is already paid.' } };
    if (b === 'returned') return { status: 409, body: { ok: false, message: 'This withdrawal was returned to the wallet.' } };
    if (b === 'failed') return { status: 409, body: { ok: false, message: 'This Paystack transfer failed and the money went back to the wallet.' } };
    if (IN_FLIGHT.has(psState(w))) return { status: 409, body: { ok: false, error: 'in-flight', message: 'Paystack is already handling this withdrawal (' + psState(w) + '). Use Check status.', withdrawal: payoutView(w) } };
    if (!enabled) return { status: 503, body: { ok: false, message: 'Paystack is not set up on this server.' } };
    return null;
  }

  async function preview(id, ip) {
    const w = findWithdrawal(id);
    const bad = guardSendable(w);
    if (bad) return bad;
    const c = await checkBank(w);
    if (!c.ok) {
      appendAudit({ action: 'withdrawal.paystack.preview', target: w.id, reason: 'Refused: ' + c.message, ip });
      return { status: c.status, body: { ok: false, message: c.message } };
    }
    const bal = await balance(true);
    if (!c.match) {
      appendAudit({ action: 'withdrawal.paystack.preview', target: w.id, reason: 'Refused: account name mismatch', after: { storedName: c.details.accountName, resolvedName: c.resolvedName }, ip });
      return { status: 409, body: { ok: false, error: 'name-mismatch', preview: c.preview,
        message: 'Account name mismatch: saved "' + c.details.accountName + '", bank says "' + c.resolvedName + '". Nothing was sent.' } };
    }
    return { status: 200, body: { ok: true, preview: c.preview, balance: bal } };
  }

  async function findExistingRecipient(accountNumber, bankCode) {
    for (let page = 1; page <= 40; page++) {
      const r = await call('GET', '/transferrecipient?perPage=50&page=' + page);
      const list = r.data && Array.isArray(r.data.data) ? r.data.data : null;
      if (!r.ok || !list) return { ok: false, message: 'Could not check saved Paystack recipients: ' + (r.message || 'no answer') };
      for (const x of list) {
        const det = (x && x.details) || {};
        if (!x || !x.recipient_code || x.is_deleted === true || x.active === false) continue;
        if (x.type && x.type !== 'nuban') continue;
        if (String(det.account_number || '') === String(accountNumber) && String(det.bank_code || '') === String(bankCode)) {
          return { ok: true, code: String(x.recipient_code) };
        }
      }
      const meta = r.data.meta || {};
      if (list.length < 50 || (meta.pageCount && page >= meta.pageCount)) break;
    }
    return { ok: true, code: null };
  }

  async function recipientFor(w, c) {
    const key = w.accountId + ':' + c.bank.code + ':' + c.details.accountNumber;
    if (cache.recipients[key]) return { ok: true, code: cache.recipients[key] };
    // Reuse a recipient Paystack already has for this account + bank
    // (read-only, paginated) before creating a new one.
    const found = await findExistingRecipient(c.details.accountNumber, c.bank.code);
    if (found.ok && found.code) {
      cache.recipients[key] = found.code; saveCache();
      return { ok: true, code: found.code, reused: true };
    }
    if (!found.ok) return { ok: false, message: found.message };
    const r = await call('POST', '/transferrecipient', {
      type: 'nuban', name: c.resolvedName, account_number: c.details.accountNumber, bank_code: c.bank.code, currency: 'NGN'
    });
    const d = r.data && r.data.data;
    if (!r.ok || !d || !d.recipient_code) return { ok: false, message: r.message || 'Paystack could not save the recipient.' };
    cache.recipients[key] = String(d.recipient_code); saveCache();
    return { ok: true, code: String(d.recipient_code) };
  }

  async function send(id, ip) {
    return withLock(id, async () => {
      const w = findWithdrawal(id);
      const bad = guardSendable(w);
      if (bad) return bad;
      const ps = ensurePs(w);
      appendAudit({ action: 'withdrawal.paystack.send', target: w.id, reason: 'Send via Paystack requested', after: { reference: ps.reference, amountKobo: w.amountKobo }, ip });
      // A reference Paystack already knows is never sent again: ask instead.
      if (ps.attempts > 0) {
        const v = await call('GET', '/transfer/verify/' + encodeURIComponent(ps.reference));
        if (v.ok && v.data && v.data.data) {
          const st = applyTransferStatus(w, v.data.data.status, 'check-before-retry');
          if (st !== 'queued' && IN_FLIGHT.has(st) || st === 'paid' || st === 'failed') {
            return { status: 200, body: { ok: true, already: true, state: st, message: 'Paystack already has this transfer (' + st + '). It was not sent again.' } };
          }
        }
      }
      const c = await checkBank(w);
      if (!c.ok) {
        ps.lastError = c.message; save();
        appendAudit({ action: 'withdrawal.paystack.refused', target: w.id, reason: c.message, ip });
        return { status: c.status, body: { ok: false, message: c.message } };
      }
      ps.storedName = c.details.accountName; ps.resolvedName = c.resolvedName; ps.bankName = c.bank.name; ps.bankCode = c.bank.code;
      if (!c.match) {
        save();
        appendAudit({ action: 'withdrawal.paystack.refused', target: w.id, reason: 'Account name mismatch', after: { storedName: c.details.accountName, resolvedName: c.resolvedName }, ip });
        return { status: 409, body: { ok: false, error: 'name-mismatch', message: 'Account name mismatch: saved "' + c.details.accountName + '", bank says "' + c.resolvedName + '". Nothing was sent.' } };
      }
      const rc = await recipientFor(w, c);
      if (!rc.ok) {
        ps.lastError = rc.message; save();
        appendAudit({ action: 'withdrawal.paystack.refused', target: w.id, reason: 'Recipient: ' + rc.message, ip });
        return { status: 502, body: { ok: false, message: rc.message } };
      }
      ps.recipientCode = rc.code;
      const prevStatus = w.status;
      ps.state = 'sending'; ps.attempts = (ps.attempts || 0) + 1; ps.sentAt = Date.now();
      w.status = 'processing'; w.updatedAt = Date.now();
      save();
      const amountKobo = Math.round(Number(w.amountKobo));
      const r = await call('POST', '/transfer', {
        source: 'balance', amount: amountKobo, recipient: rc.code, reference: ps.reference,
        reason: 'Whot winnings withdrawal', currency: 'NGN'
      });
      const d = r.data && r.data.data;
      if (d && d.transfer_code) ps.transferCode = String(d.transfer_code);
      if (r.ok && d) {
        const st = String(d.status || 'pending').toLowerCase();
        ps.lastError = null;
        if (st === 'success') markPaid(w, 'transfer');
        else if (st === 'otp') { ps.state = 'otp'; save(); await tryFinalizeNoOtp(w); }
        else if (st === 'failed' || st === 'reversed') markFailed(w, 'Paystack transfer ' + st + '.', 'transfer');
        else { ps.state = 'processing'; save(); }
        appendAudit({ action: 'withdrawal.paystack.result', target: w.id, reason: 'Paystack answered ' + st, after: { state: ps.state, reference: ps.reference }, ip });
        balCache = { at: 0, value: null };
        return { status: 200, body: { ok: true, state: ps.state, paystack: payoutView(w), message: resultMessage(ps.state, w) } };
      }
      if (r.network || /reference/i.test(r.message || '') && /exist|used|duplicate/i.test(r.message || '')) {
        // Unsure, or Paystack says the reference exists: never resend, ask.
        const v = await call('GET', '/transfer/verify/' + encodeURIComponent(ps.reference));
        if (v.ok && v.data && v.data.data) {
          if (v.data.data.transfer_code) ps.transferCode = String(v.data.data.transfer_code);
          const st = applyTransferStatus(w, v.data.data.status, 'verify-after-send');
          save();
          appendAudit({ action: 'withdrawal.paystack.result', target: w.id, reason: 'Checked by reference after: ' + r.message, after: { state: st }, ip });
          return { status: 200, body: { ok: true, state: st, paystack: payoutView(w), message: resultMessage(st, w) } };
        }
        if (r.network) {
          ps.state = 'processing'; save();
          appendAudit({ action: 'withdrawal.paystack.result', target: w.id, reason: 'No answer from Paystack; left processing for Check status', ip });
          return { status: 202, body: { ok: true, state: 'processing', paystack: payoutView(w), message: 'Paystack did not answer. The withdrawal is marked processing; use Check status.' } };
        }
      }
      // Paystack refused: nothing moved, back to where it was.
      ps.state = 'queued'; ps.lastError = r.message; w.status = prevStatus === 'processing' ? 'queued' : (prevStatus || 'queued'); w.updatedAt = Date.now();
      save();
      appendAudit({ action: 'withdrawal.paystack.refused', target: w.id, reason: 'Paystack: ' + r.message, after: { state: 'queued' }, ip });
      return { status: 502, body: { ok: false, error: 'paystack', state: 'queued', message: 'Paystack: ' + r.message } };
    });
  }

  function resultMessage(st, w) {
    if (st === 'paid') return 'Paid ' + naira(w.amountKobo) + ' by Paystack.';
    if (st === 'otp') return 'Paystack wants the transfer OTP. Enter it to finish.';
    if (st === 'failed') return 'Paystack transfer failed. The money went back to the player\'s winnings.';
    return 'Sent to Paystack. Waiting for the bank to confirm.';
  }

  // No-OTP auto release: dashboard OTP confirmation is off, so a
  // transfer parked at 'otp' is finalized with no code. Refusal
  // moves nothing and the row stays 'otp'.
  async function tryFinalizeNoOtp(w) {
    const ps = w.ps;
    if (!ps || !ps.transferCode) return false;
    const r = await call('POST', '/transfer/finalize_transfer', { transfer_code: ps.transferCode });
    const d = r.data && r.data.data;
    if (!r.ok || !d) { appendAudit({ action: 'withdrawal.paystack.otp', target: w.id, reason: 'Auto release without OTP refused: ' + r.message }); return false; }
    const answered = String(d.status || 'pending').toLowerCase();
    if (answered === 'otp') return false;
    applyTransferStatus(w, answered, 'finalize-no-otp');
    if (ps.state === 'otp') { ps.state = 'processing'; w.status = 'processing'; w.updatedAt = Date.now(); }
    save();
    appendAudit({ action: 'withdrawal.paystack.otp', target: w.id, reason: 'Auto released without OTP, Paystack status ' + answered, after: { state: ps.state } });
    return true;
  }

  async function check(id, ip) {
    return withLock(id, async () => {
      const w = findWithdrawal(id);
      if (!w) return { status: 404, body: { ok: false, message: 'Withdrawal not found.' } };
      const ps = w.ps;
      if (!ps || !ps.reference || (!IN_FLIGHT.has(ps.state) && ps.state !== 'paid')) {
        return { status: 409, body: { ok: false, message: 'This withdrawal has no Paystack transfer to check.' } };
      }
      if (!enabled) return { status: 503, body: { ok: false, message: 'Paystack is not set up on this server.' } };
      const v = await call('GET', '/transfer/verify/' + encodeURIComponent(ps.reference));
      if (!v.ok || !v.data || !v.data.data) {
        appendAudit({ action: 'withdrawal.paystack.check', target: w.id, reason: 'Check failed: ' + v.message, ip });
        if (!v.network && v.data && v.data.status === false && ps.state !== 'paid') {
          // Paystack never got this transfer: safe to put it back in the queue.
          if (ps.state === 'sending' || ps.state === 'processing') {
            ps.state = 'queued'; w.status = 'queued'; w.updatedAt = Date.now(); save();
            return { status: 200, body: { ok: true, state: 'queued', message: 'Paystack has no transfer for this withdrawal. It is back in the queue.' } };
          }
        }
        return { status: 502, body: { ok: false, message: 'Paystack: ' + v.message } };
      }
      const d = v.data.data;
      if (d.transfer_code) ps.transferCode = String(d.transfer_code);
      if (d.amount != null && Math.round(Number(d.amount)) !== Math.round(Number(w.amountKobo))) {
        appendAudit({ action: 'withdrawal.paystack.check', target: w.id, reason: 'Amount mismatch on verify; ignored', ip });
        return { status: 409, body: { ok: false, message: 'Paystack reports a different amount for this transfer. Check it in the Paystack dashboard.' } };
      }
      const before = ps.state;
      let st = applyTransferStatus(w, d.status, 'check' + (String(d.status).toLowerCase() === 'reversed' ? '-reversed' : ''));
      if (st === 'otp' && await tryFinalizeNoOtp(w)) st = ps.state === 'paid' ? 'paid' : 'processing';
      save();
      appendAudit({ action: 'withdrawal.paystack.check', target: w.id, reason: 'Paystack status ' + d.status, after: { before, state: st }, ip });
      const msg = st === 'paid' ? 'Paid by Paystack.' : st === 'failed' ? 'Transfer ' + d.status + '. The money went back to the player\'s winnings.'
        : st === 'otp' ? 'Paystack is still holding this transfer. Auto release was tried; it has not reached the bank.' : 'Still ' + d.status + ' at Paystack.';
      return { status: 200, body: { ok: true, state: st, paystack: payoutView(w), message: msg } };
    });
  }

  async function finalizeOtp(id, otp, ip) {
    return withLock(id, async () => {
      const w = findWithdrawal(id);
      if (!w) return { status: 404, body: { ok: false, message: 'Withdrawal not found.' } };
      const ps = w.ps;
      if (!ps || ps.state !== 'otp') return { status: 409, body: { ok: false, message: 'This withdrawal is not waiting for an OTP.' } };
      const code = String(otp || '').trim();
      if (!/^\d{4,8}$/.test(code)) return { status: 400, body: { ok: false, message: 'Enter the OTP Paystack sent.' } };
      if (!ps.transferCode) {
        const v = await call('GET', '/transfer/verify/' + encodeURIComponent(ps.reference));
        if (v.ok && v.data && v.data.data && v.data.data.transfer_code) ps.transferCode = String(v.data.data.transfer_code);
      }
      if (!ps.transferCode) return { status: 502, body: { ok: false, message: 'Could not find the Paystack transfer code. Use Check status.' } };
      const r = await call('POST', '/transfer/finalize_transfer', { transfer_code: ps.transferCode, otp: code });
      const d = r.data && r.data.data;
      if (!r.ok || !d) {
        appendAudit({ action: 'withdrawal.paystack.otp', target: w.id, reason: 'OTP refused: ' + r.message, ip });
        return { status: 400, body: { ok: false, message: 'Paystack: ' + r.message } };
      }
      const answered = String(d.status || 'pending').toLowerCase();
      if (answered === 'otp') {
        return { status: 400, body: { ok: false, message: 'Paystack still wants the OTP. Check it and try again.' } };
      }
      applyTransferStatus(w, answered, 'otp');
      if (ps.state === 'otp') { ps.state = 'processing'; w.status = 'processing'; w.updatedAt = Date.now(); save(); }
      save();
      appendAudit({ action: 'withdrawal.paystack.otp', target: w.id, reason: 'OTP accepted, Paystack status ' + (d.status || 'pending'), after: { state: ps.state }, ip });
      return { status: 200, body: { ok: true, state: ps.state, paystack: payoutView(w), message: ps.state === 'paid' ? 'Paid by Paystack.' : 'OTP accepted. Waiting for the bank to confirm.' } };
    });
  }

  async function resendOtp(id, ip) {
    return withLock(id, async () => {
      const w = findWithdrawal(id);
      if (!w) return { status: 404, body: { ok: false, message: 'Withdrawal not found.' } };
      const ps = w.ps;
      if (!ps || ps.state !== 'otp') return { status: 409, body: { ok: false, message: 'This withdrawal is not waiting for an OTP.' } };
      if (!ps.transferCode) {
        const v = await call('GET', '/transfer/verify/' + encodeURIComponent(ps.reference));
        if (v.ok && v.data && v.data.data && v.data.data.transfer_code) ps.transferCode = String(v.data.data.transfer_code);
      }
      if (!ps.transferCode) return { status: 502, body: { ok: false, message: 'Could not find the Paystack transfer code.' } };
      const r = await call('POST', '/transfer/resend_otp', { transfer_code: ps.transferCode, reason: 'resend_otp' });
      appendAudit({ action: 'withdrawal.paystack.otp-resend', target: w.id, reason: r.ok ? 'OTP resent' : 'Resend failed: ' + r.message, ip });
      if (!r.ok) return { status: 502, body: { ok: false, message: 'Paystack: ' + r.message } };
      return { status: 200, body: { ok: true, state: 'otp', message: 'Paystack sent a new OTP.' } };
    });
  }

  // Webhook (signature already checked by the caller). Returns true if handled.
  function onWebhook(event, data) {
    if (!/^transfer\.(success|failed|reversed)$/.test(event)) return false;
    data = data || {};
    const ref = String(data.reference || '');
    const w = byReference(ref);
    if (!w) return false;
    const amount = data.amount == null ? null : Math.round(Number(data.amount));
    if (amount == null || amount !== Math.round(Number(w.amountKobo))) {
      appendAudit({ who: 'paystack', action: 'withdrawal.paystack.webhook-ignored', target: w.id, reason: event + ' with amount ' + amount + ' does not match ' + w.amountKobo });
      return true;
    }
    const ps = ensurePs(w);
    if (data.transfer_code) ps.transferCode = String(data.transfer_code);
    if (event === 'transfer.success') {
      if (baseStatus(w) === 'paid') return true;
      if (!IN_FLIGHT.has(ps.state)) {
        appendAudit({ who: 'paystack', action: 'withdrawal.paystack.webhook-ignored', target: w.id, reason: 'transfer.success but withdrawal is ' + (ps.state || w.status) });
        return true;
      }
      markPaid(w, 'webhook');
      return true;
    }
    const reversed = event === 'transfer.reversed';
    if (baseStatus(w) === 'paid' && !reversed) return true;
    if (!IN_FLIGHT.has(ps.state) && !(reversed && baseStatus(w) === 'paid')) {
      appendAudit({ who: 'paystack', action: 'withdrawal.paystack.webhook-ignored', target: w.id, reason: event + ' but withdrawal is ' + (ps.state || w.status) });
      return true;
    }
    markFailed(w, 'Paystack ' + (reversed ? 'reversed' : 'failed') + ' the transfer' + (data.reason || data.gateway_response ? ': ' + (data.reason || data.gateway_response) : '') + '.', reversed ? 'webhook-reversed' : 'webhook');
    return true;
  }

  function inFlight(w) { return IN_FLIGHT.has(psState(w)); }

  return { enabled, balance, preview, send, check, finalizeOtp, resendOtp, onWebhook, payoutView, inFlight, matchBank, namesMatch, _listBanks: listBanks };
}

module.exports = { createAdminPayouts };
