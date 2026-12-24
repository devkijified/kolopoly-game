'use strict';
// Paystack Dedicated Virtual Accounts (DVA) for Whot wallet top-up by bank transfer.
// Money transferred to a player's DVA credits their FUNDED (playable, non-withdrawable)
// balance in full; the house absorbs Paystack's fee.
// Every credit is verified via GET /transaction/verify/:reference and recorded
// idempotently in payments.json with purpose 'dva', so duplicate webhooks and
// reconcile sweeps can never double-credit.
const fs = require('fs');
const path = require('path');

const KIJI_ACCOUNT_ID = 'a_f134af1458fc3b1594a8';
const KIJI_EMAIL = 'kijified@gmail.com';
const KIJI_CUSTOMER_CODE = 'CUS_3tqmlywn71nx545';
const KIJI_DVA_ID = 51418585;

function splitName(displayName) {
  const clean = String(displayName || '').replace(/[^\p{L}\p{N}\s'-]/gu, ' ').replace(/\s+/g, ' ').trim();
  if (!clean) return { firstName: 'Kolopoly', lastName: 'Player' };
  const parts = clean.split(' ').filter(Boolean);
  if (parts.length === 1) return { firstName: parts[0].slice(0, 40), lastName: 'Player' };
  return {
    firstName: parts[0].slice(0, 40),
    lastName: parts.slice(1).join(' ').slice(0, 40)
  };
}

function friendlyDvaError(rawMsg) {
  const m = String(rawMsg || '').trim();
  if (/phone/i.test(m)) {
    return 'Paystack requires a phone number on your profile before opening a bank transfer account. You can use card top-up instead.';
  }
  if (/kyc|bvn|identit|verif/i.test(m)) {
    return 'Your bank transfer account could not be opened right now. You can use card top-up instead.';
  }
  if (/not available|unavailable|provider|bank/i.test(m)) {
    return 'Bank transfer accounts are temporarily unavailable. You can use card top-up instead.';
  }
  return 'Could not create your bank transfer account right now. You can use card top-up instead.';
}

function extractChannel(tx) {
  if (!tx || typeof tx !== 'object') return '';
  const ch = tx.channel || (tx.authorization && tx.authorization.channel) || '';
  return String(ch).trim().toLowerCase();
}

function normalizeDvaPayload(d, fallbackCustomerCode, fallbackEmail, fallbackBankSlug) {
  if (!d || typeof d !== 'object') return null;
  const accountNumber = String(d.account_number || '').trim();
  if (!accountNumber) return null;
  const bankObj = (d.bank && typeof d.bank === 'object') ? d.bank : {};
  const bankName = String(bankObj.name || d.bank_name || 'Bank').trim();
  const bankSlug = String(bankObj.slug || fallbackBankSlug || '').trim();
  const accountName = String(d.account_name || '').trim();
  const customerObj = (d.customer && typeof d.customer === 'object') ? d.customer : {};
  const customerCode = String(customerObj.customer_code || d.customer_code || fallbackCustomerCode || '').trim();
  const email = String(customerObj.email || fallbackEmail || '').trim().toLowerCase();
  const dvaId = d.id != null ? Number(d.id) : null;
  return {
    dvaId: Number.isFinite(dvaId) ? dvaId : null,
    customerCode,
    email,
    bankName,
    bankSlug,
    accountNumber,
    accountName
  };
}

function createDva(deps) {
  const {
    DATA_DIR,
    payments,
    namesStore,
    balanceAccount,
    balanceOf,
    adjustFunded,
    ledgerMove,
    withBalanceLock,
    presenceSend,
    appendAudit,
    naira,
    notifyTopup
  } = deps;

  const secret = String(process.env.PAYSTACK_SECRET_KEY || '').trim();
  const base = String(process.env.PAYSTACK_API_BASE || 'https://api.paystack.co').replace(/\/+$/, '');
  const enabled = process.env.WHOT_DVA !== '0' && !!secret;
  const timeoutMs = Number(process.env.PAYSTACK_TIMEOUT_MS) || 12000;
  const file = path.join(DATA_DIR, 'dva.json');

  let doc = { accounts: {}, unmatched: [], lastSweepAt: 0 };
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (parsed && typeof parsed === 'object') {
      doc.accounts = (parsed.accounts && typeof parsed.accounts === 'object') ? parsed.accounts : {};
      doc.unmatched = Array.isArray(parsed.unmatched) ? parsed.unmatched : [];
      doc.lastSweepAt = Number(parsed.lastSweepAt) || 0;
    }
  } catch (e) { /* first boot */ }

  function save() {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = file + '.' + process.pid + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(doc));
      fs.renameSync(tmp, file);
      return true;
    } catch (e) {
      console.log('Whot DVA store could not be saved.');
      return false;
    }
  }

  // Raw Paystack call. Never logs the key.
  async function call(method, route, body) {
    if (!secret) return { ok: false, http: 0, data: null, message: 'Paystack is not configured.' };
    try {
      const res = await fetch(base + route, {
        method,
        headers: { Authorization: 'Bearer ' + secret, 'Content-Type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(timeoutMs)
      });
      let data = null;
      try { data = await res.json(); } catch (e) { data = null; }
      return {
        ok: !!res.ok && !!data && data.status === true,
        http: res.status,
        data,
        message: (data && data.message) || ('Paystack answered HTTP ' + res.status + '.')
      };
    } catch (e) {
      return { ok: false, network: true, http: 0, data: null, message: 'Paystack did not answer.' };
    }
  }

  function getForAccount(accountId) {
    if (!accountId) return null;
    return doc.accounts[String(accountId)] || null;
  }

  function findAccountByCustomer(customerCode, email) {
    const code = String(customerCode || '').trim();
    const em = String(email || '').trim().toLowerCase();
    if (code) {
      for (const entry of Object.values(doc.accounts)) {
        if (entry && entry.customerCode && entry.customerCode === code) return entry;
      }
    }
    if (em) {
      for (const entry of Object.values(doc.accounts)) {
        if (entry && entry.email && entry.email.toLowerCase() === em) return entry;
      }
    }
    return null;
  }

  function saveAccountEntry(accountId, normalized) {
    const entry = {
      accountId: String(accountId),
      email: normalized.email || '',
      customerCode: normalized.customerCode || '',
      dvaId: normalized.dvaId,
      bankName: normalized.bankName || 'Bank',
      bankSlug: normalized.bankSlug || '',
      accountNumber: normalized.accountNumber,
      accountName: normalized.accountName || '',
      createdAt: Date.now()
    };
    doc.accounts[entry.accountId] = entry;
    save();
    return entry;
  }

  // Startup read-only adoption for Kiji's existing DVA. Never POSTs.
  async function adoptKiji() {
    if (!enabled) return null;
    if (doc.accounts[KIJI_ACCOUNT_ID]) return doc.accounts[KIJI_ACCOUNT_ID];
    try {
      let normalized = null;
      const byId = await call('GET', '/dedicated_account/' + KIJI_DVA_ID);
      if (byId.ok && byId.data && byId.data.data) {
        normalized = normalizeDvaPayload(byId.data.data, KIJI_CUSTOMER_CODE, KIJI_EMAIL, 'wema-bank');
      }
      if (!normalized) {
        const byCust = await call('GET', '/dedicated_account?customer=' + encodeURIComponent(KIJI_CUSTOMER_CODE));
        if (byCust.ok && byCust.data && byCust.data.data) {
          const payload = Array.isArray(byCust.data.data) ? byCust.data.data[0] : byCust.data.data;
          normalized = normalizeDvaPayload(payload, KIJI_CUSTOMER_CODE, KIJI_EMAIL, 'wema-bank');
        }
      }
      if (normalized) {
        const entry = saveAccountEntry(KIJI_ACCOUNT_ID, normalized);
        if (appendAudit) {
          appendAudit({
            action: 'dva.adopt',
            target: KIJI_ACCOUNT_ID,
            note: 'Adopted existing Paystack DVA ' + entry.bankName + ' ' + entry.accountNumber,
            after: { customerCode: entry.customerCode, dvaId: entry.dvaId, accountNumber: entry.accountNumber }
          });
        }
        return entry;
      }
    } catch (e) {
      console.log('Whot DVA startup adoption failed.');
    }
    return null;
  }

  const inFlight = new Map();

  async function getOrCreateForAccount({ accountId, name, email }) {
    if (!enabled) {
      return { ok: false, status: 503, error: 'not-set-up', message: 'Bank transfer top-ups are not set up on this host yet. You can use card top-up instead.' };
    }
    const id = String(accountId || '');
    if (!id || id.startsWith('g_') || id.startsWith('bot_')) {
      return { ok: false, status: 403, error: 'guest', message: 'Sign in with a Kolopoly account to get a bank transfer account.' };
    }
    const existing = doc.accounts[id];
    if (existing && existing.accountNumber) {
      return { ok: true, status: 200, dva: existing, existing: true };
    }
    if (inFlight.has(id)) return inFlight.get(id);

    const run = (async () => {
      if (id === KIJI_ACCOUNT_ID) {
        const adopted = await adoptKiji();
        if (adopted) return { ok: true, status: 200, dva: adopted, adopted: true };
      }
      const cleanEm = String(email || '').trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(cleanEm) || cleanEm.length > 120) {
        return { ok: false, status: 400, error: 'email_required', message: 'Enter a valid email address to get your bank transfer account.' };
      }

      // Step 1: reuse existing Paystack customer by email, or create one.
      let customerCode = '';
      const lookup = await call('GET', '/customer/' + encodeURIComponent(cleanEm));
      if (lookup.ok && lookup.data && lookup.data.data && lookup.data.data.customer_code) {
        const cData = lookup.data.data;
        customerCode = String(cData.customer_code);
        // If Paystack already attached a DVA to this customer, adopt it instead of creating a second.
        if (cData.dedicated_account && cData.dedicated_account.account_number) {
          const norm = normalizeDvaPayload(cData.dedicated_account, customerCode, cleanEm, '');
          if (norm) {
            const entry = saveAccountEntry(id, norm);
            return { ok: true, status: 200, dva: entry, existing: true };
          }
        }
      } else {
        const { firstName, lastName } = splitName(name);
        const created = await call('POST', '/customer', {
          email: cleanEm,
          first_name: firstName,
          last_name: lastName
        });
        if (created.ok && created.data && created.data.data && created.data.data.customer_code) {
          customerCode = String(created.data.data.customer_code);
        } else {
          // Race or already-exists edge case: try GET once more.
          const retryLookup = await call('GET', '/customer/' + encodeURIComponent(cleanEm));
          if (retryLookup.ok && retryLookup.data && retryLookup.data.data && retryLookup.data.data.customer_code) {
            customerCode = String(retryLookup.data.data.customer_code);
          } else {
            return {
              ok: false,
              status: 502,
              error: 'customer',
              message: friendlyDvaError(created.message)
            };
          }
        }
      }

      // Step 2: create Dedicated Virtual Account with wema-bank, falling back to titan-paystack.
      const banks = ['wema-bank', 'titan-paystack'];
      let lastMsg = '';
      for (const bankSlug of banks) {
        const res = await call('POST', '/dedicated_account', {
          customer: customerCode,
          preferred_bank: bankSlug
        });
        if (res.ok && res.data && res.data.data) {
          const norm = normalizeDvaPayload(res.data.data, customerCode, cleanEm, bankSlug);
          if (norm) {
            const entry = saveAccountEntry(id, norm);
            if (appendAudit) {
              appendAudit({
                action: 'dva.create',
                target: id,
                note: 'Created DVA ' + entry.bankName + ' ' + entry.accountNumber,
                after: { customerCode: entry.customerCode, dvaId: entry.dvaId, bankName: entry.bankName, accountNumber: entry.accountNumber }
              });
            }
            return { ok: true, status: 200, dva: entry };
          }
        }
        lastMsg = res.message || lastMsg;
      }

      return {
        ok: false,
        status: 502,
        error: 'dva_create',
        message: friendlyDvaError(lastMsg)
      };
    })();

    inFlight.set(id, run);
    try { return await run; } finally { inFlight.delete(id); }
  }

  async function verifyTransaction(reference) {
    const out = await call('GET', '/transaction/verify/' + encodeURIComponent(reference));
    const d = out.data && out.data.data;
    if (!out.ok || !d) return { ok: false, error: 'verify' };
    return {
      ok: true,
      status: String(d.status || '').toLowerCase(),
      amountKobo: Number(d.amount) || 0,
      currency: String(d.currency || 'NGN').toUpperCase(),
      channel: extractChannel(d),
      reference: String(d.reference || reference),
      customerCode: d.customer && d.customer.customer_code ? String(d.customer.customer_code) : '',
      email: d.customer && d.customer.email ? String(d.customer.email).toLowerCase() : ''
    };
  }

  function recordUnmatched(info) {
    const ref = String(info.reference || '');
    if (!ref) return;
    if (doc.unmatched.some((u) => u && u.reference === ref)) return;
    doc.unmatched.unshift({
      reference: ref,
      amountKobo: Number(info.amountKobo) || 0,
      currency: String(info.currency || 'NGN'),
      customerCode: info.customerCode || '',
      email: info.email || '',
      channel: 'dedicated_nuban',
      via: info.via || 'webhook',
      at: Date.now()
    });
    if (doc.unmatched.length > 100) doc.unmatched = doc.unmatched.slice(0, 100);
    save();
    if (appendAudit) {
      appendAudit({
        action: 'dva.unmatched',
        target: ref,
        note: 'Unmatched bank transfer ' + (naira ? naira(info.amountKobo) : info.amountKobo) + ' (' + (info.customerCode || info.email || 'no customer') + ')',
        after: { reference: ref, amountKobo: info.amountKobo, customerCode: info.customerCode, email: info.email, via: info.via }
      });
    }
  }

  // Idempotent, verified crediting for a DVA transfer (used by both webhook and reconcile sweep).
  async function processTransfer(txData, via) {
    via = via || 'webhook';
    if (!txData || !txData.reference) return { ok: false, error: 'no-reference' };
    const reference = String(txData.reference).trim();
    if (!reference) return { ok: false, error: 'no-reference' };

    const existing = payments.get(reference);
    if (existing && existing.status === 'paid') {
      return { ok: true, duplicate: true };
    }

    // Always verify with Paystack before crediting.
    const v = await verifyTransaction(reference);
    if (!v.ok) return { ok: false, error: 'verify' };
    if (v.status !== 'success') return { ok: false, error: 'not-success', status: v.status };
    if (v.currency !== 'NGN' || !(v.amountKobo > 0)) return { ok: false, error: 'invalid-amount' };

    const claimedAmount = txData.amount != null ? Number(txData.amount) : null;
    if (claimedAmount != null && claimedAmount > 0 && Number(v.amountKobo) !== claimedAmount) {
      if (appendAudit) {
        appendAudit({
          action: 'dva.mismatch',
          target: reference,
          note: 'Refused DVA transfer: webhook amount did not match Paystack verify.',
          after: { reference, claimedAmount, verifiedAmount: v.amountKobo, via }
        });
      }
      return { ok: false, error: 'amount-mismatch' };
    }

    const ch = v.channel || extractChannel(txData);
    if (ch && ch !== 'dedicated_nuban') {
      return { ok: false, error: 'not-dva' };
    }

    const customerCode = v.customerCode || (txData.customer && txData.customer.customer_code) || '';
    const email = v.email || (txData.customer && txData.customer.email) || '';
    const match = findAccountByCustomer(customerCode, email);
    if (!match) {
      recordUnmatched({ reference, amountKobo: v.amountKobo, currency: v.currency, customerCode, email, via });
      return { ok: false, error: 'unknown-customer', unmatched: true };
    }

    return withBalanceLock(() => {
      const recheck = payments.get(reference);
      if (recheck && recheck.status === 'paid') {
        return { ok: true, duplicate: true };
      }
      const acctId = match.accountId;
      const existed = (balanceAccount(acctId, null, match.email).ledger || []).some((e) => e.id === 'dva:' + reference);
      if (!existed) {
        const entry = ledgerMove(acctId, {
          id: 'dva:' + reference,
          kind: 'dva',
          deltaKobo: v.amountKobo,
          roomCode: 'WALLET',
          email: match.email,
          why: 'Bank transfer top-up'
        });
        if (!entry) return { ok: false, error: 'ledger' };
        adjustFunded(acctId, v.amountKobo);
      }
      if (!payments.get(reference)) {
        payments.create({
          reference,
          roomCode: 'WALLET',
          accountId: acctId,
          email: match.email,
          amountKobo: v.amountKobo,
          via
        });
      }
      payments.update(reference, {
        purpose: 'dva',
        status: 'paid',
        seat: 'held',
        channel: 'dedicated_nuban',
        customerCode: match.customerCode
      }, { kind: 'settled', via });

      if (appendAudit) {
        appendAudit({
          action: 'dva.credit',
          target: acctId,
          note: 'Bank transfer top-up ' + (naira ? naira(v.amountKobo) : v.amountKobo) + ' (' + via + ')',
          after: { reference, amountKobo: v.amountKobo, via, bankName: match.bankName, accountNumber: match.accountNumber }
        });
      }

      const balKobo = balanceOf(acctId);
      if (presenceSend) {
        presenceSend(acctId, {
          type: 'wallet_credit',
          kind: 'dva',
          amountKobo: v.amountKobo,
          reference,
          balanceKobo: balKobo,
          message: 'Bank transfer of ' + (naira ? naira(v.amountKobo) : ('₦' + Math.floor(v.amountKobo / 100))) + ' added to your wallet.'
        });
      }
      if (!existed && notifyTopup) {
        try {
          notifyTopup({ accountId: acctId, email: match.email, amountKobo: v.amountKobo, method: 'transfer',
            reference, balanceKobo: balKobo, at: Date.now() });
        } catch (e) { /* alerts never block the credit */ }
      }
      return { ok: true, paid: true, accountId: acctId, amountKobo: v.amountKobo, balanceKobo: balKobo };
    });
  }

  // Periodic reconcile sweep for missed dedicated_nuban transfers.
  let sweeping = false;
  async function reconcile() {
    if (!enabled || sweeping) return { ok: false, skipped: true };
    sweeping = true;
    try {
      const fromIso = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
      const out = await call('GET', '/transaction?status=success&perPage=50&from=' + encodeURIComponent(fromIso));
      if (!out.ok || !out.data || !Array.isArray(out.data.data)) {
        return { ok: false, error: 'list' };
      }
      let credited = 0;
      let unmatched = 0;
      for (const tx of out.data.data) {
        if (!tx || !tx.reference) continue;
        if (String(tx.status || '').toLowerCase() !== 'success') continue;
        if (extractChannel(tx) !== 'dedicated_nuban') continue;
        const existing = payments.get(tx.reference);
        if (existing && existing.status === 'paid') continue;
        const r = await processTransfer(tx, 'reconcile');
        if (r && r.paid) credited += 1;
        else if (r && r.unmatched) unmatched += 1;
      }
      doc.lastSweepAt = Date.now();
      save();
      return { ok: true, credited, unmatched };
    } catch (e) {
      return { ok: false, error: 'sweep' };
    } finally {
      sweeping = false;
    }
  }

  function recentSummary(limit) {
    const max = Math.max(1, Math.min(50, Number(limit) || 15));
    const names = (namesStore && namesStore.doc && namesStore.doc.names) || {};
    const credits = payments.list()
      .filter((r) => r && r.purpose === 'dva' && r.status === 'paid')
      .sort((a, b) => (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0))
      .slice(0, max)
      .map((r) => ({
        reference: r.reference,
        accountId: r.accountId,
        name: (r.accountId && names[r.accountId]) || r.email || r.accountId || 'Player',
        email: r.email || null,
        amountKobo: r.amountKobo || 0,
        at: r.updatedAt || r.createdAt || 0
      }));
    return {
      credits,
      unmatched: doc.unmatched.slice(0, max),
      totalAccounts: Object.keys(doc.accounts).length,
      lastSweepAt: doc.lastSweepAt || 0
    };
  }

  return {
    enabled,
    getForAccount,
    getOrCreateForAccount,
    adoptKiji,
    processTransfer,
    reconcile,
    recentSummary
  };
}

module.exports = { createDva, splitName, extractChannel, KIJI_ACCOUNT_ID, KIJI_EMAIL, KIJI_CUSTOMER_CODE, KIJI_DVA_ID };
