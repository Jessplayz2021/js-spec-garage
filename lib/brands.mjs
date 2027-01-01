// Which maker built a car, from the name on your board or the FH6 list. Pure, no I/O, shared with
// the browser.
//
// Board names are typed by hand, so they don't always say ("2019 488 Pista"). The maker's own name
// is looked for first; the earliest one in the name wins. Then the short list of models below.
// Everything matches whole words only, and a name that fits nothing gets null, never a guess.

// [id, name on the stand, the ways it's written]. The id is also the badge's file name.
const MAKER_ROWS = [
  ['abarth', 'Abarth'], ['acura', 'Acura'], ['alfa-romeo', 'Alfa Romeo', 'alfa(?: romeo)?'], ['alpine', 'Alpine'], ['ariel', 'Ariel'],
  ['aston-martin', 'Aston Martin', 'aston(?: martin)?'], ['audi', 'Audi'], ['bac', 'BAC'], ['bentley', 'Bentley'], ['bmc', 'BMC'], ['bmw', 'BMW'],
  ['bugatti', 'Bugatti'], ['buick', 'Buick'], ['cadillac', 'Cadillac'], ['caterham', 'Caterham'], ['chevrolet', 'Chevrolet', 'chevrolet|chevy'],
  ['chrysler', 'Chrysler'], ['citroen', 'Citroën', 'citro[eë]n'], ['cupra', 'Cupra'], ['datsun', 'Datsun'], ['dodge', 'Dodge'], ['ferrari', 'Ferrari'],
  ['fiat', 'Fiat'], ['ford', 'Ford'], ['gmc', 'GMC'], ['hennessey', 'Hennessey', 'henness?[ey]y'], ['holden', 'Holden'], ['honda', 'Honda'], ['hsv', 'HSV'],
  ['hyundai', 'Hyundai'], ['infiniti', 'Infiniti'], ['jaguar', 'Jaguar', 'jaguar|jag'], ['jeep', 'Jeep'], ['kia', 'Kia'], ['koenigsegg', 'Koenigsegg', 'koenigsegg|koenigseg'],
  ['ktm', 'KTM'], ['lamborghini', 'Lamborghini', 'lamborghini|lambo'], ['lancia', 'Lancia'], ['land-rover', 'Land Rover', 'land rover|range rover'],
  ['lexus', 'Lexus'], ['lincoln', 'Lincoln'], ['lotus', 'Lotus'], ['lucid', 'Lucid'], ['maserati', 'Maserati'], ['mazda', 'Mazda'], ['mclaren', 'McLaren'],
  ['mercedes-benz', 'Mercedes', 'mercedes(?:[- ](?:benz|amg))?|merc|amg'], ['mg', 'MG'], ['mini', 'Mini'], ['mitsubishi', 'Mitsubishi', 'mitsubishi|mitsi'],
  ['nio', 'NIO'], ['nissan', 'Nissan'], ['noble', 'Noble'], ['opel', 'Opel'], ['pagani', 'Pagani'], ['peugeot', 'Peugeot'], ['plymouth', 'Plymouth'],
  ['polestar', 'Polestar'], ['pontiac', 'Pontiac'], ['porsche', 'Porsche'], ['ram', 'Ram'], ['renault', 'Renault'], ['rimac', 'Rimac'],
  ['rivian', 'Rivian'], ['rolls-royce', 'Rolls-Royce', 'rolls[- ]royce'], ['saleen', 'Saleen'], ['seat', 'Seat'], ['srt', 'SRT'], ['subaru', 'Subaru'], ['suzuki', 'Suzuki'],
  ['tesla', 'Tesla'], ['toyota', 'Toyota'], ['tvr', 'TVR'], ['ultima', 'Ultima'], ['vauxhall', 'Vauxhall'], ['volkswagen', 'Volkswagen', 'volkswagen|vw'],
  ['volvo', 'Volvo'], ['zenvo', 'Zenvo'],
];

const words = (source) => new RegExp(`(?<![a-z0-9])(?:${source})(?![a-z0-9])`);

const MAKERS = MAKER_ROWS.map(([id, name, source]) => ({ id, name, re: words(source ?? id.replace(/-/g, '[- ]')) }));

// Models that don't need their maker's name to be certain. Anything two makers have used
// (GTO, Turbo on its own, GT) stays off this list.
const MODELS = [
  ['488|458|f40|f50|f430|812|laferrari|testarossa', 'ferrari'],
  ['911|918|944|959|cayman|boxster|carrera gt|turbo s|gt3 ?rs|gt2 ?rs', 'porsche'],
  ['lp\\d{3}(?:-4)?|countach|murci(?:[eé]lago)?|aventador|hurac[aá]n|gallardo|diablo|miura', 'lamborghini'],
  ['765lt|720s|675lt|600lt', 'mclaren'],
  ['mustang|shelby|gt[35]50r?|gt500|raptor|f-?[12]50', 'ford'],
  ['corvette|camaro', 'chevrolet'],
  ['viper|charger|chall[ea]nger', 'dodge'],
  ['skyline|r3[2345]|gt-r|silvia|stagea|pulsar|370z|350z', 'nissan'],
  ['supra|ae86|trueno|celica|mr2|gr (?:corolla|yaris|86)', 'toyota'],
  ['rx-?[78]|787b|mx-?5|miata', 'mazda'],
  ['civic|s2000|nsx(?:-r)?|integra', 'honda'],
  ['lancer|evo(?:lution)?', 'mitsubishi'],
  ['wrx|impreza|sti', 'subaru'],
  ['golf|scirocco', 'volkswagen'],
  ['rs ?[34567](?:-r)?|r8|quattro', 'audi'],
  ['m[2345] (?:cs|csl|gts|e\\d{2})|x[56] ?m', 'bmw'],
  ['agera|jesko|regera|ccgt', 'koenigsegg'],
].map(([source, id]) => ({ id, re: words(source) }));

const byId = new Map(MAKERS.map((m) => [m.id, Object.freeze({ id: m.id, name: m.name })]));

/** Every maker's id: the only names a badge can have. */
export const MAKER_IDS = Object.freeze([...byId.keys()]);

/** { id, name } of the car's maker, or null when the name doesn't say. */
export function makerOf(carName) {
  const text = String(carName ?? '').toLowerCase();
  let found = null;
  for (const m of MAKERS) {
    const at = text.search(m.re);
    if (at >= 0 && (!found || at < found.at)) found = { at, id: m.id };
  }
  const id = found?.id ?? MODELS.find((m) => m.re.test(text))?.id;
  return id ? byId.get(id) : null;
}

/** The text for the stand: one line, or two when it's long enough to need it. */
export function standLines(text, max = 12) {
  const t = String(text ?? '').trim().replace(/\s+/g, ' ');
  if (t.length <= max || !t.includes(' ')) return [t];
  const gaps = [...t.matchAll(/ /g)].map((m) => m.index);
  const cut = gaps.reduce((a, b) => (Math.abs(b - t.length / 2) < Math.abs(a - t.length / 2) ? b : a));
  return [t.slice(0, cut), t.slice(cut + 1)];
}
