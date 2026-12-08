const regions = [
  { code: "AB", names: ["alberta", "calgary", "edmonton", "red deer", "lethbridge", "fort mcmurray", "medicine hat", "grande prairie"] },
  { code: "BC", names: ["british columbia", "vancouver", "burnaby", "kelowna", "surrey", "richmond bc", "victoria bc"] },
  { code: "MB", names: ["manitoba", "winnipeg", "brandon mb"] },
  { code: "NB", names: ["new brunswick", "fredericton", "moncton", "saint john"] },
  { code: "NL", names: ["newfoundland and labrador", "newfoundland", "st john s"] },
  { code: "NS", names: ["nova scotia", "halifax", "dartmouth ns"] },
  { code: "NT", names: ["northwest territories", "yellowknife"] },
  { code: "NU", names: ["nunavut", "iqaluit"] },
  { code: "ON", names: ["ontario", "toronto", "ottawa", "waterloo", "mississauga", "markham", "brampton", "oakville", "kitchener", "greater toronto area"] },
  { code: "PE", names: ["prince edward island", "charlottetown"] },
  { code: "QC", names: ["quebec", "montreal", "gatineau", "laval", "sherbrooke"] },
  { code: "SK", names: ["saskatchewan", "saskatoon", "regina"] },
  { code: "YT", names: ["yukon", "whitehorse"] },
];
const normalize = (text: string) => text.normalize("NFD").replace(/\p{Diacritic}/gu, "")
  .toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

const contains = (location: string, term: string) => Boolean(term && ` ${location} `.includes(` ${term} `));
const provinceCodes = (location: string) => new Set([
  ...(location.match(/\b[A-Z]{2}\b(?!-[A-Za-z])/g) ?? []),
  ...Array.from(location.matchAll(/,\s*([a-z]{2})(?=\s*(?:[,)]|$))/gi), match => match[1].toUpperCase()),
]);
const locationParts = (location: string) => location.split(/\s*[;|\n]+\s*/).map(part => {
  const normalized = normalize(part);
  const codes = provinceCodes(part);
  const canadianRegions = regions.filter(region => {
    if (region.code === "BC" && /^vancouver\s*(?:,|\()\s*(?:wa\b|washington\b)/i.test(part)) return false;
    if (region.code === "ON" && /^ontario\s*(?:,|\()\s*(?:ca\b|california\b)/i.test(part)) return false;
    return codes.has(region.code) || region.names.some(name => contains(normalized, name));
  });
  return { normalized, canadianRegions };
});

export function preferredLocationScore(location: string, arrangement: string, preferences: string[]) {
  if (!preferences.length) return 0;
  const preferred = preferences.map(normalize).filter(Boolean);
  const places = preferred.filter(place => place !== "remote");
  if (!places.length) return preferred.includes("remote") && arrangement === "remote" ? 1 : 0;
  const parts = locationParts(location);
  let score = 0;
  for (const place of places) {
    const province = regions.find(region => region.code.toLowerCase() === place || region.names[0] === place);
    const eligible = parts.some(part => {
      if (place === "canada") return contains(part.normalized, "canada") || part.canadianRegions.length > 0;
      if (province) return part.canadianRegions.includes(province);
      return contains(part.normalized, place);
    });
    if (eligible) score = Math.max(score, place === "canada" && places.length > 1 ? 0.75 : 1);
  }
  if (arrangement === "remote" && parts.some(part => /^(?:remote )?(?:work from )?(?:worldwide|globally|anywhere)(?: remote)?$/.test(part.normalized))) {
    score = Math.max(score, 0.75);
  }
  return score;
}

export function tailoringLocationPriority(location: string, arrangement: string, home: string, preferred: string[]) {
  const homeLocation = home.split(",")[0].trim();
  if (homeLocation && preferredLocationScore(location, arrangement, [homeLocation]) === 1) return 3;

  const homeRegions = locationParts(home).flatMap(part => part.canadianRegions.map(region => region.code));
  if (homeRegions.some(region => preferredLocationScore(location, arrangement, [region]) === 1)) return 2;

  // A remote label alone gives no evidence that the employer hires in the user's region.
  const namedPlaces = preferred.filter(place => normalize(place) !== "remote");
  return preferredLocationScore(location, arrangement, namedPlaces) > 0 ? 1 : 0;
}
