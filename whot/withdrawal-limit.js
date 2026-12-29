'use strict';

const MIN_WITHDRAWAL_KOBO = 10000; // ₦100

// Paystack NGN transfer fee, in kobo. The house pays this on top of the amount.
function transferFeeKobo(amountKobo) {
  if (amountKobo <= 500000) return 1000;
  if (amountKobo <= 5000000) return 2500;
  return 5000;
}

// Largest whole-naira amount the player can withdraw given the Paystack float.
function maxWithdrawalKobo(withdrawableKobo, floatKobo) {
  const cap = Math.max(0, Math.floor(Number(withdrawableKobo) / 100) || 0);
  const tiers = [
    { from: 1, to: 5000, fee: 1000 },
    { from: 5001, to: 50000, fee: 2500 },
    { from: 50001, to: Infinity, fee: 5000 }
  ];
  for (let i = tiers.length - 1; i >= 0; i--) {
    const tier = tiers[i];
    const n = Math.min(cap, tier.to, Math.floor((floatKobo - tier.fee) / 100));
    if (n >= tier.from) return n * 100;
  }
  return 0;
}

function withdrawalLimitResponse(withdrawableKobo, floatKobo) {
  const maxKobo = maxWithdrawalKobo(withdrawableKobo, floatKobo);
  const maxNaira = maxKobo / 100;
  const shown = String(maxNaira).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const message = maxKobo >= MIN_WITHDRAWAL_KOBO
    ? 'Withdrawal limit exceeded. You can withdraw up to ₦' + shown + ' right now. Nothing was taken from your balance.'
    : 'Withdrawal limit exceeded. Please try again later. Nothing was taken from your balance.';
  return { ok: false, error: 'float', message, maxNaira };
}

module.exports = { MIN_WITHDRAWAL_KOBO, transferFeeKobo, maxWithdrawalKobo, withdrawalLimitResponse };
