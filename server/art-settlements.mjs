import { HOUR } from './security.mjs';

// A paid order is final for inventory even if Stripe is still calculating the
// processing fee. Transfer only after checking the actual balance transaction.
export const settledOrder = `SELECT o.*,s.order_id,s.tax,s.charge_id,s.processing_fee,s.artist_credit,s.transfer_id,s.attempted_at
  FROM art_sandbox_orders o LEFT JOIN art_settlements s ON s.order_id=o.id`;

export function paidAmounts(session, order) {
  if (!session || session.id !== order.checkout_id || session.livemode !== false ||
      session.status !== 'complete' || session.payment_status !== 'paid' || session.currency !== 'usd' ||
      session.client_reference_id !== order.id || session.metadata?.art_order !== order.id) return null;
  if (!order.order_id) return session.amount_total === order.amount ? { tax:0,total:order.amount } : null;
  const tax = session.total_details?.amount_tax;
  if (session.automatic_tax?.status !== 'complete' || !Number.isSafeInteger(tax) || tax < 0 ||
      session.amount_subtotal !== order.amount || session.amount_total !== order.amount + tax ||
      session.total_details.amount_discount || session.total_details.amount_shipping ||
      (order.tax != null && order.tax !== tax)) return null;
  return { tax, total: session.amount_total };
}

function validTransfer(transfer,row) {
  return transfer?.livemode === false && /^tr_[A-Za-z0-9]+$/.test(transfer.id) &&
    transfer.metadata?.art_order === row.id && transfer.currency === 'usd' &&
    transfer.destination === row.seller_account && transfer.source_transaction === row.charge_id &&
    !transfer.amount_reversed && !transfer.reversed && transfer.amount === row.artist_credit;
}

export async function settleOrder(db,stripe,id) {
  const read = () => db.prepare(settledOrder + ' WHERE o.id=?').get(id);
  let row = await read();
  if (!row?.order_id || row.state !== 'paid' || row.transfer_id || row.tax == null) return;
  const session = await stripe('checkout/sessions/'+row.checkout_id+'?expand[]=payment_intent');
  if (!paidAmounts(session,row)) throw Error('Checkout totals do not match the order.');
  const chargeId = session.payment_intent?.latest_charge;
  if (!/^ch_[a-zA-Z0-9]+$/.test(chargeId)) throw Error('Missing Stripe charge.');
  const charge = await stripe('charges/'+chargeId+'?expand[]=balance_transaction');
  const balance = charge.balance_transaction;
  if (charge.livemode !== false || charge.id !== chargeId || !charge.paid || charge.currency !== 'usd' ||
      charge.disputed || charge.amount_refunded || charge.amount !== row.amount + row.tax ||
      charge.transfer || charge.application_fee || charge.payment_intent !== session.payment_intent.id ||
      !balance || balance.currency !== 'usd' || balance.amount !== charge.amount ||
      !Number.isInteger(balance.fee) || balance.fee < 0 || balance.net !== charge.amount - balance.fee) {
    throw Error('Charge or processing fee is not ready for transfer.');
  }
  const credit = balance.net - row.fee;
  if (credit <= 0 || balance.fee > row.amount - row.fee) throw Error('Processing fee exceeds seller proceeds.');
  const now = Date.now();
  await db.prepare(`UPDATE art_settlements SET charge_id=?,processing_fee=?,artist_credit=?,attempted_at=?,updated_at=?
    WHERE order_id=? AND attempted_at IS NULL`).run(charge.id,balance.fee,credit,now,now,id);
  row = await read();
  if (row.transfer_id) return;
  if (row.charge_id !== charge.id || row.processing_fee !== balance.fee || row.artist_credit !== credit) {
    throw Error('Transfer details have changed.');
  }
  // Never issue an ambiguous second transfer after the provider's idempotency window.
  if (now - row.attempted_at >= 23 * HOUR) throw Error('Verify the pending transfer in Stripe.');
  const transfer = await stripe('transfers',{idempotency:'asw-art-credit-'+id,fields:{
    amount:credit, currency:'usd', destination:row.seller_account, source_transaction:charge.id,
    transfer_group:'art_'+id, 'metadata[art_order]':id,
  }});
  if (!validTransfer(transfer,row)) throw Error('Stripe transfer mismatch.');
  await db.prepare('UPDATE art_settlements SET transfer_id=?,updated_at=? WHERE order_id=? AND transfer_id IS NULL')
    .run(transfer.id,Date.now(),id);
}

export async function retrySettlements(db,stripe) {
  const rows = await db.prepare(`SELECT order_id FROM art_settlements WHERE tax IS NOT NULL AND transfer_id IS NULL
    AND updated_at<? ORDER BY updated_at LIMIT 10`).all(Date.now()-30_000);
  for (const {order_id:id} of rows) {
    const lock = await db.prepare('UPDATE art_settlements SET updated_at=? WHERE order_id=? AND transfer_id IS NULL AND updated_at<?')
      .run(Date.now(),id,Date.now()-30_000);
    if (lock.changes) await settleOrder(db,stripe,id).catch(() => console.error('A test artwork transfer needs reconciliation.'));
  }
}

export async function verifyCredit(stripe,row,receipt) {
  if (!row.transfer_id || !row.charge_id) return receipt;
  const [transfer,charge] = await Promise.all([
    stripe('transfers/'+row.transfer_id),
    stripe('charges/'+row.charge_id+'?expand[]=balance_transaction'),
  ]);
  const balance=charge.balance_transaction;
  if (!validTransfer(transfer,row) || transfer.id !== row.transfer_id || charge.id !== row.charge_id ||
      charge.livemode !== false || charge.currency !== 'usd' || !charge.paid || charge.amount_refunded || charge.disputed ||
      charge.amount !== row.amount+row.tax || balance?.fee !== row.processing_fee || balance.currency !== 'usd' ||
      balance.net !== row.fee + row.artist_credit || balance.net + balance.fee !== charge.amount ||
      !/^py_[a-zA-Z0-9]+$/.test(transfer.destination_payment)) return receipt;
  const credit = await stripe('charges/'+transfer.destination_payment+'?expand[]=balance_transaction',{account:row.seller_account});
  const ledger = credit.balance_transaction;
  if (credit.livemode !== false || !credit.paid || credit.amount_refunded || credit.amount !== row.artist_credit ||
      ledger?.currency !== 'usd' || ledger.net !== row.artist_credit || ledger.fee !== 0) return receipt;
  return { ...receipt,verified:true,processingFee:balance.fee,platformNet:balance.net-ledger.net,
    transferred:ledger.net,availability:ledger.status,availableAt:ledger.available_on*1000 };
}
