// A static projection for browsers without WebGPU. Read the same positions,
// primary topic colours and relationships as the 3D renderer (scene_bytes).
type Point = { id: number; x: number; y: number; color: string };

export class FlatMap {
  private readonly points: Point[] = [];
  private readonly edges: [number, number][] = [];

  constructor(bytes: ArrayBuffer, expectedNotes: number) {
    const data = new DataView(bytes);
    if (data.getUint32(0) !== 0x504e5343 || data.getUint32(4, true) !== 1) {
      throw new Error("Unknown notes scene format");
    }
    const count = data.getUint32(8, true);
    const links = data.getUint32(12, true);
    const tags = data.getUint32(16, true);
    const start = 44 + tags * 4;
    if (count !== expectedNotes || start + count * 16 + links * 12 !== bytes.byteLength) {
      throw new Error("The map does not match this archive");
    }
    for (let id = 0; id < count; id++) {
      const offset = start + id * 12;
      const x = data.getFloat32(offset, true);
      const y = data.getFloat32(offset + 4, true);
      const z = data.getFloat32(offset + 8, true);
      if (![x, y, z].every(Number.isFinite)) throw new Error("Invalid note position");
      const tag = data.getUint32(start + count * 12 + id * 4, true);
      const rgb = data.getUint32(tag < tags ? 44 + tag * 4 : 40) >>> 8;
      this.points.push({ id, x: -x + z * 0.45, y: -y + z * 0.6, color: "#" + rgb.toString(16).padStart(6, "0") });
    }
    for (let i = 0; i < links; i++) {
      const offset = start + count * 16 + i * 12;
      this.edges.push([data.getUint32(offset, true), data.getUint32(offset + 4, true)]);
    }
  }

  draw(canvas: HTMLCanvasElement, matches: Uint32Array | null, selected: number): Point[] {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx || !w || !h) return [];
    const scale = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = w * scale;
    canvas.height = h * scale;
    ctx.scale(scale, scale);

    // Limit interactive markers on large archives, keeping the selected one.
    const limit = Math.min(90, Math.max(12, Math.floor(w * h / 4800)));
    const visible = matches ? Array.from(matches.slice(0, limit), id => this.points[id]!) : this.points.slice(-limit);
    if (selected >= 0 && !visible.includes(this.points[selected]!)) visible.push(this.points[selected]!);
    if (!visible.length) return [];
    const xs = visible.map(p => p.x), ys = visible.map(p => p.y);
    const minX = Math.min(...xs), minY = Math.min(...ys);
    const spanX = Math.max(...xs) - minX, spanY = Math.max(...ys) - minY;
    const points = visible.map(p => ({
      ...p,
      x: spanX ? w * (0.14 + 0.72 * (p.x - minX) / spanX) : w / 2,
      y: spanY ? 74 + (h - 132) * (p.y - minY) / spanY : h / 2,
    }));

    // Separate projected neighbours so each can still be tapped.
    for (let pass = 0; pass < 12; pass++) {
      for (const p of points) {
        for (const q of points) {
          if (q.id >= p.id) continue;
          const dx = p.x - q.x || 0.01, dy = p.y - q.y;
          const d = Math.hypot(dx, dy);
          if (d >= 54) continue;
          const force = (54 - d) / (2 * d);
          p.x += dx * force; q.x -= dx * force;
          p.y += dy * force; q.y -= dy * force;
        }
      }
      for (const p of points) {
        p.x = Math.max(33, Math.min(w - 33, p.x));
        p.y = Math.max(66, Math.min(h - 46, p.y));
      }
    }

    let seed = 169;
    const rand = () => (seed = seed * 16807 % 2147483647) / 2147483647;
    for (let i = 0; i < w * h / 780; i++) {
      ctx.fillStyle = `rgba(195,246,255,${0.07 + rand() * 0.35})`;
      ctx.fillRect(rand() * w, rand() * h, rand() * 1.4 + 0.4, 1.05);
    }
    const line = (x: number, y: number, a: number, b: number) => {
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(a, b);
      ctx.stroke();
    };
    const fade = ctx.createLinearGradient(0, h * 0.35, 0, h);
    fade.addColorStop(0, "#1b93a900");
    fade.addColorStop(1, "#1b93a930");
    ctx.strokeStyle = fade;
    for (let i = -15; i <= 15; i++) line(w / 2, h * 0.35, w * (0.5 + i * 0.15), h);
    for (let i = 1; i <= 17; i++) {
      const y = h * (0.35 + 0.65 * (i / 17) ** 2.3);
      line(0, y, w, y);
    }
    const byId = new Map(points.map(p => [p.id, p]));
    for (const [a, b] of this.edges) {
      const p = byId.get(a), q = byId.get(b);
      if (!p || !q) continue;
      const active = selected === a || selected === b;
      const gradient = ctx.createLinearGradient(p.x, p.y, q.x, q.y);
      gradient.addColorStop(0, p.color + (active ? "df" : "75"));
      gradient.addColorStop(1, q.color + (active ? "df" : "75"));
      ctx.strokeStyle = gradient;
      line(p.x, p.y, q.x, q.y);
    }
    return points;
  }
}
