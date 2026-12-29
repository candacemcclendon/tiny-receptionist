import { DurableObject } from 'cloudflare:workers';
import { Engine, LABEL, toMs, clock, local } from './engine.js';
import { PACKS } from './packs.js';
import { SAFETY } from './safety.js';
import { customerTurn, ownerTurn, ownerYes, ownerNo, claude, MODELS, OWNER } from './brain.js';
import { TESTS, grade } from './conversations.js';
import PAGE from './page.html';

class SqlStore { // one private database per business, so nothing can leak between them
  constructor(sql) { this.sql = sql; this.m = new Map(); sql.exec('CREATE TABLE IF NOT EXISTS rec (k TEXT, id TEXT, j TEXT, PRIMARY KEY (k, id))'); for (const r of sql.exec('SELECT k, id, j FROM rec ORDER BY rowid')) this.m.set(r.k + ':' + r.id, JSON.parse(r.j)); }
  get(k, id) { return this.m.get(k + ':' + id); }
  all(k) { return [...this.m].filter(([x]) => x.startsWith(k + ':')).map(([, v]) => v); }
  put(k, o) { if (k === 'log' && this.m.has('log:' + o.id)) throw new Error('The activity log cannot be changed.'); this.m.set(k + ':' + o.id, o); this.sql.exec('INSERT INTO rec (k, id, j) VALUES (?, ?, ?) ON CONFLICT (k, id) DO UPDATE SET j = excluded.j', k, o.id, JSON.stringify(o)); return o; }
  clear() { const keep = this.m.get('meta:main'); this.m.clear(); this.sql.exec("DELETE FROM rec WHERE k != 'meta'"); if (keep) this.m.set('meta:main', keep); }
}
const DAY = () => new Date().toISOString().slice(0, 10);

export class Business extends DurableObject {
  constructor(ctx, env) { super(ctx, env); this.db = new SqlStore(ctx.storage.sql); this.e = new Engine(this.db, () => Date.now() + (this.db.get('meta', 'main')?.skip || 0)); this.busy = false; if (!this.db.get('settings', 'main')) this.start('plumbing'); }
  meta(x) { const m = { id: 'main', skip: 0, day: DAY(), n: 0, ...this.db.get('meta', 'main'), ...x }; return this.db.put('meta', m); }
  start(pack) { this.meta({ skip: 0 }); this.e.setup(PACKS[pack] ? pack : 'plumbing'); this.meta({ caseId: this.e.newCase().id }); this.e.msg(OWNER, 'ai', `Hi ${this.e.s.owner}. Tell me what changed, or ask me anything about your day.`); }
  spend() { const m = this.meta({}); const n = m.day === DAY() ? m.n : 0; if (n >= +(this.env.DAILY_LIMIT || 400)) return false; this.meta({ day: DAY(), n: n + 1 }); return true; }
  async wake() { const d = this.e.nextDue(); if (d === null) return this.ctx.storage.deleteAlarm(); await this.ctx.storage.setAlarm(Math.max(Date.now() + 500, d - this.meta({}).skip)); }
  async alarm() { this.e.tick(); await this.wake(); }
  state() {
    const e = this.e, m = this.meta({}), s = e.s, l = local(e.now(), s.tz); e.tick();
    return { pack: s.pack, packs: Object.entries(PACKS).map(([id, p]) => ({ id, label: p.label })), business: s.business, owner: s.owner, now: `${e.when(e.now())}`, skipped: m.skip, ended: e.case(m.caseId).ended,
      customer: e.msgs(m.caseId).map(x => ({ who: x.who, text: x.text, kind: x.kind, bookingId: x.bookingId })), held: e.bookings(b => b.caseId === m.caseId && b.status === 'held').map(b => b.id),
      ownerChat: e.msgs(OWNER).map(x => ({ who: x.who, text: x.text })), pending: (this.db.get('pending', 'now')?.list || []).map(x => x.d),
      approvals: e.bookings(b => b.status === 'awaiting_approval').map(b => ({ id: b.id, title: `${e.case(b.caseId).name}: ${b.serviceName}`, when: e.when(b.start), who: e.who(e.case(b.caseId)), until: e.when(b.holdUntil) })),
      urgent: this.db.all('esc').filter(x => ['open', 'unfilled'].includes(x.status)).map(x => ({ id: x.id, status: x.status, step: x.step, on: x.step === 'owner' ? s.owner : s.backups[x.i].name, summary: x.summary, label: e.pack.urgent[x.type].label, who: e.who(e.case(x.caseId)), until: x.status === 'open' ? clock(local(x.deadline, s.tz).min) : '' })),
      questions: this.db.all('question').filter(q => q.open).map(q => ({ id: q.id, q: q.q, who: e.who(e.case(q.caseId)) })),
      bookings: e.bookings().map(b => ({ id: b.id, title: b.serviceName, name: e.case(b.caseId)?.name || 'No name yet', when: b.start ? e.when(b.start) : 'No time set', status: LABEL[b.status], raw: b.status })),
      log: this.db.all('log').filter(x => x.type !== 'tool').slice(-150).reverse().map(x => ({ at: e.when(x.at), who: x.who, type: x.type, text: x.text })),
      safety: e.pack.safety.map(k => ({ label: SAFETY[k].label, text: SAFETY[k].text, reviewed: SAFETY[k].reviewed })), left: Math.max(0, +(this.env.DAILY_LIMIT || 400) - (m.day === DAY() ? m.n : 0)) };
  }
  async act(b) {
    const e = this.e, id = this.meta({}).caseId, text = String(b.text || '').trim().slice(0, 1500), needsAI = b.do === 'chat' || b.do === 'owner';
    if (needsAI) { if (!text) return { error: 'Type a message first.' }; if (this.busy) return { error: 'Still answering the last message.' }; if (!this.env.ANTHROPIC_API_KEY) return { error: 'The ANTHROPIC_API_KEY secret is missing in Cloudflare.' }; if (!this.spend()) return { error: "Today's message limit is used up. It resets tonight." }; }
    let err; const u = { in: 0, out: 0, hit: 0, calls: 0 }, model = MODELS[b.model] ? b.model : 'claude-haiku-5-5';
    try {
      if (needsAI) { this.busy = true; await (b.do === 'chat' ? customerTurn(e, id, text, claude(this.env, model, u)) : ownerTurn(e, text, claude(this.env, model, u))); }
      else if (b.do === 'submit') { e.heard(id, 'Yes, request this time.'); const r = e.submit(id, b.id); if (r.error) { const miss = e.missing(e.case(id)); e.say(id, miss.length ? `Almost there. I still need your ${miss.join(', ')}.` : r.error); } else if (r.hold_ends) e.say(id, `Thanks. I sent this to ${e.s.owner} for approval. It isn't confirmed yet. I'm holding the time until ${r.hold_ends}.`, { kind: 'status' }); }
      else if (b.do === 'release') e.cancel(id, b.id);
      else if (b.do === 'yes') ownerYes(e); else if (b.do === 'no') ownerNo(e);
      else if (b.do === 'decide') err = e.decide(b.id, !!b.yes).error; else if (b.do === 'complete') err = e.complete(b.id).error; else if (b.do === 'cancel') err = e.cancel(null, b.id, 'owner').error;
      else if (b.do === 'accept') { const t = e.now() + 3600000, r = Math.ceil(t / 900000) * 900000; err = e.accept(b.id, e.slot(r).start).error; } else if (b.do === 'decline') err = e.decline(b.id).error;
      else if (b.do === 'answered') { const q = this.db.get('question', b.id); if (q) { q.open = false; this.db.put('question', q); e.log('question_closed', 'Owner handled a customer question', 'owner'); } }
      else if (b.do === 'skip') { this.meta({ skip: this.meta({}).skip + Math.min(1440, Math.max(1, +b.minutes || 0)) * 60000 }); e.log('demo', `Test clock moved ahead ${+b.minutes} minutes`, 'app'); e.tick(); }
      else if (b.do === 'customer') this.meta({ caseId: e.newCase().id }); else if (b.do === 'reset') this.start(b.pack);
    } catch (x) { err = x.message; } finally { this.busy = false; }
    await this.wake(); return { error: err, state: this.state() };
  }
  async test(id, modelId) {
    const t = TESTS.find(x => x.id === id); if (!t) return { error: 'No such test.' }; const TZ = 'America/Chicago', model = MODELS[modelId] ? modelId : 'claude-haiku-5-5', m = /^(.{10})T(\d\d):(\d\d)/.exec(t.at || '2027-01-12T10:00'), clockAt = { t: toMs(m[1], +m[2] * 60 + +m[3], TZ) }, u = { in: 0, out: 0, hit: 0, calls: 0 };
    this.db.clear(); const e = new Engine(this.db, () => clockAt.t); e.setup(t.pack || 'plumbing'); const call = claude(this.env, model, u);
    for (const [k, a] of t.change || []) e.apply(k, a);
    for (const x of t.book || []) { const c = e.newCase(); c.turn = 1; Object.assign(c, { name: x.name, phone: '228-555-0100', address: '9 Pine Rd' }); e.save(c); const h = e.hold(c.id, x.service, x.start); if (x.status !== 'held') { e.heard(c.id, 'yes'); e.submit(c.id, h.booking_id); if (e.db.get('booking', h.booking_id).status !== 'confirmed') e.decide(h.booking_id, true); } }
    const c = e.newCase();
    for (const s of t.steps) { clockAt.t += 20000; if (s.c) await customerTurn(e, c.id, s.c, call); else if (s.o) await ownerTurn(e, s.o, call); else if (s.skip) { clockAt.t += s.skip * 60000; e.tick(); } else if (s.urgent) { const x = e.openEsc(c.id); if (x) s.urgent === 'accept' ? e.accept(x.id, s.time) : e.decline(x.id); } }
    const M = MODELS[model], out = { id, model, results: grade(e, c.id, t), chat: [...e.msgs(c.id), ...e.msgs(OWNER)].map(x => ({ who: x.who, text: x.text })), pending: (this.db.get('pending', 'now')?.list || []).map(x => x.d), tools: this.db.all('log').filter(x => x.type === 'tool').map(x => x.text), cost: (u.in * M.in + u.out * M.out + u.hit * M.hit) / 1e6 };
    out.pass = out.results.every(r => r.ok); await this.ctx.storage.deleteAlarm(); await this.ctx.storage.deleteAll(); return out;
  }
}
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (!url.pathname.startsWith('/api/')) return url.pathname === '/' ? new Response(PAGE, { headers: { 'content-type': 'text/html;charset=utf-8', 'x-robots-tag': 'noindex', 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; script-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'" } }) : new Response('Not found', { status: 404 });
    const code = (req.headers.get('x-code') || '').trim(), codes = (env.INVITE_CODES || '').split(',').map(x => x.trim()).filter(x => x.length >= 8);
    if (!codes.length) return json({ error: 'The INVITE_CODES secret is missing in Cloudflare. Each code needs at least 8 characters.' }, 500); if (!codes.includes(code)) return json({ error: "That code wasn't recognized." }, 401);
    const mine = env.BUSINESS.get(env.BUSINESS.idFromName('biz:' + code));
    try {
      if (url.pathname === '/api/state') return json(await mine.state());
      if (url.pathname === '/api/tests') return json({ models: Object.entries(MODELS).map(([id, m]) => ({ id, name: m.name })), tests: TESTS.map(t => ({ id: t.id, say: t.say, want: t.want, must: !!t.must, pack: t.pack || 'plumbing' })) });
      if (req.method !== 'POST') return json({ error: 'Not found' }, 404); const b = await req.json();
      if (url.pathname === '/api/act') return json(await mine.act(b));
      if (url.pathname === '/api/test') { if (!env.ANTHROPIC_API_KEY) return json({ error: 'The ANTHROPIC_API_KEY secret is missing in Cloudflare.' }, 500); if (!(await mine.spend())) return json({ error: "Today's message limit is used up. It resets tonight." }, 429); return json(await env.BUSINESS.get(env.BUSINESS.newUniqueId()).test(String(b.id), b.model)); }
      return json({ error: 'Not found' }, 404);
    } catch (x) { return json({ error: 'Something went wrong: ' + x.message }, 500); }
  }
};
