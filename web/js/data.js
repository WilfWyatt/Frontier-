// Static authoring data. Everything here is hand-written; everything else is generated.

// `base` is the price at reference supply. `typical` is what a normal galactic
// stock level looks like for that good, which is what makes scarcity mean
// something different for Water than it does for Relics.
export const GOODS = [
  { id: 'water', name: 'Water', base: 12, typical: 70, note: 'Bulk life support. Heavy, cheap, always wanted somewhere dry.' },
  { id: 'provisions', name: 'Provisions', base: 20, typical: 44, note: 'Grown, not manufactured. Whoever loses a harvest buys at any price.' },
  { id: 'ore', name: 'Ore', base: 30, typical: 40, note: 'Unrefined rock. Worthless where it is dug, valuable where it is not.' },
  { id: 'components', name: 'Components', base: 58, typical: 22, note: 'Machined parts. Only a forge world makes them, so only a forge world is cheap.' },
  { id: 'medicine', name: 'Medicine', base: 74, typical: 14, note: 'Hard to make, impossible to do without. The scarcest honest cargo.' },
  { id: 'relics', name: 'Relics', base: 140, typical: 6, note: 'Recovered from dead worlds. Nobody agrees what they are. Somebody always pays.' },
];

export const GOOD_BY_ID = Object.fromEntries(GOODS.map((g) => [g.id, g]));

export const ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI'];

export const PLANET_TYPES = [
  { id: 'ocean', label: 'Ocean', atmo: ['Breathable', 'Thin'], yield: { water: 3, provisions: 1 } },
  { id: 'garden', label: 'Garden', atmo: ['Breathable'], yield: { provisions: 3, medicine: 1, water: 1 } },
  { id: 'tundra', label: 'Tundra', atmo: ['Thin', 'Breathable'], yield: { water: 2, ore: 1 } },
  { id: 'ice', label: 'Ice', atmo: ['None', 'Thin'], yield: { water: 2, ore: 1 } },
  { id: 'rock', label: 'Rock', atmo: ['None', 'Thin'], yield: { ore: 3 } },
  { id: 'volcanic', label: 'Volcanic', atmo: ['Toxic', 'Corrosive'], yield: { ore: 2, components: 1 } },
  { id: 'forge', label: 'Forge', atmo: ['Toxic', 'Corrosive'], yield: { components: 2, ore: 1 } },
  { id: 'gas', label: 'Gas Giant', atmo: ['Crushing'], yield: {} },
  { id: 'dead', label: 'Dead', atmo: ['None', 'Thin'], yield: { relics: 2, ore: 1 } },
];

export const PLANET_TYPE_BY_ID = Object.fromEntries(PLANET_TYPES.map((t) => [t.id, t]));

// Surface prose, assembled per planet. Cheap, but it is the difference between
// a planet record and a row of numbers.
export const SURFACE_PHRASES = {
  ocean: [
    'a global sea broken by black archipelagos',
    'shallow reef shelves under permanent overcast',
    'one slow ocean with no visible shoreline',
  ],
  garden: [
    'temperate grassland cut by broad rivers',
    'dense forest broken by shallow inland seas',
    'open savannah under a pale, high sun',
  ],
  tundra: [
    'frozen plain under a hard, low light',
    'broken permafrost and standing meltwater',
    'wind-scoured ice over buried stone',
  ],
  ice: [
    'a crust of fractured ice over dark water',
    'blue glacier walls and no horizon',
    'packed snow with the rock showing through',
  ],
  rock: [
    'bare rock and long shadows',
    'a cratered plain with no weather',
    'dust, scree and a hard vacuum sky',
  ],
  volcanic: [
    'basalt flows still cooling underfoot',
    'a chain of active vents across a black plain',
    'ash fields and slow-moving lava',
  ],
  forge: [
    'a surface rebuilt into foundries and heat sinks',
    'kilometre-wide smelters venting into the sky',
    'an industrial crust, lit from below',
  ],
  gas: [
    'no surface, only depth',
    'banded cloud with no bottom',
    'a storm system larger than the planet should allow',
  ],
  dead: [
    'the foundations of something that used to be a city',
    'a dry seabed and the stumps of structures',
    'a plain of fused glass and standing stones',
  ],
};

export const WEATHER_PHRASES = [
  'the air is still',
  'a steady chemical rain is falling',
  'high winds carry grit across the instruments',
  'electrical storms walk the horizon',
  'a low fog sits on everything',
  'the sky is clear and the silence is total',
  'dust devils cross the landing zone',
  'the light comes through in long, slow bands',
];

// Six races. Each one has exactly one mechanical identity, expressed as a
// surplus (cheap here) and a deficit (dear here). That is the whole politics
// layer in this slice: a closed web of who makes what and who is short.
export const RACES = [
  {
    id: 'commonwealth',
    name: 'Commonwealth',
    short: 'Commonwealth',
    colour: '#4ed9e6',
    surplus: 'provisions',
    needs: 'components',
    premium: null,
    offLimits: 'Planetary Entry Act. No unsponsored landfall.',
    doctrine: 'Public demand boards, private shipyards. They will trade with you all day and never invite you down.',
    homeBias: ['garden', 'ocean'],
    syllables: ['har', 'vel', 'cor', 'mer', 'tal', 'dian', 'ost', 'en', 'mar', 'ris', 'cal', 'don'],
  },
  {
    id: 'helix',
    name: 'Helix Combine',
    short: 'Helix',
    colour: '#e9b85c',
    surplus: 'components',
    needs: 'provisions',
    premium: null,
    offLimits: 'Closed corporate demesne. Charter holders only.',
    doctrine: 'They will sell you their entire output and quietly starve the crews who make it.',
    homeBias: ['forge', 'volcanic'],
    syllables: ['hel', 'ix', 'vor', 'nex', 'tan', 'al', 'sor', 'bren', 'dor', 'kal', 'is', 'um'],
  },
  {
    id: 'veyran',
    name: 'Veyran',
    short: 'Veyran',
    colour: '#a98cf0',
    surplus: 'medicine',
    needs: 'ore',
    premium: 'relics',
    offLimits: 'Approach to the homeworld is read as a declaration of intent.',
    doctrine: 'Patient, precise, permanently unimpressed. They buy old things and pay for things worth knowing.',
    homeBias: ['garden', 'tundra'],
    syllables: ['vey', 'ran', 'sel', 'ith', 'qua', 'en', 'ash', 'tel', 'mir', 'va', 'oth', 'ryn'],
  },
  {
    id: 'kesh',
    name: 'Kesh',
    short: 'Kesh',
    colour: '#e46b67',
    surplus: 'ore',
    needs: 'medicine',
    premium: null,
    offLimits: 'They fire on uninvited hulls. It is not a policy, it is a reflex.',
    doctrine: 'Miners with guns. Bribable, if the bribe arrives before the first volley.',
    homeBias: ['rock', 'volcanic'],
    syllables: ['kesh', 'kar', 'dun', 'gro', 'tak', 'ur', 'brek', 'mol', 'ash', 'gor', 'ruk', 'ten'],
  },
  {
    id: 'drift',
    name: 'The Drift',
    short: 'Drift',
    colour: '#6fd39b',
    surplus: null,
    needs: 'water',
    premium: null,
    offLimits: 'No homeworld. They are already everywhere and own nothing.',
    doctrine: 'Free captains, haulers and brokers. Wherever two ships dock, one of them is Drift.',
    homeBias: ['tundra', 'ice'],
    syllables: ['drif', 'tas', 'lon', 'wey', 'cas', 'mar', 'holt', 'sken', 'rye', 'var', 'quill', 'fen'],
  },
  {
    id: 'sixth',
    name: 'Unrecorded',
    short: 'Unrecorded',
    colour: '#8fa6b8',
    surplus: null,
    needs: null,
    premium: null,
    offLimits: 'The archive places them at a system that is not there.',
    doctrine: 'Six races are logged in the survey archive. One entry has no homeworld, no hulls and no demand board.',
    homeBias: ['dead'],
    syllables: ['thes', 'sa', 'ly', 'al', 'on', 'es', 'ur', 'im', 'nor', 'eth', 'va', 'resh'],
  },
];

export const RACE_BY_ID = Object.fromEntries(RACES.map((r) => [r.id, r]));

export const FRONTIER_SYLLABLES = [
  'har', 'row', 'kes', 'trel', 've', 'ga', 'ost', 'mere', 'cal', 'dun', 'ith', 'vale', 'sar', 'loch',
];
