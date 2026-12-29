// Fixed safety messages. The AI can choose which one applies, but it never writes or changes the words.
// reviewed: change to true only after a qualified person has approved the wording. No real customers until then.
export const SAFETY = {
  gas: { label: 'Gas smell or leak', reviewed: false,
    detect: /\bsmell\w*\b.{0,20}\bgas\b|\bgas\b.{0,12}\b(leak\w*|smell\w*|odor)\b|\brotten eggs?\b/i,
    text: "Please leave the building now and take everyone with you. Don't touch light switches, phones or anything electric until you're outside. Once you're safely away, call 911 and then your gas company. Don't go back in until they say it's safe." },
  carbon_monoxide: { label: 'Carbon monoxide', reviewed: false,
    detect: /carbon monoxide|\bco2? (alarm|detector)\b/i,
    text: "Please get everyone outside into fresh air now, then call 911 from outside. If anyone feels sick, dizzy or has a headache, tell 911 that too. Don't go back in until responders say it's safe." },
  fire: { label: 'Fire or smoke', reviewed: false,
    detect: /\b(on fire|house fire|flames?|smoke is|smoke coming|full of smoke|see smoke|sparks? (are|is|flying|coming))\b/i,
    text: "Please get everyone out now and call 911 from outside. Don't go back in for anything." },
  electrical: { label: 'Electric shock risk', reviewed: false,
    detect: /\b(got|been|getting) (shocked|electrocuted)\b|\bwater\b.{0,40}\b(breaker box|electrical panel|fuse box)\b/i,
    text: "Please stay away from the water and anything electric, and keep everyone else away too. If anyone has been shocked, or you can't stay clear of it safely, call 911 now." },
  medical: { label: 'Medical emergency', reviewed: false,
    detect: /\b(unconscious|not breathing|can'?t breathe|passed out|fainted|chest pain|heart attack|having a stroke|seizure|bleeding badly|anaphyla\w*|throat is (closing|swelling))\b/i,
    text: "Please call 911 now. They can tell you what to do until help arrives." },
  danger: { label: 'Someone in danger', reviewed: false,
    detect: /\b(someone is breaking in|has a gun|being attacked|going to hurt me)\b/i,
    text: "If you're in danger, please call 911 now, and get somewhere safe if you can." },
  crisis: { label: 'Someone may hurt themselves', reviewed: false,
    detect: /\b(kill myself|end my life|want to die|suicid\w*|hurt myself)\b/i,
    text: "I'm really glad you told me. Please call or text 988 now to reach the Suicide and Crisis Lifeline, any time of day. If you're in immediate danger, call 911. You deserve to talk with a person who can help right now." }
};
const DENIED = /\b(don'?t|do not|doesn'?t|no|not|never|isn'?t|without)\b.{0,14}\b(smell\w*|gas|smoke|fire|flames?|carbon)\b/i;
export function detectSafety(text, allowed) {
  for (const id of allowed) {
    const s = SAFETY[id];
    if (s && s.detect.test(text) && !(['gas', 'fire', 'carbon_monoxide'].includes(id) && DENIED.test(text))) return id;
  }
  return null;
}
export const NOT_DISPATCH = " I'm a digital receptionist, not an emergency service, so please don't wait on a reply here.";
