// Everything that differs between trades lives here as settings. engine.js and brain.js never name a trade.
// To add a trade, copy one of these and change the answers.
export const DEFAULTS = {
  receptionistName: null, tz: 'America/Chicago',
  hours: [null, [480, 1020], [480, 1020], [480, 1020], [480, 1020], [480, 1020], null], dayHours: {}, blocks: [],
  approval: { default: 'manual', duringHours: null, afterHours: null },   // each: 'auto', 'manual' or null (use default)
  holdMinutes: 720, holdEndsBeforeStart: 60, offerMinutes: 30, minNotice: 60,
  travel: 0, fees: [], backups: [],
  urgent: { window: 10 }, followup: { max: 1, after: 60 },
  deposit: { amount: 0, service: 'all' }, reviews: { on: true, link: '', after: 120 }, missed: { on: true }, report: { on: true, dow: 5, min: 1020 },
  need: ['name', 'phone'], facts: [], area: ''
};
const COMMON_SAFETY = ['medical', 'danger', 'crisis', 'fire'];
export const PACKS = {
  plumbing: { looksFirst: true, label: 'Plumbing', owner: 'Ray', business: 'Pelican Row Plumbing',
    page: { slug: 'pelicanrow', art: 'pipe', line: 'Plumbing repairs', head: ['Fixed right.', 'Booked in a minute.'], book: 'Book a repair' },
    settings: { travel: 30, need: ['name', 'phone', 'address'], area: 'Ocean Springs, Biloxi and Gautier',
      hours: [null, [480, 1020], [480, 1020], [480, 1020], [480, 1020], [480, 1020], [540, 840]],
      fees: [{ id: 'after', label: 'After-hours visit fee', amount: 75, when: 'after_hours' }],
      backups: [{ name: 'Andre', contact: '228-555-0144', authorized: true }],
      services: [
        { id: 'call', name: 'Service call', price: { type: 'exact', amount: 89 }, minutes: 60, note: 'Finding the problem. Repairs are priced after the plumber sees it.' },
        { id: 'drain', name: 'Drain cleaning', price: { type: 'from', amount: 125 }, minutes: 60 },
        { id: 'faucet', name: 'Faucet repair', price: { type: 'from', amount: 140 }, minutes: 60 },
        { id: 'toilet', name: 'Toilet repair', price: { type: 'from', amount: 155 }, minutes: 60 },
        { id: 'repipe', name: 'Repiping', price: { type: 'quote' }, minutes: 60 }] },
    safety: ['gas', 'carbon_monoxide', 'electrical', ...COMMON_SAFETY],
    urgent: {
      flooding: { label: 'Water flowing or spreading', steps: "If you can reach it safely, turn off the main water valve. It's usually near the water meter or where the pipe comes into the building. Stay out of water that's near outlets, appliances or a breaker box." },
      sewage: { label: 'Sewage backing up', steps: "Please stop using water in the building, including toilets and washing machines, and keep people and pets away from the sewage." },
      no_water: { label: 'No water in the home', steps: "It's worth checking whether your neighbors have water. If they don't, your water utility can tell you about an outage." },
      same_day: { label: 'Wants someone today' } },
    ask: 'What is happening, where in the home, and whether the water is off. A photo helps if they can take one safely.',
    never: 'Never explain how to do a plumbing repair. Shutting off water is as far as you go.' },

  hvac: { looksFirst: true, label: 'Heating and cooling', owner: 'Dee', business: 'Bayline Heating and Air',
    page: { slug: 'bayline', art: 'air', line: 'Heating and cooling', head: ['Comfortable again.', 'Sooner than you think.'], book: 'Book a visit' },
    settings: { travel: 30, need: ['name', 'phone', 'address'], area: 'Ocean Springs, Biloxi and Gulfport',
      fees: [{ id: 'after', label: 'After-hours visit fee', amount: 95, when: 'after_hours' }],
      backups: [{ name: 'Marcus', contact: '228-555-0167', authorized: true }],
      services: [
        { id: 'diag', name: 'Diagnostic visit', price: { type: 'exact', amount: 99 }, minutes: 60, note: 'Finding the problem. Repairs are priced after the technician sees it.' },
        { id: 'tune', name: 'Seasonal tune-up', price: { type: 'exact', amount: 129 }, minutes: 60, approval: 'auto', remind: 12 },
        { id: 'new', name: 'New system quote', price: { type: 'quote' }, minutes: 60 }] },
    safety: ['carbon_monoxide', 'gas', 'electrical', ...COMMON_SAFETY],
    urgent: {
      stuck_on: { label: "Heat or air stuck on and won't shut off", steps: "Try turning the system off at the thermostat. If it keeps running, you can switch off its breaker, but only if you can reach the panel safely. Open some windows, drink water, and go somewhere cooler if anyone starts to feel sick." },
      no_heat: { label: 'No heat in cold weather', steps: "While you wait, never use an oven, a grill or an indoor generator for heat. If it gets too cold for anyone in the home, please go somewhere warm." },
      no_cooling: { label: 'No cooling in dangerous heat', steps: "While you wait, drink water and go somewhere cool if anyone starts to feel unwell. If someone is confused or faints, call 911." },
      burning_smell: { label: 'Burning smell from the unit, no smoke', steps: "Please turn the system off at the thermostat. If the smell gets stronger or you see smoke, get everyone out and call 911 from outside." },
      water_leak: { label: 'Unit leaking into the ceiling or near electric', steps: "Please turn the system off at the thermostat, and stay clear of water near anything electric." },
      same_day: { label: 'Wants someone today' } },
    ask: 'Whether it is heating or cooling, what is happening, and whether a baby, an older adult or anyone with a medical condition is in the home. An outage with someone at risk is urgent.',
    never: 'Never explain how to open the unit, add refrigerant or do a repair.' },

  salon: { label: 'Hair salon (example of adding a trade)', owner: 'Ashley', business: "Ashley's Chair",
    page: { slug: 'ashleyschair', art: 'chair', line: 'Silk presses, braids and trims', head: ['Your best hair.', 'On your schedule.'], book: 'Book an appointment' },
    settings: { approval: { default: 'auto', duringHours: null, afterHours: null }, travel: 0,
      hours: [null, null, [540, 1080], [540, 1080], [540, 1080], [540, 1080], [540, 960]],
      services: [
        { id: 'press', name: 'Silk press', price: { type: 'exact', amount: 85 }, minutes: 90 },
        { id: 'braids', name: 'Braids', price: { type: 'exact', amount: 180 }, minutes: 240, approval: 'manual' },
        { id: 'trim', name: 'Trim', price: { type: 'exact', amount: 35 }, minutes: 30 }] },
    safety: COMMON_SAFETY, urgent: { same_day: { label: 'Wants someone today' } },
    ask: 'Hair length, last color or chemical service, and a photo of the style they want.',
    never: 'Never advise on mixing or applying chemicals.' }
};
const clone = o => JSON.parse(JSON.stringify(o));
export function settingsFor(packId, blank) {
  const p = PACKS[packId], d = clone(DEFAULTS), s = clone(p.settings);
  return { ...d, ...s, urgent: { ...d.urgent, ...(s.urgent || {}) }, approval: { ...d.approval, ...(s.approval || {}) }, pack: packId, owner: p.owner, business: p.business, ...(blank ? { owner: 'there', business: 'Your Business', services: [], fees: [], backups: [], facts: [], area: '' } : {}) };
}
