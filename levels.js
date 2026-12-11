// AutomateTheGrid — 10 niveles. S = inicio, G = meta, # = pared, . = suelo
// dir: 0=N 1=E 2=S 3=O. M (pasos óptimos) se calcula por BFS al cargar.
(function (root) {
  const LEVELS = [
    { name: 'El Corredor Inicial', dir: 1, concept: 'Movimiento en línea recta.', grid: [
      '.....',
      '.....',
      'S...G',
      '.....',
      '.....',
    ]},
    { name: 'La Esquina en L', dir: 1, concept: 'Rotación básica y avance.', grid: [
      'S...#',
      '###.#',
      '###.#',
      '###..',
      '####G',
    ]},
    { name: 'El Pasadizo Largo', dir: 1, concept: 'Usa "Repetir N veces".', grid: [
      '#######',
      '#######',
      '#######',
      'S.....G',
      '#######',
      '#######',
      '#######',
    ]},
    { name: 'Pared Frontal', dir: 1, concept: 'Evita obstáculos con "Si (Pared Enfrente)".', grid: [
      '######',
      '######',
      'S..#.G',
      '#....#',
      '######',
      '######',
    ]},
    { name: 'Escalera Zig-Zag', dir: 1, concept: 'Bucles + sensores para patrones.', grid: [
      'S.#####',
      '#..####',
      '##..###',
      '###..##',
      '####..#',
      '#####.G',
      '#######',
    ]},
    { name: 'Fondo de Saco', dir: 1, concept: 'Detecta callejones sin salida.', grid: [
      'S...#..',
      '###.#..',
      '....#..',
      '.####..',
      '.......',
      '######.',
      'G......',
    ]},
    { name: 'La Espiral Interior', dir: 1, concept: 'Navegación concéntrica.', grid: [
      'S.......',
      '#######.',
      '#.....#.',
      '#.###.#.',
      '#.#G..#.',
      '#.#####.',
      '#.......',
      '########',
    ]},
    { name: 'Campo de Obstáculos', dir: 1, concept: 'Regla de la mano derecha.', grid: [
      'S..#....',
      '.#...#..',
      '.#.#..#.',
      '...#.#..',
      '##...#.#',
      '...#...#',
      '.#.##.#.',
      '...#...G',
    ]},
    { name: 'El Serpentín con Atajos', dir: 1, concept: 'Optimiza con sensores laterales.', grid: [
      'S........',
      '###.####.',
      '.........',
      '.########',
      '.........',
      '####.###.',
      '.........',
      '.###.###.',
      '....#...G',
    ]},
    { name: 'El Algoritmo Maestro', dir: 1, concept: 'Laberinto final: lógica genérica.', grid: [
      'S.#.......',
      '.##.####.#',
      '....#....#',
      '.####.##.#',
      '......#..#',
      '#.####.#.#',
      '#......#..',
      '####.#####',
      '.....#...G',
      '.###...#..',
    ]},
  ];

  const DX = [0, 1, 0, -1], DY = [-1, 0, 1, 0];

  function parse(level) {
    const h = level.grid.length, w = level.grid[0].length;
    let start = null, goal = null;
    const walls = level.grid.map((row, y) => [...row].map((c, x) => {
      if (c === 'S') start = { x, y };
      if (c === 'G') goal = { x, y };
      return c === '#';
    }));
    return { ...level, w, h, walls, start, goal };
  }

  function bfs(L) {
    const key = (x, y, d) => (y * L.w + x) * 4 + d;
    const dist = new Map();
    const q = [[L.start.x, L.start.y, L.dir]];
    dist.set(key(L.start.x, L.start.y, L.dir), 0);
    while (q.length) {
      const [x, y, d] = q.shift();
      const cd = dist.get(key(x, y, d));
      if (x === L.goal.x && y === L.goal.y) return cd;
      const nexts = [[x, y, (d + 1) % 4], [x, y, (d + 3) % 4]];
      const nx = x + DX[d], ny = y + DY[d];
      if (nx >= 0 && ny >= 0 && nx < L.w && ny < L.h && !L.walls[ny][nx]) nexts.push([nx, ny, d]);
      for (const [a, b, c] of nexts) {
        const k = key(a, b, c);
        if (!dist.has(k)) { dist.set(k, cd + 1); q.push([a, b, c]); }
      }
    }
    return null;
  }

  root.LEVELS = LEVELS.map(l => { const L = parse(l); L.M = bfs(L); return L; });
  root.DX = DX; root.DY = DY;
})(typeof window !== 'undefined' ? window : globalThis);
