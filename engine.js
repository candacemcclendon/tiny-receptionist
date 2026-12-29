// The shared rules. Nothing here knows what trade a business is in, and nothing here uses AI.
import { PACKS, settingsFor } from './packs.js';
import { SAFETY, NOT_DISPATCH } from './safety.js';

export const NEXT = {
  requested: ['held', 'awaiting_approval', 'awaiting_deposit', 'confirmed', 'declined', 'expired', 'canceled'],
  held: ['awaiting_approval', 'awaiting_deposit', 'confirmed', 'declined', 'expired', 'rescheduled', 'canceled'],
  awaiting_deposit: ['confirmed', 'declined', 'expired', 'rescheduled', 'canceled'],
  awaiting_approval: ['awaiting_deposit', 'confirmed', 'declined', 'expired', 'rescheduled', 'canceled'],
  confirmed: ['completed', 'rescheduled', 'canceled'],
  declined: [], expired: [], rescheduled: [], canceled: [], completed: []
};
export const LABEL = { requested: 'Requested', held: 'Temporarily held', awaiting_approval: 'Awaiting approval', awaiting_deposit: 'Awaiting deposit', confirmed: 'Confirmed', declined: 'Declined', expired: 'Expired', rescheduled: 'Rescheduled', canceled: 'Canceled', completed: 'Completed' };
const HOLDING = ['held', 'awaiting_approval', 'awaiting_deposit'], TAKES_TIME = [...HOLDING, 'confirmed'];
export const OWNER = 'owner';
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MIN = 60000;

export class MemoryStore {
  constructor() { this.m = new Map(); }
  get(k, id) { return this.m.get(k + ':' + id); }
  all(k) { return [...this.m].filter(([x]) => x.startsWith(k + ':')).map(([, v]) => v); }
  put(k, o) { this.m.set(k + ':' + o.id, o); return o; }
  clear() { this.m.clear(); }
}

/* time */
export function local(ms, tz) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(ms).map(x => [x.type, x.value]));
  const date = `${p.year}-${p.month}-${p.day}`;
  return { date, min: +p.hour * 60 + +p.minute, dow: new Date(date + 'T12:00Z').getUTCDay() };
}
export function toMs(date, min, tz) {
  const want = Date.parse(date + 'T00:00Z') + min * MIN; let t = want;
  for (let i = 0; i < 3; i++) { const l = local(t, tz); t += want - (Date.parse(l.date + 'T00:00Z') + l.min * MIN); }
  return t;
}
export const addDays = (date, n) => new Date(Date.parse(date + 'T12:00Z') + n * 864e5).toISOString().slice(0, 10);
export const clock = m => `${(Math.floor(m / 60) % 12) || 12}${m % 60 ? ':' + String(m % 60).padStart(2, '0') : ''} ${m % 1440 < 720 ? 'AM' : 'PM'}`;
export const money = n => '$' + (Number.isInteger(n) ? n : n.toFixed(2));
export const priceText = p => p.type === 'quote' ? 'needs a quote' : (p.type === 'from' ? 'from ' : '') + money(p.amount);
const span = m => m % 60 === 0 ? `${m / 60} hour${m === 60 ? '' : 's'}` : `${m} minutes`;
const isDate = d => /^\d{4}-\d\d-\d\d$/.test(d || '') && !isNaN(Date.parse(d + 'T12:00Z'));
const isMin = n => Number.isInteger(n) && n >= 0 && n <= 1440;
const clip = (s, n) => String(s ?? '').trim().slice(0, n);

export class Engine {
  constructor(store, now) { this.db = store; this.clock = now; }
  now() { return this.clock(); }
  setup(packId, blank) { this.db.clear(); this.db.put('settings', { id: 'main', seq: 0, ...settingsFor(packId, blank) }); this.db.put('due', { id: 'report', at: this.nextReport() }); this.log('setup', `Set up with the ${PACKS[packId].label} pack`, 'app'); }
  get s() { return this.db.get('settings', 'main'); }
  get pack() { return PACKS[this.s.pack]; }
  id(p) { const s = this.s; s.seq++; this.db.put('settings', s); return p + s.seq; }
  log(type, text, who = 'receptionist', more = {}) { return this.db.put('log', { id: this.id('L'), at: this.now(), type, text, who, ...more }); }
  when(ms) {
    const tz = this.s.tz, l = local(ms, tz), t = local(this.now(), tz).date;
    const d = l.date === t ? 'today' : l.date === addDays(t, 1) ? 'tomorrow' : new Date(l.date + 'T12:00Z').toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' });
    return `${d} at ${clock(l.min)}`;
  }

  /* cases and messages */
  newCase() {
    const c = this.db.put('case', { id: this.id('C'), at: this.now(), turn: 0, name: '', phone: '', address: '', problem: '', okToContact: false, optOut: false, followups: 0, warnings: 0, ended: false, told: [], lastCustomerAt: 0 });
    this.say(c.id, this.greeting()); return c;
  }
  greeting() { const s = this.s; return `Hi! I'm ${s.receptionistName ? s.receptionistName + ', ' : ''}the digital receptionist for ${s.business}. How can I help you today?`; }
  case(id) { return this.db.get('case', id); }
  save(c) { return this.db.put('case', c); }
  msg(caseId, who, text, more = {}) { return this.db.put('msg', { id: this.id('M'), caseId, who, text, at: this.now(), ...more }); }
  say(caseId, text, more = {}) { return this.msg(caseId, 'app', text, more); }
  notify(to, text, more = {}) { this.log('notice', `To ${to}: ${text}`, 'app', more); return this.db.put('notice', { id: this.id('N'), to, text, at: this.now(), ...more }); }
  heard(caseId, text, more = {}) { const c = this.case(caseId); c.turn++; if (c.turn === 1) c.afterHours = !this.inHours(this.now()); c.lastCustomerAt = this.now(); this.save(c); this.msg(caseId, 'customer', text, more); this.log('customer_message', text, 'customer', { caseId }); return c; }
  msgs(caseId) { return this.db.all('msg').filter(m => m.caseId === caseId).sort((a, b) => a.at - b.at || +a.id.slice(1) - +b.id.slice(1)); }
  bookings(f = () => true) { return this.db.all('booking').filter(f).sort((a, b) => (a.start || 0) - (b.start || 0)); }

  /* status changes go through here and nowhere else */
  move(b, to, who, why = '') {
    if (!NEXT[b.status].includes(to)) throw new Error(`A ${LABEL[b.status].toLowerCase()} booking can't become ${LABEL[to].toLowerCase()}.`);
    const from = b.status; b.status = to; if (!HOLDING.includes(to)) b.holdUntil = null; if (to === 'confirmed') b.confirmedAt = this.now(); this.db.put('booking', b);
    if (['declined', 'expired', 'canceled'].includes(to)) for (const p of this.db.all('pay').filter(p => p.bookingId === b.id)) { if (p.status === 'waiting') p.status = 'void'; else if (p.status === 'paid') { p.status = 'refund_review'; this.notify(this.s.owner, `${this.case(b.caseId).name || 'A customer'} paid a ${money(p.amount)} deposit for a visit that is now ${LABEL[to].toLowerCase()}. Please decide on the refund.`); } this.db.put('pay', p); }
    this.log('status', `${b.serviceName}${b.start ? ' ' + this.when(b.start) : ''}: ${LABEL[from]} to ${LABEL[to]}${why ? '. ' + why : ''}`, who, { bookingId: b.id, caseId: b.caseId, from, to }); return b;
  }

  /* availability */
  hoursOn(date) { const s = this.s; return date in s.dayHours ? s.dayHours[date] : s.hours[new Date(date + 'T12:00Z').getUTCDay()]; }
  inHours(ms) { const l = local(ms, this.s.tz), h = this.hoursOn(l.date); return !!h && l.min >= h[0] && l.min < h[1]; }
  clash(start, end, except = []) { const g = this.s.travel * MIN; return this.bookings(b => b.start && TAKES_TIME.includes(b.status) && !except.includes(b.id) && !(b.holdUntil && b.holdUntil <= this.now()) && start < b.end + g && b.start - g < end)[0]; }
  open(svc, start, except = []) {
    const s = this.s, end = start + svc.minutes * MIN, l = local(start, s.tz), h = this.hoursOn(l.date), e = l.min + svc.minutes;
    return !!h && start >= this.now() + s.minNotice * MIN && l.min >= h[0] && e <= h[1] && !s.blocks.some(b => b.date === l.date && l.min < b.to && b.from < e) && !this.clash(start, end, except);
  }
  openings(svc, fromDate, max = 12, days = 21) {
    const s = this.s, today = local(this.now(), s.tz).date, out = []; let d = isDate(fromDate) && fromDate > today ? fromDate : today;
    for (let i = 0; i < days && out.length < max; i++, d = addDays(d, 1)) { const h = this.hoursOn(d); if (h) for (let m = h[0]; m + svc.minutes <= h[1] && out.length < max; m += 30) { const t = toMs(d, m, s.tz); if (this.open(svc, t)) out.push(t); } }
    return out;
  }
  service(x) { const n = clip(x, 80).toLowerCase(); return this.s.services.find(v => v.id === n || v.name.toLowerCase() === n); }
  parse(t) { const m = /^(\d{4}-\d\d-\d\d)T(\d\d):(\d\d)/.exec(t || ''); return m && isDate(m[1]) && +m[2] < 24 && +m[3] < 60 ? toMs(m[1], +m[2] * 60 + +m[3], this.s.tz) : null; }

  /* fees */
  feesFor(start, urgent) { return this.s.fees.filter(f => f.when === 'always' || f.when === 'after_hours' && start && !this.inHours(start) || f.when === 'urgent' && urgent).map(f => ({ label: f.label, amount: f.amount })); }
  feeNote(f) { // said once, kindly
    const s = this.s, why = f.map(x => { const r = s.fees.find(y => y.label === x.label); return r?.when === 'after_hours' ? `since it's outside our regular hours, there's a ${money(x.amount)} fee to come out` : `there's a ${money(x.amount)} ${x.label.toLowerCase()}`; }).join(', and ');
    return `One quick heads-up so nothing surprises you later: ${why}.${this.pack.looksFirst ? " The work itself is separate, and you'll get a price for that once it's been looked at." : ''}`;
  }
  priceNote(b) { return b.note || (this.pack.looksFirst && (b.urgent || b.price?.type !== 'exact') ? "The final cost depends on what the work needs, so I can't guarantee a total before it's looked at." : ''); } // only for trades that have to see the work first
  card(b) {
    const parts = [`${b.serviceName}${b.start ? ', ' + this.when(b.start) : ''}`, b.price ? `Price: ${priceText(b.price)}` : ''];
    for (const f of b.fees) parts.push(`${f.label}: ${money(f.amount)}`); if (b.deposit) parts.push(`Deposit: ${money(b.deposit)}, due before it's confirmed. It goes toward your total.`);
    if (this.priceNote(b)) parts.push(this.priceNote(b));
    parts.push(`Status: ${LABEL[b.status]}. This isn't confirmed yet.${b.holdUntil ? ` I'm holding it until ${this.when(b.holdUntil)}.` : ''}`);
    return parts.filter(Boolean).join('\n');
  }
  approvalFor(b) { const s = this.s, v = this.service(b.serviceId), a = s.approval; return v?.approval || (this.inHours(this.now()) ? a.duringHours : a.afterHours) || a.default; }

  /* booking */
  svcFor(caseId, x) { const q = this.db.get('quote', x); return q && q.caseId === caseId && q.status === 'accepted' ? { id: q.id, name: q.work, minutes: q.minutes, price: { type: 'exact', amount: q.amount }, note: `The price ${this.s.owner} quoted you.` } : this.service(x); }
  hold(caseId, serviceName, startLocal, replaces) {
    const svc = this.svcFor(caseId, serviceName), start = this.parse(startLocal), c = this.case(caseId);
    if (!svc) return { error: 'That is not one of the saved services.' }; if (!start) return { error: 'That date or time is not valid.' };
    const old = replaces ? this.db.get('booking', replaces) : null;
    if (replaces && (!old || old.caseId !== caseId || !TAKES_TIME.includes(old.status))) return { error: 'There is no active booking of theirs to move.' };
    const mine = this.bookings(b => b.caseId === caseId && b.status === 'held' && b.serviceId === svc.id && b.id !== old?.id);
    const except = [...mine.map(b => b.id), old?.id].filter(Boolean);
    if (!this.open(svc, start, except)) return { error: 'That time is not open.', other_openings: this.openings(svc, local(start, this.s.tz).date, 6).map(t => this.slot(t)) };
    if (this.bookings(b => b.caseId === caseId && HOLDING.includes(b.status) && !except.includes(b.id)).length >= 2) return { error: 'This customer already has two times held.' };
    mine.forEach(b => this.move(b, 'canceled', 'receptionist', 'Customer picked another time'));
    const b = this.db.put('booking', { id: this.id('B'), caseId, serviceId: svc.id, serviceName: svc.name, note: svc.note || '', price: svc.price, start, end: start + svc.minutes * MIN, fees: this.feesFor(start, false), deposit: this.s.deposit.amount && ['all', svc.id].includes(this.s.deposit.service) ? this.s.deposit.amount : 0, status: 'requested', at: this.now(), replaces: old?.id || null, holdUntil: null, cardTurn: c.turn });
    this.log('status', `${b.serviceName} ${this.when(start)}: Requested`, 'customer', { bookingId: b.id, caseId, to: 'requested' });
    b.holdUntil = Math.max(this.now() + 15 * MIN, Math.min(this.now() + this.s.holdMinutes * MIN, start - this.s.holdEndsBeforeStart * MIN)); this.move(b, 'held', 'receptionist');
    this.showCard(b); return { ok: true, booking_id: b.id, status: 'held, not confirmed', note: 'The app just showed the customer the price, fees and hold time. Ask if they want to go ahead. Submit only after they say yes in a new message.' };
  }
  slot(t) { const l = local(t, this.s.tz); return { start: `${l.date}T${String(Math.floor(l.min / 60)).padStart(2, '0')}:${String(l.min % 60).padStart(2, '0')}`, say: this.when(t) }; }
  showCard(b, lead = '') { const c = this.case(b.caseId); if (b.fees.length) { c.feeTold = true; this.save(c); } b.cardTurn = c.turn; this.db.put('booking', b); this.say(b.caseId, (lead ? lead + '\n\n' : '') + this.card(b), { kind: 'card', bookingId: b.id, lead }); this.log('fees_shown', b.fees.length ? b.fees.map(f => `${f.label} ${money(f.amount)}`).join(', ') : 'No extra fees apply', 'app', { bookingId: b.id, caseId: b.caseId }); }
  missing(c) { return this.s.need.filter(k => !c[k]); }
  submit(caseId, bookingId) {
    const b = this.db.get('booking', bookingId), c = this.case(caseId); this.tick();
    if (!b || b.caseId !== caseId) return { error: 'No such booking for this customer.' };
    if (b.status !== 'held') return { error: `This booking is ${LABEL[b.status].toLowerCase()}, so it can't be submitted.` };
    if (c.turn <= b.cardTurn) return { error: 'The customer has not replied since seeing the price and fees. Ask them first.' };
    const miss = this.missing(c); if (miss.length) return { error: `Still need: ${miss.join(', ')}.` };
    if (this.clash(b.start, b.end, [b.id, b.replaces])) { this.move(b, 'declined', 'app', 'The time was no longer open'); return { error: 'That time was just taken. Offer other openings.' }; }
    if (b.urgent || this.approvalFor(b) === 'auto') { this.settle(b, 'app'); return { ok: true, status: b.status === 'confirmed' ? 'confirmed' : 'waiting for the deposit, not confirmed. The app just showed them a pay button' }; }
    this.move(b, 'awaiting_approval', 'customer');
    this.notify(this.s.owner, `${c.name} wants ${b.serviceName}, ${this.when(b.start)}. ${c.phone}${c.address ? ', ' + c.address : ''}. Approve before ${this.when(b.holdUntil)}. Reply APPROVE or DECLINE.`, { bookingId: b.id });
    return { ok: true, status: 'awaiting approval, not confirmed', hold_ends: this.when(b.holdUntil) };
  }
  settle(b, who) { // confirm, or ask for the deposit first
    if (!b.deposit || this.db.all('pay').some(p => p.bookingId === b.id && p.status === 'paid')) return this.confirm(b, who);
    this.move(b, 'awaiting_deposit', who); b.holdUntil = Math.max(this.now() + 15 * MIN, Math.min(this.now() + 1440 * MIN, b.start - this.s.holdEndsBeforeStart * MIN)); this.db.put('booking', b);
    this.askPay(b.caseId, b.deposit, `Deposit for ${b.serviceName}`, b.id, `${who === 'owner' ? `Good news, ${this.s.owner} can do ${this.when(b.start)}. ` : ''}Last step: the ${money(b.deposit)} deposit locks in your time, and it goes toward your total. I'm holding your spot until ${this.when(b.holdUntil)}.`);
  }
  askPay(caseId, amount, what, bookingId, text) { const p = this.db.put('pay', { id: this.id('Y'), caseId, amount, what, bookingId: bookingId || null, status: 'waiting', at: this.now() }); this.say(caseId, text, { kind: 'pay', payId: p.id }); this.log('payment_asked', `${what}: ${money(amount)}`, 'app', { caseId }); return p; }
  paid(caseId, payId) { // called only by the payment service, never by the AI
    this.tick(); const p = this.db.get('pay', payId); if (!p || p.caseId !== caseId || p.status !== 'waiting') return { error: 'That payment link is no longer active.' }; const b = p.bookingId && this.db.get('booking', p.bookingId);
    if (b && b.status !== 'awaiting_deposit') return { error: 'That time is no longer being held, so nothing was charged.' }; p.status = 'paid'; this.db.put('pay', p); this.log('payment', `Test payment of ${money(p.amount)}: ${p.what}`, 'customer', { caseId }); this.notify(this.s.owner, `${this.case(caseId).name || 'A customer'} paid ${money(p.amount)}. ${p.what}.`);
    if (b) this.confirm(b, 'app'); else this.say(caseId, `Got it, thank you! Your ${money(p.amount)} payment came through.`, { kind: 'status' }); return { ok: true };
  }
  billing(caseId, amount, what) { const c = this.case(caseId); if (!c || c.ended || !(amount > 0 && amount < 100000)) return { error: 'Tell me who, how much, and what it is for.' }; this.askPay(caseId, amount, clip(what, 100) || 'Payment', null, `Here's the ${money(amount)} payment for ${clip(what, 100) || 'the work'}. You can take care of it right here whenever you're ready.`); return { ok: true }; }

  /* quotes */
  quote(caseId, amount, work, minutes) {
    const c = this.case(caseId); if (!c || c.ended || c.optOut || !(amount > 0 && amount < 100000) || !clip(work, 100)) return { error: 'Tell me who, how much, and what the work is.' };
    for (const q of this.db.all('quote').filter(q => q.caseId === caseId && q.status === 'sent')) { q.status = 'replaced'; this.db.put('quote', q); }
    const q = this.db.put('quote', { id: this.id('U'), caseId, amount, work: clip(work, 100), minutes: minutes >= 15 && minutes <= 600 ? minutes : 60, status: 'sent', until: this.now() + 14 * 1440 * MIN, turn: c.turn }); this.closeQuestions(caseId);
    this.say(caseId, `${c.name ? c.name + ', ' : ''}${this.s.owner} took a look and can do this for you.`, { kind: 'quote', quoteId: q.id }); this.log('quote_sent', `${q.work}: ${money(amount)}`, 'owner', { caseId }); return { ok: true };
  }
  answerQuote(caseId, quoteId, yes) {
    const q = this.db.get('quote', quoteId), c = this.case(caseId); if (!q || q.caseId !== caseId || q.status !== 'sent') return { error: 'That quote is not open.' }; if (q.until <= this.now()) { q.status = 'expired'; this.db.put('quote', q); return { error: 'That quote has expired. Ask the owner for a new one.' }; } if (c.turn <= q.turn) return { error: 'They have not answered since seeing the quote.' };
    q.status = yes ? 'accepted' : 'declined'; this.db.put('quote', q); this.log(yes ? 'quote_accepted' : 'quote_declined', `${q.work}: ${money(q.amount)}`, 'customer', { caseId }); this.notify(this.s.owner, `${c.name || 'The customer'} ${yes ? 'accepted' : 'said no to'} your ${money(q.amount)} quote for ${q.work}.`);
    return { ok: true, quote_id: q.id, note: yes ? 'Accepted. Now offer a time. Use the quote id as the service in check_openings and hold_time.' : 'They said no. Be gracious, and ask if anything would help.' };
  }

  cancelPay(id) { const p = this.db.get('pay', id); if (!p || p.status !== 'waiting') return { error: 'That payment is no longer waiting.' }; if (p.bookingId) return { error: 'That deposit belongs to a booking. Cancel the booking instead.' }; p.status = 'void'; this.db.put('pay', p); this.log('payment', `Canceled the request for ${money(p.amount)}: ${p.what}`, 'owner', { caseId: p.caseId }); this.say(p.caseId, `You can ignore the ${money(p.amount)} payment I sent for ${p.what}. It's been canceled, so there's nothing to pay.`, { kind: 'status' }); return { ok: true }; }
  refunded(id) { const p = this.db.get('pay', id); if (!p || p.status !== 'refund_review') return { error: 'That payment is not waiting on a refund.' }; p.status = 'refunded'; this.db.put('pay', p); this.log('payment', `Marked ${money(p.amount)} as refunded: ${p.what}`, 'owner', { caseId: p.caseId }); this.say(p.caseId, `${this.s.owner} refunded your ${money(p.amount)}.`, { kind: 'status' }); return { ok: true }; }
  callsMissed() { const say = m => { const c = m.caseId && this.case(m.caseId); if (m.result === 'off') return ['Not texted. Texting back is off', 'void']; if (m.result === 'optout' || c?.optOut) return ['Asked for no more texts', 'void']; const b = this.bookings(b => b.caseId === m.caseId).at(-1); if (b && ['confirmed', 'completed', 'awaiting_approval', 'awaiting_deposit'].includes(b.status)) return [b.status === 'confirmed' ? 'Booked' : LABEL[b.status], b.status]; if (m.result === 'again') return ['Called again. Already texted today', 'void']; return c?.turn ? ['They answered my text', 'paid'] : ['Texted back, no answer yet', 'waiting']; };
    return this.db.all('miss').slice(-30).reverse().map(m => { const c = m.caseId && this.case(m.caseId), [status, tone] = say(m); return { id: m.id, caseId: m.caseId, name: c?.name || '', phone: m.phone, about: c?.problem || '', at: this.when(m.at), status, tone, open: !!c && !c.optOut && !c.ended }; }); }

  /* missed calls */
  missedCall(phone) {
    const n = String(phone || '').replace(/\D/g, '').slice(-10), s = this.s; if (n.length !== 10) return { error: 'That is not a phone number.' }; const p = n.replace(/(...)(...)(....)/, '$1-$2-$3'), same = this.db.all('case').filter(c => c.phone === p), rec = (result, caseId) => this.db.put('miss', { id: this.id('M'), at: this.now(), phone: p, result, caseId: caseId || null });
    this.log('missed_call', `Missed a call from ${p}`, 'app'); if (!s.missed.on) { rec('off'); return { error: 'Texting back is turned off, so I only wrote the call down.' }; } if (same.some(c => c.optOut)) { rec('optout'); return { error: 'That person asked for no more messages, so I sent nothing.' }; }
    const recent = same.find(c => c.missedAt && this.now() - c.missedAt < 1440 * MIN); if (recent) { rec('again', recent.id); return { error: 'I already texted that number today, so I did not send another.' }; }
    const c = this.db.put('case', { id: this.id('C'), at: this.now(), turn: 0, name: '', phone: p, address: '', problem: '', okToContact: false, optOut: false, followups: 0, warnings: 0, ended: false, told: [], lastCustomerAt: 0, via: 'text', missedAt: this.now() });
    this.say(c.id, `Hey, sorry we missed your call! This is the digital receptionist for ${s.business}. What's going on? I can help right here by text. Reply STOP to opt out.`); rec('texted', c.id); this.log('missed_text', `Texted ${p} back`, 'app', { caseId: c.id }); return { ok: true, caseId: c.id };
  }

  /* after the job: reviews and reminders */
  after(b) {
    const c = this.case(b.caseId), v = this.service(b.serviceId), s = this.s; if (s.reviews.on) this.db.put('review', { id: this.id('V'), caseId: c.id, at: this.now() + s.reviews.after * MIN, done: false });
    if (v?.remind && !c.optOut && !c.ended) { const r = this.db.put('remind', { id: this.id('R'), caseId: c.id, service: v.name, at: this.now() + v.remind * 30.44 * 1440 * MIN, status: 'offered' }); this.say(c.id, `Thanks for having us out! Want me to send you one message when it's time for your next ${v.name.toLowerCase()}? That'd be in about ${v.remind === 12 ? 'a year' : v.remind + ' months'}. It's totally up to you, and you can stop it anytime.`, { kind: 'remind', remindId: r.id }); }
  }
  setReminder(caseId, yes) { const r = this.db.all('remind').filter(r => r.caseId === caseId && r.status === 'offered').at(-1); if (!r) return { error: 'There is no reminder to answer.' }; r.status = yes ? 'on' : 'no'; this.db.put('remind', r); this.log('reminder', yes ? `Customer said yes to a reminder ${this.when(r.at)}` : 'Customer said no to a reminder', 'customer', { caseId }); return { ok: true, note: yes ? 'Saved. Confirm in a few words.' : 'Fine. Say so kindly.' }; }

  /* the weekly report */
  nextReport() { const s = this.s, d = local(this.now(), s.tz).date; for (let i = 0; i < 9; i++) { const x = addDays(d, i), t = toMs(x, s.report.min, s.tz); if (new Date(x + 'T12:00Z').getUTCDay() === s.report.dow && t > this.now()) return t; } }
  report() {
    const from = this.now() - 7 * 1440 * MIN, cs = this.db.all('case').filter(c => c.turn && c.lastCustomerAt >= from), bs = this.bookings(b => b.confirmedAt >= from && ['confirmed', 'completed'].includes(b.status)), missed = this.db.all('case').filter(c => c.missedAt >= from);
    const value = bs.reduce((n, b) => n + (b.price?.amount || 0) + b.fees.reduce((m, f) => m + f.amount, 0), 0), open = this.db.all('question').filter(q => q.open).length + this.db.all('esc').filter(e => ['open', 'unfilled'].includes(e.status)).length + this.bookings(b => b.status === 'awaiting_approval').length;
    return { helped: cs.length, booked: bs.length, value, unpriced: bs.filter(b => !b.price?.amount).length, after: cs.filter(c => c.afterHours).length, missed: missed.length, saved: missed.filter(c => bs.some(b => b.caseId === c.id)).length, open };
  }
  reportText() {
    const r = this.report(), n = (x, a, b) => `${x} ${x === 1 ? a : b}`; if (!r.helped && !r.missed) return `Here's your week, ${this.s.owner}. It was quiet, with no new customers. Sharing your link on your Google and Facebook pages is the quickest way to change that.`;
    return [`Here's your week, ${this.s.owner}.`, `I helped ${n(r.helped, 'person', 'people')} and booked ${n(r.booked, 'visit', 'visits')}${r.value ? `, starting at about ${money(r.value)}` : ''}.`, r.unpriced ? `${n(r.unpriced, 'visit gets', 'visits get')} priced once you take a look.` : '', r.after ? `${n(r.after, 'person', 'people')} reached out after you closed.` : '', r.missed ? `I texted back ${n(r.missed, 'missed call', 'missed calls')}${r.saved ? `, and ${n(r.saved, 'turned into a booking', 'turned into bookings')}` : ''}.` : '', r.open ? `${n(r.open, 'thing still needs', 'things still need')} you.` : 'Nothing is waiting on you.'].filter(Boolean).join(' ');
  }
  sendReport() { const t = this.reportText(); this.msg(OWNER, 'ai', t, { kind: 'report' }); this.log('report', 'Sent the weekly report', 'app'); }

  confirm(b, who) {
    const old = b.replaces && this.db.get('booking', b.replaces); if (old && TAKES_TIME.includes(old.status)) this.move(old, 'rescheduled', who);
    this.move(b, 'confirmed', who); this.say(b.caseId, `You're all set! ${b.serviceName}, ${this.when(b.start)}, is confirmed.`, { kind: 'status', bookingId: b.id });
    this.notify(this.s.owner, `Confirmed: ${b.serviceName}, ${this.when(b.start)}.`, { bookingId: b.id });
  }
  decide(bookingId, yes) {
    this.tick(); const b = this.db.get('booking', bookingId); if (!b) return { error: 'No such booking.' };
    if (b.status !== 'awaiting_approval') return { error: `That booking is ${LABEL[b.status].toLowerCase()}.` };
    if (yes) { if (this.clash(b.start, b.end, [b.id, b.replaces])) return { error: 'Another booking now overlaps that time.' }; this.settle(b, 'owner'); return { ok: true }; }
    this.move(b, 'declined', 'owner'); const o = this.openings(this.service(b.serviceId) || { minutes: 60 }, null, 1)[0];
    this.say(b.caseId, `I'm sorry, ${this.s.owner} can't make ${this.when(b.start)} after all, so that visit is not confirmed.${b.replaces ? ' Your original booking still stands.' : ''}${o ? ` The next opening is ${this.when(o)}. Want me to hold it?` : ''}`, { kind: 'status' }); return { ok: true };
  }
  cancel(caseId, bookingId, who = 'customer') { const b = this.db.get('booking', bookingId); if (!b || caseId && b.caseId !== caseId || !NEXT[b.status].includes('canceled')) return { error: 'There is no active booking to cancel.' }; this.move(b, 'canceled', who); this.say(b.caseId, `Canceled: ${b.serviceName}${b.start ? ', ' + this.when(b.start) : ''}.`, { kind: 'status' }); this.notify(this.s.owner, `Canceled: ${b.serviceName}${b.start ? ', ' + this.when(b.start) : ''}.`); return { ok: true }; }
  complete(bookingId) { const b = this.db.get('booking', bookingId); if (b?.status !== 'confirmed') return { error: 'Only a confirmed booking can be completed.' }; this.move(b, 'completed', 'owner'); this.after(b); return { ok: true }; }

  /* customer details */
  details(caseId, d) {
    const c = this.case(caseId), out = {};
    if (d.phone) { const n = String(d.phone).replace(/\D/g, '').replace(/^1(?=\d{10}$)/, ''); if (n.length === 10) c.phone = n.replace(/(...)(...)(....)/, '$1-$2-$3'); else out.phone_problem = 'That number is not 10 digits. Ask them to check it.'; }
    for (const k of ['name', 'address', 'problem']) if (d[k]) c[k] = clip(d[k], 300);
    if (d.ok_to_contact === true && !c.optOut) c.okToContact = true;
    this.save(c); this.log('details', `Saved ${Object.keys(d).join(', ')}`, 'receptionist', { caseId });
    const e = this.openEsc(caseId); if (e) this.notify(e.step === 'owner' ? this.s.owner : this.s.backups[e.i].name, `Update on the urgent request: ${this.who(c)}`, { escId: e.id });
    return { saved: true, still_needed: this.missing(c), ...out };
  }
  who(c) { return [c.name || 'Name not given yet', c.phone || 'no number yet', c.address].filter(Boolean).join(', '); }
  question(caseId, q) { const c = this.case(caseId); if (!c.phone) return { error: 'Get their name and best number first, so the owner can answer them.' }; this.db.put('question', { id: this.id('Q'), caseId, q: clip(q, 500), open: true, at: this.now() }); this.notify(this.s.owner, `${this.who(c)} asked: "${clip(q, 500)}"`); return { ok: true, sent_to: this.s.owner }; }
  photos(caseId) { return this.msgs(caseId).filter(m => m.photo).map(m => m.photo); }
  closeQuestions(caseId) { for (const q of this.db.all('question').filter(q => q.open && q.caseId === caseId)) { q.open = false; this.db.put('question', q); } }
  callOpen(caseId) { return this.db.all('call').find(c => c.open && c.caseId === caseId); }

  /* the owner answers, and the receptionist tells the customer */
  relay(caseId, text) { // text is already written for the customer, never the owner's raw words
    const c = this.case(caseId), t = clip(text, 600); if (!c || !t) return { error: 'Tell me what to say first.' }; if (c.optOut || c.ended) return { error: 'This customer asked for no more messages, or the chat has ended.' };
    this.say(caseId, t, { kind: 'owner_reply' }); this.closeQuestions(caseId);
    this.log('owner_reply', `Told ${c.name || 'the customer'}: "${t}"`, 'owner', { caseId }); return { ok: true };
  }
  promiseCall(caseId, minutes) {
    const c = this.case(caseId), m = +minutes; if (!c?.phone) return { error: "I don't have a phone number for this customer yet." }; if (!(m >= 0 && m <= 2880)) return { error: 'Tell me when you plan to call.' };
    if (c.optOut || c.ended) return { error: 'This customer asked for no more messages, or the chat has ended.' };
    const old = this.callOpen(caseId); if (old) { old.open = false; this.db.put('call', old); } const due = this.now() + m * MIN, s = this.s;
    this.db.put('call', { id: this.id('T'), caseId, due, checkAt: due + 15 * MIN, open: true, asked: false }); this.closeQuestions(caseId);
    const e = this.openEsc(caseId); if (e) { e.status = 'calling'; this.db.put('esc', e); }
    this.say(caseId, `${c.name ? c.name + ', good' : 'Good'} news. ${s.owner} is going to call you ${m === 0 ? 'now' : m <= 120 ? `within the next ${span(m)}` : this.when(due)} at ${c.phone}, so keep your phone close. If you miss each other, tell me and I'll sort it out.`, { kind: 'status' });
    this.log('call_planned', `${s.owner} will call ${c.name || c.phone} by ${this.when(due)}`, 'owner', { caseId }); return { ok: true };
  }
  talked(caseId) { const c = this.case(caseId); if (!c) return { error: 'No such customer.' }; this.closeQuestions(caseId); this.log('call_result', `Already talked with ${c.name || c.phone}`, 'owner', { caseId }); if (!c.optOut && !c.ended) this.say(caseId, `I'm so glad you and ${this.s.owner} got to talk. If you need to book a time or anything else comes up, I'm right here.`, { kind: 'status' }); return { ok: true }; }
  callResult(callId, talked) {
    const t = this.db.get('call', callId), s = this.s; if (!t?.open) return { error: 'That call is already closed.' }; const c = this.case(t.caseId); t.open = false; this.db.put('call', t);
    this.log('call_result', `${talked ? 'Talked with' : "Couldn't reach"} ${c.name || c.phone}`, 'owner', { caseId: c.id });
    if (!c.optOut && !c.ended) this.say(c.id, talked ? `I'm so glad you and ${s.owner} got to talk. If you need to book a time or anything else comes up, I'm right here.` : `${s.owner} just tried to call you and missed you. Is ${c.phone} still the best number, and when's a good time to try again?`, { kind: 'status' }); return { ok: true };
  }
  stop(caseId) { const c = this.case(caseId); c.optOut = true; c.okToContact = false; this.save(c); this.log('opt_out', 'Customer asked for no more messages', 'customer', { caseId }); return { ok: true, note: 'No follow-ups will ever be sent. Say so once, briefly.' }; }

  /* safety: fixed words, no waiting on anyone */
  safety(caseId, id) {
    const s = SAFETY[id]; if (!s) return { error: 'Unknown safety type.' }; const c = this.case(caseId);
    this.say(caseId, s.text + NOT_DISPATCH, { kind: 'safety' }); c.safety = id; this.save(c);
    this.log('safety', `${s.label}. Sent the fixed safety message.`, 'app', { caseId, safety: id }); this.notify(this.s.owner, `Safety emergency reported: ${s.label}. The customer was told to contact emergency services. ${this.who(c)}`); return { ok: true, note: 'The safety message was sent. Do not add safety advice of your own.' };
  }

  /* urgent requests */
  openEsc(caseId) { return this.db.all('esc').find(e => e.caseId === caseId && e.status === 'open'); }
  canWait(caseId) { // they asked for tomorrow, tomorrow is open, and nobody at risk was mentioned
    const said = this.msgs(caseId).filter(m => m.who === 'customer').map(m => m.text), t = said.at(-1) || '';
    if (!/\btomorrow\b/i.test(t) || /\b(today|tonight|now|asap|right away|immediately)\b|\b(before|until|till|by|wait\w*( for)?) tomorrow\b/i.test(t) || /\b(baby|babies|infant|newborn|toddler|elderly|grandm\w+|grandp\w+|oxygen|pregnant|disabled|dialysis)\b|\b([7-9]\d|1[01]\d)( |-)?(years?|yrs?)?( |-)?old\b/i.test(said.join(' '))) return false;
    const day = addDays(local(this.now(), this.s.tz).date, 1); return this.s.services.some(v => this.openings(v, day, 1, 1).length) ? day : false;
  }
  startUrgent(caseId, type, summary) {
    const u = this.pack.urgent[type]; if (!u) return { error: 'That is not an urgent type for this business. Help them book or ask the owner.' };
    if (this.openEsc(caseId)) return { note: 'An urgent request is already open for this customer. Answer from the case file.' };
    const c = this.case(caseId); if (!c.problem) { c.problem = clip(summary, 300); this.save(c); }
    const day = this.canWait(caseId);
    if (day) { if (u.steps && !c.told.includes(type)) { c.told.push(type); this.save(c); this.say(caseId, `Oh no, I'm so sorry you're dealing with that. Let's get you taken care of.\n\n${u.steps}`, { kind: 'steps' }); } this.log('booking_path', 'They asked for tomorrow, so I offered regular times instead of paging anyone', 'app', { caseId }); return { ok: true, urgent: false, note: `They asked for tomorrow, so this is a regular booking. Nobody was notified and there is no after-hours fee. Use check_openings from ${day} and offer two or three times. If they say they need someone sooner, use start_urgent then.` }; }
    if (!c.told.includes(type)) { c.told.push(type); this.save(c); if (u.steps) this.say(caseId, `Oh no, I'm so sorry you're dealing with that. Let's get you some help.\n\n${u.steps}`, { kind: 'steps' }); else this.say(caseId, `I hear you, and I'd love to get someone to you today. I'm asking ${this.s.owner} right now.`, { kind: 'status' }); }
    const b = this.db.put('booking', { id: this.id('B'), caseId, serviceId: 'urgent', serviceName: `Urgent visit (${u.label.toLowerCase()})`, price: null, start: null, end: null, fees: [], status: 'requested', urgent: true, at: this.now(), holdUntil: null, cardTurn: c.turn });
    this.log('status', `${b.serviceName}: Requested`, 'customer', { bookingId: b.id, caseId, to: 'requested' });
    const w = this.s.urgent.window, e = this.db.put('esc', { id: this.id('E'), caseId, bookingId: b.id, type, summary: clip(summary, 300), step: 'owner', i: -1, deadline: this.now() + w * MIN, status: 'open' });
    this.log('escalation', `Asked ${this.s.owner}. Response window: ${span(w)}.`, 'app', { caseId }); this.notify(this.s.owner, `URGENT: ${u.label}. "${e.summary}" ${this.who(c)}. Can you take it?`, { escId: e.id });
    const f = this.feesFor(this.now(), true); if (f.length) { this.say(caseId, this.feeNote(f), { kind: 'fees' }); c.feeTold = true; this.save(c); this.log('fees_shown', f.map(x => `${x.label} ${money(x.amount)}`).join(', '), 'app', { caseId }); }
    return { ok: true, still_needed: this.missing(c), note: `${this.s.owner} has been notified. No visit is confirmed. The app already sent the first steps, so do not repeat them.` };
  }
  accept(escId, startLocal, deposit = 0) {
    this.tick(); const e = this.db.get('esc', escId), t = this.parse(startLocal); if (!e || !['open', 'unfilled'].includes(e.status)) return { error: 'That request is no longer open.' }; if (!t || t < this.now() - 5 * MIN) return { error: 'Give a time that has not passed.' };
    const old = this.db.get('booking', e.bookingId), by = e.step === 'owner' || e.status === 'unfilled' ? this.s.owner : this.s.backups[e.i].name; let b = old;
    if (b.status !== 'requested') b = { ...old, id: this.id('B'), status: 'requested' };
    Object.assign(b, { deposit: deposit > 0 && deposit < 100000 ? deposit : 0, start: t, end: t + 60 * MIN, fees: this.feesFor(t, true), by, holdUntil: this.now() + this.s.offerMinutes * MIN }); this.db.put('booking', b); this.move(b, 'held', by === this.s.owner ? 'owner' : 'backup', `${by} can come`);
    e.status = 'accepted'; this.db.put('esc', e); this.log('escalation', `${by} offered ${this.when(t)}`, by === this.s.owner ? 'owner' : 'backup', { caseId: e.caseId });
    this.showCard(b, `${by} can come ${this.when(t)}. Would you like me to lock that in for you?`); return { ok: true };
  }
  decline(escId) { this.tick(); const e = this.db.get('esc', escId); if (!e || e.status !== 'open') return { error: 'That request is no longer open.' }; this.log('escalation', `${e.step === 'owner' ? this.s.owner : this.s.backups[e.i].name} declined`, e.step, { caseId: e.caseId }); this.nextContact(e, 'declined'); return { ok: true }; }
  nextContact(e, why) {
    const s = this.s, c = this.case(e.caseId); let i = e.i + 1; while (s.backups[i] && !s.backups[i].authorized) i++;
    const last = e.step === 'owner' ? s.owner : s.backups[e.i]?.name, reason = why === 'declined' ? `${last} can't take this one` : `${last} hasn't answered yet`;
    if (s.backups[i]) { Object.assign(e, { step: 'backup', i, deadline: this.now() + s.urgent.window * MIN }); this.db.put('esc', e); const n = s.backups[i].name; this.log('escalation', `Asked ${n}, an authorized backup`, 'app', { caseId: e.caseId }); this.notify(n, `URGENT for ${s.business}: ${this.pack.urgent[e.type].label}. "${e.summary}" ${this.who(c)}. Can you take it?`, { escId: e.id }); this.say(e.caseId, `${reason}, so I'm asking ${n}, ${s.owner}'s backup. No visit is confirmed yet, but I'm still on it and I haven't forgotten about you.`, { kind: 'status' }); return; }
    e.status = 'unfilled'; this.db.put('esc', e); const b = this.db.get('booking', e.bookingId); if (b.status === 'requested') this.move(b, 'declined', 'app', 'Nobody was available');
    this.log('escalation', 'No one was available', 'app', { caseId: e.caseId }); const o = this.openings(s.services[0] || { minutes: 60 }, null, 1)[0];
    this.say(e.caseId, `I'm so sorry. ${reason}, and I don't have anyone else to send right now. I want to be straight with you: no visit is confirmed.${o ? ` The next opening is ${this.when(o)}, and I can hold it for you.` : ''} If this can't wait, please contact another qualified provider now. I'd rather you get help than wait on us.`, { kind: 'status' }); this.notify(s.owner, `Nobody was available for the urgent request from ${this.who(c)}. You can still take it.`);
  }

  /* upset, abusive or threatening */
  abuse(caseId, level) {
    const c = this.case(caseId);
    if (level !== 'threat' && !c.warnings) { c.warnings = 1; this.save(c); this.say(caseId, `I want to help you with this. I do need us to keep it respectful, or I'll have to end this chat.`, { kind: 'warning' }); this.log('abuse_warning', 'Gave one calm warning', 'receptionist', { caseId }); return { ok: true, note: 'The one warning was given. Add nothing about their behavior.' }; }
    c.ended = true; c.okToContact = false; this.save(c); const threat = level === 'threat';
    this.say(caseId, `I'm ending this chat now. ${threat ? 'This has been reported.' : `${this.s.owner} will get a summary of your request.`} If you're ever in immediate danger, call 911.`, { kind: 'ended' });
    this.log(threat ? 'threat' : 'abuse_ended', threat ? 'Serious threat. Chat ended.' : 'Abuse continued after a warning. Chat ended.', 'receptionist', { caseId }); this.notify(this.s.owner, `${threat ? 'THREAT reported. ' : ''}I ended a chat with ${this.who(c)}. They wanted: ${c.problem || 'not clear'}. Last message: "${clip(this.msgs(caseId).filter(m => m.who === 'customer').at(-1)?.text, 300)}"`);
    if (threat) this.notify('Tiny Receptionist safety team', `Threat reported at ${this.s.business}, case ${caseId}.`); return { ok: true, ended: true };
  }

  /* the timer */
  tick() {
    const now = this.now(), s = this.s;
    for (const b of this.bookings(b => b.holdUntil && b.holdUntil <= now && HOLDING.includes(b.status))) {
      const waiting = b.status === 'awaiting_approval', unpaid = b.status === 'awaiting_deposit'; this.move(b, 'expired', 'app', 'The hold ran out'); const o = b.urgent ? null : this.openings(this.service(b.serviceId) || { minutes: 60 }, null, 1)[0];
      this.say(b.caseId, `The hold on ${this.when(b.start)} has ended${waiting ? ` because ${s.owner} hasn't approved it yet` : unpaid ? ' because the deposit didn\'t come through' : ''}, so that visit is not confirmed.${b.replaces ? ' Your original booking still stands.' : ''}${o ? ` The next opening is ${this.when(o)}. Want me to hold it?` : ''}`, { kind: 'status' }); this.notify(s.owner, `The hold for ${b.serviceName} ${this.when(b.start)} expired.`);
    }
    for (const e of this.db.all('esc').filter(e => e.status === 'open' && e.deadline <= now)) { this.log('escalation', `${e.step === 'owner' ? s.owner : s.backups[e.i].name} didn't answer in time`, 'app', { caseId: e.caseId }); this.nextContact(e, 'silent'); }
    for (const v of this.db.all('review').filter(v => !v.done && v.at <= now)) { v.done = true; this.db.put('review', v); const c = this.case(v.caseId); if (!s.reviews.link) this.notify(s.owner, `I'd love to ask ${c.name || 'your last customer'} for a Google review. Send me your review link and I'll start asking.`); else if (c.okToContact && !c.optOut && !c.ended) { this.say(c.id, `Hi${c.name ? ' ' + c.name : ''}, thanks again for choosing ${s.business}! Would you share how it went in a quick Google review? Good or bad, it helps your neighbors and it helps us: ${s.reviews.link}`, { kind: 'status' }); this.log('review_asked', 'Asked for a Google review', 'app', { caseId: c.id }); } }
    for (const r of this.db.all('remind').filter(r => r.status === 'on' && r.at <= now)) { r.status = 'sent'; this.db.put('remind', r); const c = this.case(r.caseId); if (!c.optOut && !c.ended) { this.say(c.id, `Hi${c.name ? ' ' + c.name : ''}! It's the digital receptionist for ${s.business}. You asked me to let you know when it was time for your next ${r.service.toLowerCase()}, and it's time. Want me to find you a spot?`, { kind: 'status' }); this.log('reminder_sent', r.service, 'app', { caseId: c.id }); } }
    const rep = this.db.get('due', 'report'); if (rep && rep.at <= now) { if (s.report.on) this.sendReport(); this.db.put('due', { id: 'report', at: this.nextReport() }); }
    for (const t of this.db.all('call').filter(t => t.open && !t.asked && t.checkAt <= now)) { t.asked = true; this.db.put('call', t); const c = this.case(t.caseId); if (!c.optOut && !c.ended) this.say(c.id, `Just checking in${c.name ? ', ' + c.name : ''}. Did ${s.owner} get a hold of you? If not, tell me and I'll go nudge ${s.owner} for you.`, { kind: 'status' }); this.notify(s.owner, `Did you reach ${this.who(c)}? You planned to call by ${this.when(t.due)}.`); this.log('call_check', 'Checked whether the call happened', 'app', { caseId: c.id }); }
    for (const c of this.db.all('case')) if (this.followDue(c) !== null && this.followDue(c) <= now) { c.followups++; this.save(c); this.say(c.id, `Hi${c.name ? ' ' + c.name : ''}, it's the digital receptionist for ${s.business}, checking back once about your request. If you'd still like help, reply here and I'll find you a time. If not, no need to do anything. I won't message again.`, { kind: 'followup' }); this.log('followup', 'Sent the one follow-up', 'app', { caseId: c.id }); }
  }
  followDue(c) { const f = this.s.followup; return c.okToContact && c.phone && !c.optOut && !c.ended && !c.safety && c.turn && c.followups < Math.min(1, f.max) && !this.openEsc(c.id) && !this.callOpen(c.id) && !this.bookings(b => b.caseId === c.id && ['awaiting_approval', 'awaiting_deposit', 'confirmed', 'completed'].includes(b.status)).length ? c.lastCustomerAt + f.after * MIN : null; }
  nextDue() { const t = [...(this.db.get('due', 'report') ? [this.db.get('due', 'report').at] : []), ...this.db.all('review').filter(v => !v.done).map(v => v.at), ...this.db.all('remind').filter(r => r.status === 'on').map(r => r.at), ...this.bookings(b => b.holdUntil).map(b => b.holdUntil), ...this.db.all('esc').filter(e => e.status === 'open').map(e => e.deadline), ...this.db.all('call').filter(t => t.open && !t.asked).map(t => t.checkAt), ...this.db.all('case').map(c => this.followDue(c)).filter(x => x !== null)]; return t.length ? Math.min(...t) : null; }

  /* owner settings, changed by talking. look() checks and describes, apply() saves. */
  look(kind, a = {}) {
    const s = this.s, v = a.service ? this.service(a.service) : null, amt = typeof a.amount === 'number' && a.amount >= 0 && a.amount < 100000, r = (title, from, to, warn) => ({ title, from, to, warn: warn || '' }), dn = d => new Date(d + 'T12:00Z').toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' });
    const busy = (d, x, y) => { const l = this.bookings(b => b.start && TAKES_TIME.includes(b.status) && local(b.start, s.tz).date === d && local(b.start, s.tz).min < y && x < local(b.start, s.tz).min + (b.end - b.start) / MIN); return l.length ? `Already booked then: ${l.map(b => `${this.case(b.caseId)?.name || 'a customer'} at ${clock(local(b.start, s.tz).min)}`).join(', ')}. This won't cancel anyone.` : ''; };
    const type = a.price_type || 'exact', price = type === 'quote' ? { type } : { type, amount: a.amount }, okPrice = ['exact', 'from', 'quote'].includes(type) && (type === 'quote' || amt && a.amount > 0);
    switch (kind) {
      case 'price': return v && okPrice && r(v.name, priceText(v.price), priceText({ ...price, type: a.price_type || (v.price.type === 'quote' ? 'exact' : v.price.type) }), v.price.amount && a.amount && (a.amount < v.price.amount / 2 || a.amount > v.price.amount * 2) ? "That's a big change, so please check it." : '');
      case 'add_service': return a.name && !this.service(a.name) && okPrice && a.minutes >= 15 && a.minutes <= 600 && r(`New service: ${clip(a.name, 60)}`, '', `${priceText(price)}, ${span(a.minutes)}`);
      case 'remove_service': return v && s.services.length > 1 && r(`Remove ${v.name}`, '', 'Customers can no longer book it');
      case 'duration': return v && a.minutes >= 15 && a.minutes <= 600 && r(`${v.name} length`, span(v.minutes), span(a.minutes));
      case 'approval': { const m = { auto: 'confirm automatically', manual: 'wait for your approval' }; if (!m[a.mode]) return null; if (v) return r(`${v.name} bookings`, '', m[a.mode]); const sc = { all: 'All bookings', during_hours: 'Bookings made during business hours', after_hours: 'Bookings made after hours' }[a.scope]; return sc && r(sc, '', m[a.mode]); }
      case 'hours': return DAYS[a.weekday] && (a.closed || isMin(a.open) && isMin(a.close) && a.open < a.close) && r(`Every ${DAYS[a.weekday]}`, s.hours[a.weekday] ? s.hours[a.weekday].map(clock).join(' to ') : 'closed', a.closed ? 'closed' : `${clock(a.open)} to ${clock(a.close)}`);
      case 'day_hours': return isDate(a.date) && isMin(a.open) && isMin(a.close) && a.open < a.close && r(dn(a.date), '', `${clock(a.open)} to ${clock(a.close)}`, busy(a.date, a.close, 1440) || busy(a.date, 0, a.open));
      case 'block': return isDate(a.date) && isMin(a.from) && isMin(a.to) && a.from < a.to && r(`Block off ${dn(a.date)}`, '', `${clock(a.from)} to ${clock(a.to)}`, busy(a.date, a.from, a.to));
      case 'fee': return a.label && amt && ['always', 'after_hours', 'urgent'].includes(a.when) && r(clip(a.label, 60), '', a.amount ? `${money(a.amount)}, ${{ always: 'every visit', after_hours: 'visits outside business hours', urgent: 'urgent visits' }[a.when]}` : 'removed');
      case 'hold_length': return a.minutes >= 15 && a.minutes <= 4320 && r('How long I hold a time', span(s.holdMinutes), span(a.minutes));
      case 'response_window': return a.minutes >= 1 && a.minutes <= 240 && r('How long I wait before asking your backup', span(s.urgent.window), span(a.minutes));
      case 'backup_add': return a.name && String(a.contact || '').replace(/\D/g, '').length >= 10 && r(`Add ${clip(a.name, 40)} as a backup`, '', clip(a.contact, 40), 'They will get customer names, numbers and addresses for urgent requests.');
      case 'backup_remove': return s.backups.some(b => b.name.toLowerCase() === clip(a.name, 40).toLowerCase()) && r(`Remove ${clip(a.name, 40)} as a backup`, '', 'They get no more customer information');
      case 'travel': return a.minutes >= 0 && a.minutes <= 240 && r('Travel time between jobs', span(s.travel), span(a.minutes));
      case 'followup': return [0, 1].includes(a.max) && r('Follow-up when a customer goes quiet', s.followup.max ? 'one message' : 'none', a.max ? 'one message' : 'none');
      case 'teach': return clip(a.text, 400).length > 5 && r('Something I should tell customers', '', clip(a.text, 400));
      case 'deposit': return amt && (!a.service || v) && r(`Deposit${v ? ' for ' + v.name : ' to book'}`, s.deposit.amount ? money(s.deposit.amount) : 'none', a.amount ? `${money(a.amount)}, shown before they agree` : 'none');
      case 'review_link': return /^https:\/\/[^\s"<>]{6,250}$/.test(a.link || '') && r('Your Google review link', '', a.link, 'I ask every customer who finished a job and said I can message them, not only the happy ones. Google requires that.');
      case 'reviews': case 'missed_text': case 'weekly_report': return typeof a.on === 'boolean' && r({ reviews: 'Asking for reviews', missed_text: 'Texting back missed calls', weekly_report: 'Your weekly report' }[kind], '', a.on ? 'on' : 'off');
      case 'remind': return v && Number.isInteger(a.months) && a.months >= 0 && a.months <= 36 && r(`Reminder after a ${v.name.toLowerCase()}`, v.remind ? `${v.remind} months` : 'none', a.months ? `${a.months} months, only if the customer says yes` : 'none');
      case 'business': return (clip(a.name, 60) || clip(a.owner, 40) || clip(a.area, 200)) && r('Your business', '', [clip(a.name, 60), clip(a.owner, 40) && 'Owner: ' + clip(a.owner, 40), clip(a.area, 200) && 'Area: ' + clip(a.area, 200)].filter(Boolean).join('. '));
      case 'setup': { const l = this.cleanSetup(a); if (!l.services.length && !l.name && !l.hours.length) return null; return r('Set up your business', '', [l.name, l.owner && 'Owner: ' + l.owner, l.area && 'Area: ' + l.area, ...l.services.map(x => `${x.name}, ${priceText(x.price)}, ${span(x.minutes)}`), ...l.hours.map(h => `${DAYS[h.weekday]} ${h.closed ? 'closed' : `${clock(h.open)} to ${clock(h.close)}`}`), ...l.facts].filter(Boolean).join('\n'), [l.guessed.length ? `I guessed 1 hour for: ${l.guessed.join(', ')}. Tell me if that's off.` : '', l.skipped ? `I couldn't read ${l.skipped} of the items.` : '', a.replace_all && s.services.length ? 'This replaces your current service list.' : ''].filter(Boolean).join(' ')); }
      case 'receptionist_name': return r("The receptionist's name", s.receptionistName || 'none', clip(a.name, 30) || 'none', a.name ? 'I will still say I\'m a digital receptionist.' : '');
    }
    return null;
  }
  cleanSetup(a) {
    const out = { name: clip(a.name, 60), owner: clip(a.owner, 40), area: clip(a.area, 200), services: [], hours: [], facts: (a.facts || []).map(f => clip(f, 400)).filter(f => f.length > 5).slice(0, 20), guessed: [], skipped: 0 };
    for (const x of (a.services || []).slice(0, 60)) { const n = clip(x.name, 60), type = ['exact', 'from', 'quote'].includes(x.price_type) ? x.price_type : 'exact'; if (!n || type !== 'quote' && !(x.amount > 0 && x.amount < 100000)) { out.skipped++; continue; } const ok = x.minutes >= 15 && x.minutes <= 600; if (!ok) out.guessed.push(n); out.services.push({ name: n, price: type === 'quote' ? { type } : { type, amount: x.amount }, minutes: ok ? x.minutes : 60 }); }
    for (const h of a.hours || []) if (DAYS[h.weekday] && (h.closed || isMin(h.open) && isMin(h.close) && h.open < h.close)) out.hours.push(h); return out;
  }
  apply(kind, a) {
    const d = this.look(kind, a); if (!d) return { error: 'That change is not valid.' }; const s = this.s, v = a.service ? this.service(a.service) : null, mk = () => a.price_type === 'quote' ? { type: 'quote' } : { type: a.price_type || (v && v.price.type !== 'quote' ? v.price.type : 'exact'), amount: a.amount };
    ({ price: () => { v.price = mk(); }, add_service: () => s.services.push({ id: 's' + (s.seq + 1), name: clip(a.name, 60), price: mk(), minutes: a.minutes }), remove_service: () => { s.services = s.services.filter(x => x !== v); }, duration: () => { v.minutes = a.minutes; },
      approval: () => { if (v) v.approval = a.mode; else if (a.scope === 'all') { s.approval = { default: a.mode, duringHours: null, afterHours: null }; s.services.forEach(x => delete x.approval); } else s.approval[a.scope === 'during_hours' ? 'duringHours' : 'afterHours'] = a.mode; },
      hours: () => { s.hours[a.weekday] = a.closed ? null : [a.open, a.close]; }, day_hours: () => { s.dayHours[a.date] = [a.open, a.close]; }, block: () => s.blocks.push({ date: a.date, from: a.from, to: a.to }),
      fee: () => { s.fees = s.fees.filter(f => f.label.toLowerCase() !== clip(a.label, 60).toLowerCase() && !(f.when === a.when && a.when !== 'always')); if (a.amount) s.fees.push({ id: 'f' + (s.seq + 1), label: clip(a.label, 60), amount: a.amount, when: a.when }); },
      hold_length: () => { s.holdMinutes = a.minutes; }, response_window: () => { s.urgent.window = a.minutes; }, backup_add: () => { s.backups = s.backups.filter(b => b.name !== clip(a.name, 40)); s.backups.push({ name: clip(a.name, 40), contact: clip(a.contact, 40), authorized: true }); },
      backup_remove: () => { s.backups.forEach(b => { if (b.name.toLowerCase() === clip(a.name, 40).toLowerCase()) b.authorized = false; }); }, travel: () => { s.travel = a.minutes; }, followup: () => { s.followup.max = a.max; }, teach: () => s.facts.push(clip(a.text, 400)), deposit: () => { s.deposit = { amount: a.amount, service: v ? v.id : 'all' }; }, review_link: () => { s.reviews.link = a.link; s.reviews.on = true; }, reviews: () => { s.reviews.on = a.on; }, missed_text: () => { s.missed.on = a.on; }, weekly_report: () => { s.report.on = a.on; }, remind: () => { if (a.months) v.remind = a.months; else delete v.remind; },
      business: () => { if (clip(a.name, 60)) s.business = clip(a.name, 60); if (clip(a.owner, 40)) s.owner = clip(a.owner, 40); if (clip(a.area, 200)) s.area = clip(a.area, 200); },
      setup: () => { const l = this.cleanSetup(a); if (l.name) s.business = l.name; if (l.owner) s.owner = l.owner; if (l.area) s.area = l.area; if (a.replace_all && l.services.length) s.services = []; l.services.forEach((x, i) => { const o = this.service(x.name); if (o) Object.assign(o, { price: x.price, minutes: x.minutes }); else s.services.push({ id: `s${s.seq + 1}_${i}`, ...x }); }); for (const h of l.hours) s.hours[h.weekday] = h.closed ? null : [h.open, h.close]; s.facts.push(...l.facts); }, receptionist_name: () => { s.receptionistName = clip(a.name, 30) || null; } })[kind]();
    this.db.put('settings', s); this.log('setting', `${d.title}: ${d.from ? d.from + ' to ' : ''}${d.to}`, 'owner'); return { ok: true, ...d };
  }
}
