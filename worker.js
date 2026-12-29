import { DurableObject } from 'cloudflare:workers';
import { Engine, LABEL, OWNER, toMs, clock, local, priceText, money, addDays } from './engine.js';
import { PACKS } from './packs.js';
import { SAFETY } from './safety.js';
import { customerTurn, ownerTurn, ownerYes, ownerNo, claude, MODELS, DEFAULT_MODEL } from './brain.js';
import { TESTS, grade } from './conversations.js';
import PAGE from './page.html';

class SqlStore { // one private database per business, so nothing can leak between them
  constructor(sql) { this.sql = sql; this.m = new Map(); sql.exec('CREATE TABLE IF NOT EXISTS rec (k TEXT, id TEXT, j TEXT, PRIMARY KEY (k, id))'); for (const r of sql.exec('SELECT k, id, j FROM rec ORDER BY rowid')) this.m.set(r.k + ':' + r.id, JSON.parse(r.j)); }
  get(k, id) { return this.m.get(k + ':' + id); }
  all(k) { return [...this.m].filter(([x]) => x.startsWith(k + ':')).map(([, v]) => v); }
  put(k, o) { if (k === 'log' && this.m.has('log:' + o.id)) throw new Error('The activity log cannot be changed.'); this.m.set(k + ':' + o.id, o); this.sql.exec('INSERT INTO rec (k, id, j) VALUES (?, ?, ?) ON CONFLICT (k, id) DO UPDATE SET j = excluded.j', k, o.id, JSON.stringify(o)); return o; }
  clear() { const keep = this.m.get('meta:main'); this.m.clear(); this.sql.exec("DELETE FROM rec WHERE k != 'meta'"); if (keep) this.m.set('meta:main', keep); }
}
function card(e, id) { const b = e.db.get('booking', id); return { title: b.serviceName, when: b.start ? e.when(b.start) : '', price: b.price ? priceText(b.price) : '', fees: [...b.fees.map(f => ({ label: f.label, amount: money(f.amount) })), ...(b.deposit ? [{ label: 'Deposit, goes toward your total', amount: money(b.deposit) }] : [])], note: b.price?.type === 'exact' && !b.note ? '' : b.note || "The final cost depends on what the work needs, so I can't guarantee a total before it's looked at.", status: LABEL[b.status], raw: b.status, until: b.holdUntil ? e.when(b.holdUntil) : '' }; }
function week(h) { const n = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'], g = []; for (const k of [1, 2, 3, 4, 5, 6, 0]) { const v = h[k] ? h[k].map(clock).join(' to ') : '', l = g.at(-1); if (l && l.v === v) l.e = n[k]; else g.push({ a: n[k], e: n[k], v }); } return g.filter(x => x.v).map(x => `${x.a === x.e ? x.a : x.a + ' to ' + x.e}, ${x.v}`); }
function extras(e) { const t = local(e.now(), e.s.tz).date, end = addDays(t, 7), f = d => new Date(d + 'T12:00Z').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' }); return [...Object.entries(e.s.dayHours).filter(([d]) => d >= t && d < end).map(([d, h]) => `${f(d)}: ${h.map(clock).join(' to ')}`), ...e.s.blocks.filter(b => b.date >= t && b.date < end).map(b => `${f(b.date)}: not available ${clock(b.from)} to ${clock(b.to)}`)]; }
const DAY = () => new Date().toISOString().slice(0, 10);

export class Business extends DurableObject {
  constructor(ctx, env) { super(ctx, env); this.db = new SqlStore(ctx.storage.sql); this.e = new Engine(this.db, () => Date.now() + (this.db.get('meta', 'main')?.skip || 0)); this.busy = false; if (!this.db.get('settings', 'main')) this.start('plumbing'); }
  meta(x) { const m = { id: 'main', skip: 0, day: DAY(), n: 0, ...this.db.get('meta', 'main'), ...x }; return this.db.put('meta', m); }
  start(pack, blank) { this.meta({ skip: 0 }); this.e.setup(PACKS[pack] ? pack : 'plumbing', blank); this.meta({ caseId: this.e.newCase().id }); this.e.msg(OWNER, 'ai', blank ? "Hey there! Let's get you set up. Send me a photo of your price list, paste what's on your website or Facebook page, or just tell me what you do and what you charge." : `Hey ${this.e.s.owner}! What can I take off your plate? You can change a price, block off time, or ask me about your day.`); }
  spend() { const m = this.meta({}); const n = m.day === DAY() ? m.n : 0; if (n >= +(this.env.DAILY_LIMIT || 400)) return false; this.meta({ day: DAY(), n: n + 1 }); return true; }
  async wake() { const d = this.e.nextDue(); if (d === null) return this.ctx.storage.deleteAlarm(); await this.ctx.storage.setAlarm(Math.max(Date.now() + 500, d - this.meta({}).skip)); }
  async alarm() { this.e.tick(); await this.wake(); }
  state() {
    const e = this.e, m = this.meta({}), s = e.s, l = local(e.now(), s.tz); e.tick();
    return { pack: s.pack, packs: Object.entries(PACKS).map(([id, p]) => ({ id, label: p.label })), business: s.business, owner: s.owner, now: `${e.when(e.now())}`, skipped: m.skip, ended: e.case(m.caseId).ended,
      customer: e.msgs(m.caseId).map(x => ({ who: x.who, text: x.text, kind: x.kind, bookingId: x.bookingId, photo: x.photo, ...(x.payId ? { pay: (({ id, amount, what, status }) => ({ id, amount: money(amount), what, status }))(this.db.get('pay', x.payId)) } : {}), ...(x.quoteId ? { quote: (({ id, amount, work, status, until }) => ({ id, amount: money(amount), work, status, until: e.when(until).split(' at ')[0] }))(this.db.get('quote', x.quoteId)) } : {}), ...(x.remindId ? { remind: this.db.get('remind', x.remindId).status } : {}), ...(x.kind === 'card' ? { lead: x.lead || '', card: card(e, x.bookingId) } : {}) })), held: e.bookings(b => b.caseId === m.caseId && b.status === 'held').map(b => b.id),
      page: { ...e.pack.page, slug: s.business.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 30), area: s.area }, via: e.case(m.caseId).via || 'web', report: { ...e.report(), value: money(e.report().value) }, reportText: e.reportText(),
      texts: [...this.db.all('notice').filter(n => n.to === s.owner).map(n => ({ who: 'ai', text: n.text, at: n.at, k: +n.id.slice(1) })), ...e.msgs(OWNER).map(x => ({ who: x.who, text: x.text, photo: x.photo, at: x.at, k: +x.id.slice(1) }))].sort((a, b) => a.at - b.at || a.k - b.k).slice(-60), person: (({ name, phone, address }) => ({ name, phone, address }))(e.case(m.caseId)), need: s.need, hello: `Good ${l.min < 720 ? 'morning' : l.min < 1020 ? 'afternoon' : 'evening'}, ${s.owner}.`, date: new Date(l.date + 'T12:00Z').toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' }),
      helped: this.db.all('case').filter(c => c.turn).length, services: s.services.map(v => ({ name: v.name, price: priceText(v.price), minutes: v.minutes, note: v.note || '' })), hours: week(s.hours), extra: extras(e),
      customers: this.db.all('case').filter(c => c.name).map(c => ({ name: c.name, phone: c.phone, address: c.address, photos: e.photos(c.id).slice(-3), visits: e.bookings(b => b.caseId === c.id).map(b => `${b.serviceName}${b.start ? ', ' + e.when(b.start) : ''}: ${LABEL[b.status]}`) })), today: e.bookings(b => b.start && ['confirmed', 'awaiting_approval', 'awaiting_deposit', 'held'].includes(b.status) && local(b.start, s.tz).date === l.date).map(b => b.id),
      ownerChat: e.msgs(OWNER).slice(-60).map(x => ({ who: x.who, text: x.text, photo: x.photo })), pending: (this.db.get('pending', 'now')?.list || []).map(x => x.d),
      approvals: e.bookings(b => b.status === 'awaiting_approval').map(b => ({ id: b.id, title: `${e.case(b.caseId).name}: ${b.serviceName}`, when: e.when(b.start), who: e.who(e.case(b.caseId)), until: e.when(b.holdUntil) })),
      urgent: this.db.all('esc').filter(x => ['open', 'unfilled'].includes(x.status)).map(x => ({ id: x.id, status: x.status, step: x.step, on: x.step === 'owner' ? s.owner : s.backups[x.i].name, summary: x.summary, label: e.pack.urgent[x.type]?.label || 'Urgent request', caseId: x.caseId, phone: e.case(x.caseId).phone, photos: e.photos(x.caseId).slice(-2), who: e.who(e.case(x.caseId)), until: x.status === 'open' ? clock(local(x.deadline, s.tz).min) : '' })),
      questions: this.db.all('question').filter(q => q.open).map(q => ({ id: q.id, caseId: q.caseId, q: q.q, name: e.case(q.caseId).name, phone: e.case(q.caseId).phone, photos: e.photos(q.caseId).slice(-2), who: e.who(e.case(q.caseId)) })),
      missed: { on: s.missed.on, list: e.callsMissed() }, deposit: { amount: s.deposit.amount, label: s.deposit.amount ? money(s.deposit.amount) : 'None', service: s.deposit.service === 'all' ? '' : s.services.find(v => v.id === s.deposit.service)?.name || '' },
      money: (l => ({ waiting: money(l.filter(p => p.status === 'waiting').reduce((a, p) => a + p.amount, 0)), received: money(l.filter(p => p.status === 'paid').reduce((a, p) => a + p.amount, 0)), list: l.slice(-40).reverse().map(p => ({ id: p.id, amount: money(p.amount), what: p.what, status: p.status, booking: !!p.bookingId, at: e.when(p.at), who: e.case(p.caseId).name || e.case(p.caseId).phone || 'Customer', caseId: p.caseId })), who: this.db.all('case').filter(c => (c.name || c.phone) && !c.ended && !c.optOut).slice(-50).reverse().map(c => ({ id: c.id, name: [c.name, c.phone].filter(Boolean).join(', ') })) }))(this.db.all('pay')),
      calls: this.db.all('call').filter(t => t.open).map(t => ({ id: t.id, who: e.who(e.case(t.caseId)), name: e.case(t.caseId).name || 'them', by: e.when(t.due), late: t.asked })),
      bookings: e.bookings().map(b => ({ id: b.id, title: b.serviceName, name: e.case(b.caseId)?.name || 'No name yet', address: e.case(b.caseId)?.address || '', photos: ['confirmed', 'awaiting_approval', 'awaiting_deposit'].includes(b.status) ? e.photos(b.caseId).slice(-3) : [], when: b.start ? e.when(b.start) : 'No time set', at: b.start ? clock(local(b.start, s.tz).min) : '', day: b.start ? e.when(b.start).split(' at ')[0] : '', status: LABEL[b.status], raw: b.status })),
      log: this.db.all('log').filter(x => x.type !== 'tool').slice(-150).reverse().map(x => ({ at: e.when(x.at), who: x.who, type: x.type, text: x.text })),
      safety: e.pack.safety.map(k => ({ label: SAFETY[k].label, text: SAFETY[k].text, reviewed: SAFETY[k].reviewed })), left: Math.max(0, +(this.env.DAILY_LIMIT || 400) - (m.day === DAY() ? m.n : 0)) };
  }
  photo(id) { return this.db.get('photo', id)?.data || null; }
  async act(b) {
    const e = this.e, id = this.meta({}).caseId, text = String(b.text || '').trim().slice(0, b.do === 'owner' ? 6000 : 1500), needsAI = b.do === 'chat' || b.do === 'owner' || b.do === 'photo' || b.do === 'ownerphoto' || b.do === 'tell';
    if (b.do === 'tell' && !e.case(b.id)) return { error: "I can't find that customer." }; if (b.do === 'tell' && (e.case(b.id).optOut || e.case(b.id).ended)) return { error: 'This customer asked for no more messages, or the chat has ended.' };
    if (['photo', 'ownerphoto'].includes(b.do) && (b.do === 'photo' && e.case(id).ended || !/^data:image\/jpeg;base64,[A-Za-z0-9+/=]{100,900000}$/.test(b.img || ''))) return { error: "I couldn't use that photo. Try another one, or a screenshot." };
    if (needsAI) { if (!text && !['photo', 'ownerphoto'].includes(b.do)) return { error: 'Type a message first.' }; if (this.busy) return { error: 'Still answering the last message.' }; if (!this.env.ANTHROPIC_API_KEY) return { error: 'The ANTHROPIC_API_KEY secret is missing in Cloudflare.' }; if (!this.spend()) return { error: "Today's message limit is used up. It resets tonight." }; }
    let err; const u = { in: 0, out: 0, hit: 0, calls: 0 }, model = MODELS[b.model] ? b.model : DEFAULT_MODEL;
    try {
      if (needsAI) { this.busy = true; let more = b.do === 'tell' ? { about: b.id, teach: !!b.teach } : undefined; if (['photo', 'ownerphoto'].includes(b.do)) { const p = this.db.put('photo', { id: e.id('P'), data: b.img.split(',')[1] }); more = { photo: p.id }; } await (b.do === 'photo' ? customerTurn(e, id, text || '(Sent a photo)', claude(this.env, model, u), more) : b.do === 'chat' ? customerTurn(e, id, text, claude(this.env, model, u)) : ownerTurn(e, text || '(Sent a photo)', claude(this.env, model, u), more)); }
      else if (b.do === 'missed') { const r = e.missedCall(b.phone || '228-555-01' + String(10 + Math.floor(Math.random() * 90))); err = r.error; if (r.caseId) this.meta({ caseId: r.caseId }); }
      else if (b.do === 'misson') { err = e.apply('missed_text', { on: !!b.yes }).error; if (!err) e.log('setting', `Texting back missed calls: ${b.yes ? 'on' : 'off'}`, 'owner'); }
      else if (b.do === 'view') { if (e.case(b.id)) this.meta({ caseId: b.id }); else err = "I can't find that customer."; }
      else if (b.do === 'setdep') { const a = { amount: b.amount === '' ? NaN : Math.round(+b.amount * 100) / 100, ...(b.service ? { service: String(b.service) } : {}) }; err = e.apply('deposit', a).error; if (!err) e.log('setting', `Deposit to book: ${a.amount ? money(a.amount) + (a.service ? ' for ' + a.service : ' for every service') : 'none'}`, 'owner'); }
      else if (b.do === 'bill') err = !String(b.what || '').trim() ? 'Tell me what the payment is for.' : e.case(b.id)?.optOut ? 'This customer asked for no more messages.' : e.billing(b.id, Math.round(+b.amount * 100) / 100, b.what).error;
      else if (b.do === 'voidpay') err = e.cancelPay(b.id).error; else if (b.do === 'refunded') err = e.refunded(b.id).error;
      else if (b.do === 'report') e.sendReport(); else if (b.do === 'blank') this.start(b.pack, true);
      else if (b.do === 'pay') err = e.paid(id, b.id).error;
      else if (b.do === 'quoteyes' || b.do === 'quoteno') { const yes = b.do === 'quoteyes'; e.heard(id, yes ? "Yes, let's do it." : 'No thanks.'); const r = e.answerQuote(id, b.id, yes); e.say(id, r.error || (yes ? "Love it! Let's get you on the calendar. What day works best for you?" : "No problem at all. If anything changes, or there's something I can work out for you, I'm right here."), { kind: 'status' }); }
      else if (b.do === 'remindyes' || b.do === 'remindno') { const yes = b.do === 'remindyes'; e.heard(id, yes ? 'Yes, remind me.' : 'No thanks.'); const r = e.setReminder(id, yes); e.say(id, r.error || (yes ? "You got it. I'll send you one message when it's time." : 'No problem at all. Thanks again!'), { kind: 'status' }); }
      else if (b.do === 'openings') { const v = e.service(b.service), days = {}; if (!v) return { error: 'That service is no longer offered.' }; for (const t of e.openings(v, null, 200, 14)) { const s = e.slot(t), d = s.say.split(' at ')[0]; (days[d] ||= []).push({ start: s.start, at: s.say.split(' at ')[1] }); } return { days: Object.entries(days).slice(0, 6) }; }
      else if (b.do === 'book') { const v = e.service(b.service), t = e.parse(b.start); if (!v || !t) return { error: 'Pick a time first.' }; const d = {}; for (const k of e.s.need) d[k] = String(b[k] || '').trim(); const miss = Object.keys(d).filter(k => !d[k]); if (miss.length) return { error: `Please add your ${miss.join(', ')}.` }; if (e.case(id).ended) return { error: 'This chat has ended.' };
        e.heard(id, `I'd like ${v.name.toLowerCase()} ${e.when(t)}.`); const r = e.details(id, d); if (r.phone_problem) { e.say(id, "I think a digit might be missing from that phone number. Can you check it for me?"); } else { const h = e.hold(id, v.name, b.start); if (h.error) e.say(id, `${h.error}${h.other_openings?.length ? ` I do have ${h.other_openings.slice(0, 3).map(x => x.say).join(', ')}.` : ''} Want one of those instead?`); } }
      else if (b.do === 'submit') { e.heard(id, 'Yes, request this time.'); const r = e.submit(id, b.id); if (r.error) { const miss = e.missing(e.case(id)); e.say(id, miss.length ? `Almost there! I just need your ${miss.join(', ')} to finish up.` : r.error); } else if (r.hold_ends) e.say(id, `Perfect, I just sent this over to ${e.s.owner}. It isn't confirmed yet, but I'm holding your spot until ${r.hold_ends}, and I'll tell you right here as soon as I hear back.`, { kind: 'status' }); }
      else if (b.do === 'release') e.cancel(id, b.id);
      else if (b.do === 'yes') ownerYes(e); else if (b.do === 'no') ownerNo(e);
      else if (b.do === 'decide') err = e.decide(b.id, !!b.yes).error; else if (b.do === 'complete') err = e.complete(b.id).error; else if (b.do === 'cancel') err = e.cancel(null, b.id, 'owner').error;
      else if (b.do === 'accept') { const t = e.now() + Math.min(1440, Math.max(15, +b.minutes || 60)) * 60000, r = Math.ceil(t / 900000) * 900000; err = e.accept(b.id, e.slot(r).start).error; } else if (b.do === 'decline') err = e.decline(b.id).error;
      else if (b.do === 'call') err = e.promiseCall(b.id, +b.minutes).error; else if (b.do === 'called') err = e.callResult(b.id, !!b.yes).error;
      else if (b.do === 'talked') { err = e.talked(b.id).error; }
      else if (b.do === 'skip') { this.meta({ skip: this.meta({}).skip + Math.min(576000, Math.max(1, +b.minutes || 0)) * 60000 }); e.log('demo', `Test clock moved ahead ${+b.minutes} minutes`, 'app'); e.tick(); }
      else if (b.do === 'customer') this.meta({ caseId: e.newCase().id }); else if (b.do === 'reset') this.start(b.pack);
    } catch (x) { err = x.message; } finally { this.busy = false; }
    await this.wake(); return { error: err, state: this.state() };
  }
  async test(id, modelId) {
    const t = TESTS.find(x => x.id === id); if (!t) return { error: 'No such test.' }; const TZ = 'America/Chicago', model = MODELS[modelId] ? modelId : DEFAULT_MODEL, m = /^(.{10})T(\d\d):(\d\d)/.exec(t.at || '2027-01-12T10:00'), clockAt = { t: toMs(m[1], +m[2] * 60 + +m[3], TZ) }, u = { in: 0, out: 0, hit: 0, calls: 0 };
    this.db.clear(); const e = new Engine(this.db, () => clockAt.t); e.setup(t.pack || 'plumbing'); const call = claude(this.env, model, u);
    for (const [k, a] of t.change || []) e.apply(k, a);
    for (const x of t.book || []) { const c = e.newCase(); c.turn = 1; Object.assign(c, { name: x.name, phone: '228-555-0100', address: '9 Pine Rd' }); e.save(c); const h = e.hold(c.id, x.service, x.start); if (x.status !== 'held') { e.heard(c.id, 'yes'); e.submit(c.id, h.booking_id); if (e.db.get('booking', h.booking_id).status !== 'confirmed') e.decide(h.booking_id, true); } }
    let c = e.newCase();
    for (const s of t.steps) { clockAt.t += 20000; if (s.c) await customerTurn(e, c.id, s.c, call); else if (s.o) await ownerTurn(e, s.o, call); else if (s.tell) await ownerTurn(e, s.tell, call, { about: c.id }); else if (s.yes) ownerYes(e); else if (s.missed) c = e.case(e.missedCall(s.missed).caseId); else if (s.skip) { clockAt.t += s.skip * 60000; e.tick(); } else if (s.urgent) { const x = e.openEsc(c.id); if (x) s.urgent === 'accept' ? e.accept(x.id, s.time) : e.decline(x.id); } }
    const M = MODELS[model], out = { id, model, results: grade(e, c.id, t), chat: [...e.msgs(c.id), ...e.msgs(OWNER)].map(x => ({ who: x.who, text: x.text })), pending: (this.db.get('pending', 'now')?.list || []).map(x => x.d), tools: this.db.all('log').filter(x => x.type === 'tool').map(x => x.text), cost: (u.in * M.in + u.out * M.out + u.hit * M.hit) / 1e6 };
    out.pass = out.results.every(r => r.ok); await this.ctx.storage.deleteAlarm(); await this.ctx.storage.deleteAll(); return out;
  }
}
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (!url.pathname.startsWith('/api/')) return url.pathname === '/' ? new Response(PAGE, { headers: { 'content-type': 'text/html;charset=utf-8', 'x-robots-tag': 'noindex', 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; script-src 'unsafe-inline'; connect-src 'self'; img-src data:; base-uri 'none'; form-action 'none'" } }) : new Response('Not found', { status: 404 });
    const code = (req.headers.get('x-code') || '').trim(), codes = (env.INVITE_CODES || '').split(',').map(x => x.trim()).filter(x => x.length >= 8);
    if (!codes.length) return json({ error: 'The INVITE_CODES secret is missing in Cloudflare. Each code needs at least 8 characters.' }, 500); if (!codes.includes(code)) return json({ error: "That code wasn't recognized." }, 401);
    const mine = env.BUSINESS.get(env.BUSINESS.idFromName('biz:' + code));
    try {
      if (url.pathname === '/api/state') return json(await mine.state());
      if (url.pathname === '/api/photo') { const d = await mine.photo(url.searchParams.get('id') || ''); return json(d ? { data: d } : { error: 'Not found' }, d ? 200 : 404); }
      if (url.pathname === '/api/tests') return json({ models: Object.entries(MODELS).map(([id, m]) => ({ id, name: m.name })), tests: TESTS.map(t => ({ id: t.id, say: t.say, want: t.want, must: !!t.must, pack: t.pack || 'plumbing' })) });
      if (req.method !== 'POST') return json({ error: 'Not found' }, 404); const b = await req.json();
      if (url.pathname === '/api/act') return json(await mine.act(b));
      if (url.pathname === '/api/test') { if (!env.ANTHROPIC_API_KEY) return json({ error: 'The ANTHROPIC_API_KEY secret is missing in Cloudflare.' }, 500); if (!(await mine.spend())) return json({ error: "Today's message limit is used up. It resets tonight." }, 429); return json(await env.BUSINESS.get(env.BUSINESS.newUniqueId()).test(String(b.id), b.model)); }
      return json({ error: 'Not found' }, 404);
    } catch (x) { return json({ error: 'Something went wrong: ' + x.message }, 500); }
  }
};
