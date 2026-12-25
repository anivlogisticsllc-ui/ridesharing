const pacific = new Intl.DateTimeFormat("sv-SE", {
  timeZone:"America/Los_Angeles", year:"numeric", month:"2-digit", day:"2-digit"
});
export function reviewDay(value:string | Date) {
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? pacific.format(date) : "";
}

export function reviewWindow(range:string, start:string, end:string, now=new Date()) {
  const today=reviewDay(now);
  const days=Number(range);
  const from=range==="custom" ? start : range==="all" ? "" :
    new Date(Date.parse(today+"T00:00:00Z")-(days-1)*86400000).toISOString().slice(0,10);
  const to=range==="custom" ? end : range==="all" ? "" : today;
  const invalid=range==="custom" && (!from || !to || from>to);
  return {invalid,includes:(day:string)=>range==="all" ||
    (!invalid && !!day && day>=from && day<=to)};
}
