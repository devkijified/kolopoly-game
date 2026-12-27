// Local fake Paystack for tests. Never talks to the real Paystack.
import http from 'node:http';

export function startFakePaystack(port) {
  const state = {
    balanceKobo: 5000000,
    otpMode: false,
    otpOffFinalize: false, // dashboard OTP confirmation off: finalize with no otp works
    transfers: new Map(), // reference -> { amount, status, transfer_code, recipient }
    calls: [],
    recipients: 0,
    resolveNames: {}, // accountNumber -> name
    transferDelayMs: 0,
    successOnVerify: false, // pending at transfer, success when verified
    otp: '123456',
    savedRecipients: [
      { recipient_code: 'RCP_existing_opay', type: 'nuban', active: true, is_deleted: false, currency: 'NGN', details: { account_number: '0999888777', bank_code: '999001', bank_name: 'OPay Digital Services Limited (OPay)' } }
    ],
    customers: new Map(), // email -> { customer_code, email, first_name, last_name, dedicated_account? }
    dvaById: new Map(),   // id -> dva object
    dvaFailBanks: new Set(), // e.g. 'wema-bank'
    dvaForceError: null,  // string message if set
    dvaSeq: 0,
    transactions: new Map() // reference -> { reference, status, amount, currency, channel, customer }
  };
  const banks = [
    { code: '058', name: 'Guaranty Trust Bank', active: true },
    { code: '011', name: 'First Bank of Nigeria', active: true },
    { code: '999992', name: 'OPay Digital Services Limited (OPay)', active: true },
    { code: '999991', name: 'PalmPay', active: true },
    { code: '50211', name: 'Kuda Bank', active: true },
    { code: '035', name: 'Wema Bank', active: true },
    { code: '999001', name: 'Test Bank', active: true },
    { code: '999002', name: 'First Test Bank', active: true }
  ];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', async () => {
      const url = new URL(req.url, 'http://x');
      const body = raw ? JSON.parse(raw) : {};
      state.calls.push({ method: req.method, path: url.pathname, body });
      const send = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
      if (url.pathname === '/balance') return send(200, { status: true, data: [{ currency: 'NGN', balance: state.balanceKobo }] });
      if (url.pathname === '/bank') return send(200, { status: true, data: banks, meta: { pageCount: 1 } });
      if (url.pathname === '/bank/resolve') {
        const n = url.searchParams.get('account_number');
        return send(200, { status: true, data: { account_number: n, account_name: state.resolveNames[n] || 'TEST WINNER' } });
      }
      if (url.pathname === '/transferrecipient' && req.method === 'GET') {
        const per = Number(url.searchParams.get('perPage') || 50); const pg = Number(url.searchParams.get('page') || 1);
        const all = state.savedRecipients;
        return send(200, { status: true, data: all.slice((pg - 1) * per, pg * per), meta: { total: all.length, perPage: per, page: pg, pageCount: Math.ceil(all.length / per) } });
      }
      if (url.pathname === '/transferrecipient') {
        state.recipients += 1;
        state.savedRecipients.push({ recipient_code: 'RCP_fake' + state.recipients, type: 'nuban', active: true, is_deleted: false, details: { account_number: body.account_number, bank_code: body.bank_code } });
        return send(200, { status: true, data: { recipient_code: 'RCP_fake' + state.recipients } });
      }
      if (url.pathname === '/transfer' && req.method === 'POST') {
        if (state.transferDelayMs) await new Promise((r) => setTimeout(r, state.transferDelayMs));
        if (state.transfers.has(body.reference)) return send(400, { status: false, message: 'Transfer reference has been used' });
        if (body.amount > state.balanceKobo) return send(400, { status: false, message: 'Your balance is not enough to fulfil this request' });
        state.balanceKobo -= body.amount;
        const t = { reference: body.reference, amount: body.amount, status: state.otpMode ? 'otp' : 'pending', transfer_code: 'TRF_fake' + (state.transfers.size + 1), recipient: body.recipient };
        state.transfers.set(body.reference, t);
        return send(200, { status: true, message: 'Transfer has been queued', data: t });
      }
      if (url.pathname.startsWith('/transfer/verify/')) {
        const ref = decodeURIComponent(url.pathname.slice('/transfer/verify/'.length));
        const t = state.transfers.get(ref);
        if (!t) return send(404, { status: false, message: 'Transfer not found' });
        if (state.successOnVerify && t.status === 'pending') t.status = 'success';
        return send(200, { status: true, data: t });
      }
      if (url.pathname === '/transfer/finalize_transfer') {
        const t = [...state.transfers.values()].find((x) => x.transfer_code === body.transfer_code);
        if (!t) return send(404, { status: false, message: 'Transfer not found' });
        if (body.otp == null && state.otpOffFinalize) { t.status = 'pending'; return send(200, { status: true, data: t }); }
        if (String(body.otp) !== state.otp) return send(400, { status: false, message: 'OTP is invalid' });
        t.status = 'pending';
        return send(200, { status: true, data: t });
      }
      if (url.pathname === '/transfer/resend_otp') return send(200, { status: true, message: 'OTP has been resent' });
      // --- DVA & Transaction routes ---
      if (url.pathname.startsWith('/customer/') && req.method === 'GET') {
        const key = decodeURIComponent(url.pathname.slice('/customer/'.length)).toLowerCase();
        const found = state.customers.get(key) || [...state.customers.values()].find((c) => c.customer_code === key);
        if (!found) return send(404, { status: false, message: 'Customer not found' });
        return send(200, { status: true, data: found });
      }
      if (url.pathname === '/customer' && req.method === 'POST') {
        const em = String(body.email || '').toLowerCase();
        if (!em) return send(400, { status: false, message: 'Email is required' });
        const existing = state.customers.get(em);
        if (existing) return send(200, { status: true, data: existing });
        const c = {
          customer_code: 'CUS_fake_' + (state.customers.size + 1),
          email: em,
          first_name: body.first_name || '',
          last_name: body.last_name || ''
        };
        state.customers.set(em, c);
        return send(200, { status: true, data: c });
      }
      if (url.pathname.startsWith('/dedicated_account/') && req.method === 'GET') {
        const id = Number(url.pathname.slice('/dedicated_account/'.length));
        const d = state.dvaById.get(id);
        if (!d) return send(404, { status: false, message: 'Dedicated account not found' });
        return send(200, { status: true, data: d });
      }
      if (url.pathname === '/dedicated_account' && req.method === 'GET') {
        const cust = url.searchParams.get('customer');
        const list = [...state.dvaById.values()].filter((d) => !cust || (d.customer && d.customer.customer_code === cust));
        return send(200, { status: true, data: list });
      }
      if (url.pathname === '/dedicated_account' && req.method === 'POST') {
        if (state.dvaForceError) return send(400, { status: false, message: state.dvaForceError });
        const pref = String(body.preferred_bank || 'wema-bank');
        if (state.dvaFailBanks.has(pref)) return send(400, { status: false, message: 'Bank provider ' + pref + ' unavailable' });
        state.dvaSeq += 1;
        const cust = [...state.customers.values()].find((c) => c.customer_code === body.customer) || { customer_code: body.customer, email: '' };
        const bankName = pref === 'titan-paystack' ? 'Paystack-Titan' : 'Wema Bank';
        const acctNum = String(9790000000 + state.dvaSeq);
        const dva = {
          id: 52000000 + state.dvaSeq,
          bank: { name: bankName, slug: pref },
          account_name: 'KIJITECH/' + ((cust.first_name + ' ' + cust.last_name).trim().toUpperCase() || 'PLAYER'),
          account_number: acctNum,
          customer: { customer_code: cust.customer_code, email: cust.email }
        };
        state.dvaById.set(dva.id, dva);
        return send(200, { status: true, data: dva });
      }
      if (url.pathname.startsWith('/transaction/verify/') && req.method === 'GET') {
        const ref = decodeURIComponent(url.pathname.slice('/transaction/verify/'.length));
        const tx = state.transactions.get(ref);
        if (!tx) return send(404, { status: false, message: 'Transaction not found' });
        return send(200, { status: true, data: tx });
      }
      if (url.pathname === '/transaction' && req.method === 'GET') {
        const st = url.searchParams.get('status');
        let list = [...state.transactions.values()];
        if (st) list = list.filter((t) => String(t.status || '').toLowerCase() === st.toLowerCase());
        return send(200, { status: true, data: list });
      }
      return send(404, { status: false, message: 'no route ' + url.pathname });
    });
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve({ server, state })));
}
