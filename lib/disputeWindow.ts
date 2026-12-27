export const filingWindow = 72 * 60 * 60 * 1000;

export function canFile(chargedAt:Date|string|null, now=Date.now()){
  if(!chargedAt)return false;
  const time=typeof chargedAt==="string"?Date.parse(chargedAt):chargedAt.getTime();
  return time<=now && now<time+filingWindow;
}
