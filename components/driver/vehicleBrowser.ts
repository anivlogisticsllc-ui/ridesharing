const claims = new Map<string, number>();
let id = "";
export function browserPublisher() {
  if (id) return id;
  id = crypto.randomUUID();
  try {
    id = sessionStorage.getItem("hdriven.gps.tab") || id;
    sessionStorage.setItem("hdriven.gps.tab",id);
  } catch { /* Keep the ID in memory when storage is unavailable. */ }
  return id;
}
export function selectBrowser(ride: string) { claims.set(ride,Date.now()+60000); }
export function pendingSelection(ride: string) {
  const until = claims.get(ride) ?? 0;
  return until > Date.now() ? until : 0;
}
export function selected(ride: string, until: number) {
  if (claims.get(ride) === until) claims.delete(ride);
}
export function pinElement(person: boolean) {
  const node = document.createElement("div");
  node.title = person ? "Rider GPS" : "Vehicle";
  node.setAttribute("role","img");
  node.setAttribute("aria-label",node.title);
  node.textContent = person ? "🚶" : "🚙";
  node.style.cssText = "background:white;border:3px solid "+(person?"#d97706":"#2563eb")+
    ";border-radius:50%;font-size:23px;line-height:34px;text-align:center;width:40px;height:40px;box-shadow:0 2px 6px #0004;z-index:1";
  return node;
}
export function speakDirections(text: string, failed?: () => void) {
  if (!window.speechSynthesis || !window.SpeechSynthesisUtterance) { failed?.(); return; }
  const engine = window.speechSynthesis;
  const msg = new SpeechSynthesisUtterance(text);
  const voices = engine.getVoices().filter(v=>/^en[-_]US/i.test(v.lang));
  const voice = voices.find(v=>/natural|premium|enhanced/i.test(v.name)) ??
    voices.find(v=>/samantha|ava|google us english/i.test(v.name)) ?? voices.find(v=>v.default);
  msg.lang = "en-US";
  if (voice) msg.voice = voice;
  msg.rate = 0.96;
  msg.onerror = e => { if (!["interrupted","canceled"].includes(e.error)) failed?.(); };
  engine.cancel();
  engine.speak(msg);
}
