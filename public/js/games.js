/* Playbox — biblioteca (solo los juegos que faltan en cada etapa)
   `let` porque /api/catalog puede combinarla con el catálogo dinámico
   (fuente combined: Drive + estáticos); si no hay, queda este fallback. */
let GAMES = [
  /* ——— ARCADE · MAME ——— */
  {
    id: 'ssriders',
    title: 'Sunset Riders',
    cat: 'arcade',
    genre: 'Run & Gun',
    year: 1991,
    players: '1–4',
    size: '~2.2 MB',
    color1: '#fb923c',
    color2: '#b91c1c',
    cover: 'assets/covers/ss-sunset.jpg',
    shots: ['assets/shots/reference/ssriders-reference-1.jpg', 'assets/shots/reference/ssriders-reference-2.jpg', 'assets/shots/reference/ssriders-reference-3.jpg', 'assets/shots/reference/ssriders-reference-4.jpg'],
    desc: 'Choose from Billy, Cormano, Steve, Bob. Defeat the Meinkilly Gang in the Wild West. Co-op supported. Insert coin.',
    emulator: { system: 'arcade', core: 'fbneo', altCore: 'mame2003_plus', rom: 'ssriders.zip', maxPlayers: 4 },
  },
  {
    id: 'captain',
    title: 'Capitán Commando',
    cat: 'arcade',
    genre: 'Beat-em-up',
    year: 1991,
    players: '1–4',
    size: '~4 MB',
    color1: '#2563eb',
    color2: '#ea580c',
    cover: 'assets/covers/ss-captain.jpg',
    shots: ['assets/shots/captain-1.jpg', 'assets/shots/captain-2.jpg', 'assets/shots/captain-3.jpg', 'assets/shots/captain-4.jpg'],
    desc: 'El capitán y su escuadrón limpiarán la ciudad del crimen, año20XX. Cuatro héroes, súper golpes y mucha nostalgia Capcom.',
    emulator: { system: 'arcade', core: 'fbneo', altCore: 'mame2003_plus', rom: 'captcom.zip', coreRom: 'captcomm.zip', maxPlayers: 4 },
  },
  {
    id: 'cadillacs',
    title: 'Cadillacs and Dinosaurs',
    cat: 'arcade',
    genre: 'Beat-em-up',
    year: 1993,
    players: '1–4',
    size: '~8 MB',
    color1: '#a3e635',
    color2: '#1d4ed8',
    cover: 'assets/covers/ss-cadillacs.jpg',
    shots: ['assets/shots/cadillacs-1.jpg', 'assets/shots/cadillacs-2.jpg', 'assets/shots/cadillacs-3.jpg', 'assets/shots/cadillacs-4.jpg'],
    desc: 'Dinosaurios en una Tierra del futuro y cuatro héroes con Cadillac. Clásico Capcom de escuadrón, basado en el cómic de Moebius.',
    emulator: { system: 'arcade', core: 'fbneo', altCore: 'mame2003_plus', rom: 'cadillacs.zip', coreRom: 'dinou.zip', maxPlayers: 4 },
  },
  {
    id: 'mslug3',
    title: 'Metal Slug 3',
    cat: 'arcade',
    genre: 'Run & Gun',
    year: 2000,
    players: '1–4',
    size: '~20 MB',
    color1: '#f59e0b',
    color2: '#7f1d1d',
    cover: 'assets/covers/ss-mslug3.jpg',
    shots: ['assets/shots/mslug3-1.jpg', 'assets/shots/mslug3-2.jpg', 'assets/shots/mslug3-3.jpg', 'assets/shots/mslug3-4.jpg'],
    desc: 'La resistencia vs. el ejército rebelde con la mejor animación pixel del mundo. Tanques, monos espaciales y el Slug a todo vapor.',
    emulator: { system: 'arcade', core: 'fbneo', altCore: 'mame2003_plus', rom: 'mslug3.zip', maxPlayers: 4 },
  },
  {
    id: 'simpsons',
    title: 'The Simpsons',
    cat: 'arcade',
    genre: 'Beat-em-up',
    year: 1991,
    players: '1–4',
    size: '~10 MB',
    color1: '#38bdf8',
    color2: '#facc15',
    cover: 'assets/covers/ss-simpsons.jpg',
    shots: ['assets/shots/simpsons-1.jpg', 'assets/shots/simpsons-2.jpg', 'assets/shots/simpsons-3.jpg', 'assets/shots/simpsons-4.jpg'],
    desc: 'Homer, Bart, Lisa y Marge salvan a Maggie de Mr. Burns. Cuatro jugadores, risas y golpes en Springfield.',
    emulator: { system: 'arcade', core: 'fbneo', altCore: 'mame2003_plus', rom: 'simpsons.zip', maxPlayers: 4 },
  },

  /* ——— FAMILIA ——— */
  {
    id: 'islander',
    title: 'Adventure Island',
    cat: 'familia',
    genre: 'Plataformas',
    year: 1986,
    players: '1',
    size: '~40 KB',
    color1: '#22c55e',
    color2: '#b45309',
    cover: 'assets/covers/ss-island.jpg',
    shots: ['assets/shots/islander-1.jpg', 'assets/shots/islander-2.jpg', 'assets/shots/islander-3.jpg', 'assets/shots/islander-4.jpg'],
    desc: 'Master Higgins corre, salta y lanza hachas para rescatar a Tina. Frutas, huevos y dinosaurios en esta aventura clásica de Hudson.',
  },
  {
    id: 'mario',
    title: 'Mario Bros',
    cat: 'familia',
    genre: 'Plataformas',
    year: 1983,
    players: '1–2',
    size: '~40 KB',
    color1: '#ef4444',
    color2: '#1d4ed8',
    cover: 'assets/covers/ss-mario.jpg',
    shots: ['assets/shots/mario-1.jpg', 'assets/shots/mario-2.jpg', 'assets/shots/mario-3.jpg', 'assets/shots/mario-4.jpg'],
    desc: 'Luigi y Mario sacan a las criaturas de las alcantarillas pisando plataformas. El clásico de Nintendo para dos jugadores.',
  },
  {
    id: 'circus',
    title: 'Circus Charlie',
    cat: 'familia',
    genre: 'Acción',
    year: 1984,
    players: '1–2',
    size: '~40 KB',
    color1: '#f472b6',
    color2: '#f59e0b',
    cover: 'assets/covers/ss-circus.jpg',
    shots: ['assets/shots/circus-1.jpg', 'assets/shots/circus-2.jpg', 'assets/shots/circus-3.jpg', 'assets/shots/circus-4.jpg'],
    desc: 'Salta aros de fuego, equilibra el león y monta el caballito. Seis números de circo para dos payasos — pura diversión Konami.',
  },
  {
    id: 'excitebike',
    title: 'Excitebike',
    cat: 'familia',
    genre: 'Carreras',
    year: 1985,
    players: '1–2',
    size: '~40 KB',
    color1: '#38bdf8',
    color2: '#f97316',
    cover: 'assets/covers/ss-excitebike.jpg',
    shots: ['assets/shots/excitebike-1.jpg', 'assets/shots/excitebike-2.jpg', 'assets/shots/excitebike-3.jpg', 'assets/shots/excitebike-4.jpg'],
    desc: 'Motocross puro: acelera, salta y ajusta tu moto en el taller. Contra-reloj y contra un amigo en pistas de barro.',
  },
  {
    id: 'bomberman',
    title: 'Bomberman',
    cat: 'familia',
    genre: 'Puzle',
    year: 1985,
    players: '1–2',
    size: '~40 KB',
    color1: '#60a5fa',
    color2: '#f97316',
    cover: 'assets/covers/ss-bomberman.jpg',
    shots: ['assets/shots/bomberman-1.jpg', 'assets/shots/bomberman-2.jpg', 'assets/shots/bomberman-3.jpg', 'assets/shots/bomberman-4.jpg'],
    desc: 'Pon bombas, rompe ladrillos y esquiva enemigos. El laberinto clásico de Hudson — solo o con un amigo al mando.',
  },
];

const RECENT_IDS = GAMES.map((g) => g.id);

/* Copia de referencia: la combina /api/catalog sin pisar los estáticos */
const STATIC_GAMES = GAMES.slice();

/* Aplica lo que el admin editó sobre un juego legacy (va en /api/catalog
   como legacyOverrides). Nunca toca el objeto estático original. */
function applyLegacyOverride(g, ov) {
  if (!ov || typeof ov !== 'object') return g;
  const out = { ...g };
  for (const k of ['title', 'genre', 'year', 'players', 'desc']) {
    if (ov[k] !== undefined) out[k] = ov[k];
  }
  if (ov.coreRom !== undefined && g.emulator) out.emulator = { ...g.emulator, coreRom: ov.coreRom };
  return out;
}

/* Combina el catálogo estático con los juegos de Drive.
   - Drive pisa un estático si comparten id (mismo juego, datos del admin).
   - legacyState.hidden los saca del launcher (el admin los "quitó": sólo la
     entrada, los ROMs siguen en su lugar) y legacyState.overrides aplica las
     ediciones de metadatos hechas desde /admin.
   - El orden conserva los estáticos primero y agrega los de Drive al final. */
function combineCatalog(driveGames, legacyState) {
  const list = Array.isArray(driveGames) ? driveGames.filter((g) => g && g.id) : [];
  const ids = new Set(list.map((g) => g.id));
  const hidden = new Set(
    legacyState && Array.isArray(legacyState.hidden) ? legacyState.hidden : []
  );
  const overrides = (legacyState && legacyState.overrides) || {};
  const statics = STATIC_GAMES
    .filter((g) => !ids.has(g.id) && !hidden.has(g.id))
    .map((g) => applyLegacyOverride(g, overrides[g.id]));
  return statics.concat(list);
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { STATIC_GAMES, combineCatalog };
}
