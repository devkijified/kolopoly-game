// Local fake Paystack for tests. Never talks to the real Paystack.
import http from 'node:http';

export function startFakePaystack(port) {
  const state = {
    balanceKobo: 5000000,
    otpMode: false,
    transfers: new Map(), // reference -> { amount, status, transfer_code, recipient }
    calls: [],
    recipients: 0,
    resolveNames: {}, // accountNumber -> name
    transferDelayMs: 0,
    otp: '123456',
    savedRecipients: [
      { recipient_code: 'RCP_existing_opay', type: 'nuban', active: true, is_deleted: false, currency: 'NGN', details: { account_number: '0999888777', bank_code: '999001', bank_name: 'OPay Digital Services Limited (OPay)' } }
    ]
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
        return send(200, { status: true, data: t });
      }
      if (url.pathname === '/transfer/finalize_transfer') {
        const t = [...state.transfers.values()].find((x) => x.transfer_code === body.transfer_code);
        if (!t) return send(404, { status: false, message: 'Transfer not found' });
        if (String(body.otp) !== state.otp) return send(400, { status: false, message: 'OTP is invalid' });
        t.status = 'pending';
        return send(200, { status: true, data: t });
      }
      if (url.pathname === '/transfer/resend_otp') return send(200, { status: true, message: 'OTP has been resent' });
      return send(404, { status: false, message: 'no route ' + url.pathname });
    });
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve({ server, state })));
}
