// The static archive works on its own. Load the map renderers only for Split or Map.

import type { FlatMap } from "./flat-map.js";

interface TagInfo {
  label: string;
  name: string;
  color: string;
  count: number;
}

interface Manifest {
  build: string;
  webgpu: boolean;
  search: boolean;
  /** How many data/slugs files there are. */
  slugBuckets: number;
  count: number;
  chunk: number;
  defaultColor: string;
  tags: TagInfo[];
}

// build_data in build.py writes the image base URL, available widths, original dimensions and formats.
type RenderedCover = [string, number[], number, number, string[]];
type NoteRow = [string, string, string, number[], string, string, RenderedCover | string, string, number, string];

interface Note {
  id: number;
  slug: string;
  title: string;
  date: string;
  tags: number[];
  summary: string;
  lang: string;
  cover: RenderedCover | string;
  coverAlt: string;
  minutes: number;
  mapLabel: string;
}

interface SceneBindings {
  default(init: { module_or_path: string }): Promise<unknown>;
  load_scene(bytes: Uint8Array): void;
  set_matches(ids: Uint32Array): void;
  clear_matches(): void;
  select(id: number): void;
  set_reduced_motion(reduced: boolean): void;
  set_paused(paused: boolean): void;
  labels(): Float32Array;
}

interface SearchResult {
  id: string;
  data(): Promise<{ excerpt: string }>;
}

interface Pagefind {
  init(): Promise<void>;
  search(term: string): Promise<{ results: SearchResult[] }>;
}

type View = "list" | "split" | "map";

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September",
  "October", "November", "December"];
const INITIAL_NOTES = 4;
const SEARCH_DELAY_MS = 180;
/** How long the renderer has, once its files are in, to start and read the scene. */
const SCENE_TIMEOUT_MS = 15000;
/** A chunk of notes that failed to load is not asked for again sooner than this. */
const CHUNK_RETRY_MS = 5000;
const LABEL_STRIDE = 5;
const TAGS_PER_NOTE = 5;
const INDEX_HEADER_BYTES = 12;
const INDEX_RECORD_BYTES = 4 + TAGS_PER_NOTE * 2;

const root = document.documentElement;
const base = root.dataset.base ?? "/";
const build = root.dataset.build ?? "dev";

function element<T extends HTMLElement>(id: string): T {
  const found = document.getElementById(id);
  if (!found) {
    throw new Error(`The page has no #${id}`);
  }
  return found as T;
}

const searchForm = element<HTMLFormElement>("search");
const searchInput = element<HTMLInputElement>("search-input");
const searchStatus = element<HTMLElement>("search-status");
const viewSwitch = document.querySelector<HTMLElement>(".view-switch")!;
const topics = element<HTMLButtonElement>("topics");
const clear = element<HTMLButtonElement>("clear");
const mapPanel = element<HTMLElement>("map-panel");
const flatCanvas = element<HTMLCanvasElement>("flat-map");
const mapStatus = element<HTMLElement>("scene-status");
const expand = element<HTMLButtonElement>("expand-map");
const previous = element<HTMLButtonElement>("previous");
const next = element<HTMLButtonElement>("next");
const tagBar = element<HTMLElement>("tag-bar");
const sceneMount = element<HTMLElement>("scene");
const labelLayer = element<HTMLElement>("scene-labels");
const preview = element<HTMLElement>("preview");
const previewCover = element<HTMLAnchorElement>("preview-cover");
const timeline = element<HTMLElement>("timeline");
const listSummary = element<HTMLElement>("list-summary");
const listItems = element<HTMLElement>("list-items");
const listMore = element<HTMLButtonElement>("list-more");
const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
const narrowScreen = window.matchMedia("(max-width: 759px)");

let manifest: Manifest;
let view: View = "list";
let requested: View | null = null;
let expanded = false;
let flat: FlatMap | null = null;
let scene: SceneBindings | null = null;
let query = "";
const activeTags = new Set<number>();
/** Matching notes, newest first, or null when nothing is filtered. */
let matches: Uint32Array | null = null;
let excerpts = new Map<number, SearchResult>();
let selected = -1;

// ------------------------------------------------------------------- data

function asset(path: string): string {
  return `${base}${path}?v=${build}`;
}

async function fetchJson<T>(path: string): Promise<T> {
  const response = await fetch(asset(path));
  if (!response.ok) {
    throw new Error(`${path}: ${response.status}`);
  }
  return (await response.json()) as T;
}

async function fetchBytes(path: string): Promise<ArrayBuffer> {
  const response = await fetch(asset(path));
  if (!response.ok) {
    throw new Error(`${path}: ${response.status}`);
  }
  return response.arrayBuffer();
}

const chunks = new Map<number, Promise<Note[]>>();
/** When each chunk last failed to load. */
const chunkFailures = new Map<number, number>();

function loadChunk(chunk: number): Promise<Note[]> {
  let pending = chunks.get(chunk);
  if (!pending) {
    // The scene's labels ask for their notes on every frame, so a chunk that
    // just failed would otherwise be fetched sixty times a second.
    const failedAt = chunkFailures.get(chunk);
    if (failedAt !== undefined && performance.now() - failedAt < CHUNK_RETRY_MS) {
      return Promise.reject(new Error(`data/notes/${chunk}.json failed a moment ago`));
    }
    pending = fetchJson<NoteRow[]>(`data/notes/${chunk}.json`).then((rows) =>
      rows.map(([slug, title, date, tags, summary, lang, cover, coverAlt, minutes, mapLabel], offset) => ({
        id: chunk * manifest.chunk + offset,
        slug,
        title,
        date,
        tags,
        summary,
        lang,
        cover,
        coverAlt,
        minutes,
        mapLabel,
      })),
    );
    pending.catch(() => {
      chunks.delete(chunk);
      chunkFailures.set(chunk, performance.now());
    });
    chunks.set(chunk, pending);
  }
  return pending;
}

const loadedNotes = new Map<number, Note>();

async function loadNote(id: number): Promise<Note | undefined> {
  const known = loadedNotes.get(id);
  if (known) {
    return known;
  }
  const notes = await loadChunk(Math.floor(id / manifest.chunk));
  for (const note of notes) {
    loadedNotes.set(note.id, note);
  }
  return loadedNotes.get(id);
}

/** Which data/slugs file holds a slug. `slug_bucket` in build.py matches it. */
function slugBucket(slug: string, buckets: number): number {
  let value = 0x811c9dc5; // 32-bit FNV-1a
  for (const byte of new TextEncoder().encode(slug)) {
    value = Math.imul(value ^ byte, 0x01000193) >>> 0;
  }
  return value % buckets;
}

/**
 * The number of the note a "?note=" link names, or -1. The link carries the
 * note's address, which never changes. Its number does: it moves whenever a
 * note with an earlier date is added.
 */
async function findNote(wanted: string): Promise<number> {
  if (!wanted) {
    return -1;
  }
  try {
    const bucket = slugBucket(wanted, Math.max(1, manifest.slugBuckets));
    const slugs = await fetchJson<Record<string, number>>(`data/slugs/${bucket}.json`);
    return Object.hasOwn(slugs, wanted) ? slugs[wanted]! : -1;
  } catch (error) {
    console.error(error);
    return -1;
  }
}

let tagIndex: Promise<Uint16Array> | null = null;

/** Up to five tag numbers for every note, from data/index.bin. */
function loadTagIndex(): Promise<Uint16Array> {
  tagIndex ??= fetchBytes("data/index.bin").then((buffer) => {
    const data = new DataView(buffer);
    const count = data.getUint32(8, true);
    if (data.getUint32(0) !== 0x504e4958 || data.getUint32(4, true) !== 1 ||
        count !== manifest.count || buffer.byteLength !== INDEX_HEADER_BYTES + count * INDEX_RECORD_BYTES) {
      throw new Error("The tag index does not match this archive");
    }
    const tags = new Uint16Array(count * TAGS_PER_NOTE);
    for (let note = 0; note < count; note++) {
      const record = INDEX_HEADER_BYTES + note * INDEX_RECORD_BYTES;
      for (let slot = 0; slot < TAGS_PER_NOTE; slot++) {
        tags[note * TAGS_PER_NOTE + slot] = data.getUint16(record + 4 + slot * 2, true);
      }
    }
    return tags;
  }).catch(error => {
    tagIndex = null;
    throw error;
  });
  return tagIndex;
}

function hasTags(tags: Uint16Array, note: number, wanted: number[]): boolean {
  return wanted.every((tag) => {
    for (let slot = 0; slot < TAGS_PER_NOTE; slot++) {
      if (tags[note * TAGS_PER_NOTE + slot] === tag) {
        return true;
      }
    }
    return false;
  });
}

let searchEngine: Promise<{ pagefind: Pagefind; ids: Record<string, number> }> | null = null;

function loadSearch(): Promise<{ pagefind: Pagefind; ids: Record<string, number> }> {
  searchEngine ??= (async () => {
    const [pagefind, ids] = await Promise.all([
      import(asset("pagefind/pagefind.js")) as Promise<Pagefind>,
      fetchJson<Record<string, number>>("data/search-map.json"),
    ]);
    await pagefind.init();
    return { pagefind, ids };
  })();
  searchEngine.catch(() => {
    searchEngine = null;
  });
  return searchEngine;
}

// ---------------------------------------------------------------- filters

let filterRun = 0;
let filterFailed = false;

async function applyFilters(): Promise<void> {
  const run = ++filterRun;
  const wanted = [...activeTags];
  let found: number[] | null = null;
  const results = new Map<number, SearchResult>();

  try {
    if (query) {
      const { pagefind, ids } = await loadSearch();
      const search = await pagefind.search(query);
      found = [];
      for (const result of search.results) {
        const id = ids[result.id];
        if (id !== undefined) {
          found.push(id);
          results.set(id, result);
        }
      }
    }
    if (wanted.length > 0) {
      const tags = await loadTagIndex();
      if (found) {
        found = found.filter((id) => hasTags(tags, id, wanted));
      } else {
        found = [];
        for (let id = 0; id < manifest.count; id++) {
          if (hasTags(tags, id, wanted)) {
            found.push(id);
          }
        }
      }
    }
  } catch (error) {
    console.error(error);
    if (run === filterRun) {
      filterFailed = true;
      showStatus();
    }
    return;
  }
  if (run !== filterRun) {
    return;
  }

  filterFailed = false;
  matches = found ? Uint32Array.from(found).sort().reverse() : null;
  excerpts = results;
  syncMatches();
  showStatus();
  void renderList();
  if (view !== "list") {
    choose(listLength() ? listNote(0) : -1, listLength() === 1);
    updateAnimation();
  }
  rememberInAddress();
}

function showStatus(): void {
  const count = listLength();
  const tags = [...activeTags].map(tag => manifest.tags[tag]!.label);
  listSummary.textContent = filterFailed ? "Showing previous results" :
    `${count} note${count === 1 ? "" : "s"} · ${tags.join(" + ") || "Newest first"}`;
  searchStatus.textContent = filterFailed ? "Search is unavailable. Clear the filters or try again." :
    count ? "" : "No matches. Try another word or clear the filters.";
  clear.hidden = !query && !tags.length;
  element("topic-count").textContent = tags.length ? String(tags.length) : "";
  mapPanel.hidden = view === "list" || !count;
}

function rememberInAddress(): void {
  const parameters = new URLSearchParams();
  if (query) parameters.set("q", query);
  for (const tag of activeTags) parameters.append("tag", manifest.tags[tag]!.name);
  if (requested) parameters.set("view", requested);
  if (view === "map" && focused && selected >= 0 && loadedNotes.has(selected)) {
    parameters.set("note", loadedNotes.get(selected)!.slug);
  }
  const text = parameters.toString();
  const url = text ? `${base}?${text}` : base;
  // Hovering a row should never update browser history.
  const current = view === "map" || focused ? selected : -1;
  if (location.pathname + location.search === url && history.state?.expanded === expanded &&
      history.state?.selected === current) return;
  history.replaceState({ expanded, selected: current }, "", url + location.hash);
}

// ------------------------------------------------------------------- list

let listRun = 0;
let rendered = 0;
let retryAppend: boolean | null = null;

function listLength(): number {
  return matches ? matches.length : manifest.count;
}

function listNote(position: number): number {
  return matches ? matches[position]! : manifest.count - 1 - position;
}

function inItsLanguage<T extends HTMLElement>(target: T, note: Note): T {
  target.dir = "auto";
  if (note.lang !== "en") {
    target.lang = note.lang;
  }
  return target;
}

function shortDate(date: string): string {
  const [, month, day] = date.split("-").map(Number);
  return `${MONTHS[(month ?? 1) - 1]!.slice(0, 3)} ${day}`;
}

function byline(note: Note): HTMLElement {
  const line = document.createElement("div");
  line.className = "byline";
  const tags = note.tags.slice(0, 2).map(id => manifest.tags[id]!);
  line.style.setProperty("--tag", tags[0]?.color ?? manifest.defaultColor);
  const time = document.createElement("time");
  time.dateTime = note.date;
  time.textContent = shortDate(note.date) + ", " + note.date.slice(0, 4);
  const dot = document.createElement("span");
  dot.textContent = "·";
  line.append(time, dot, note.minutes + " min");
  if (tags.length) {
    const names = document.createElement("bdi");
    names.textContent = tags.map(tag => tag.label).join(" / ");
    line.append(dot.cloneNode(true), names);
  }
  return line;
}

function noteItem(note: Note): HTMLElement {
  const address = `${base}${encodeURIComponent(note.slug)}/`;
  const item = document.createElement("article");
  item.className = "note-item";
  item.dataset.id = String(note.id);

  const heading = inItsLanguage(document.createElement("h2"), note);
  const title = document.createElement("a");
  title.href = address;
  title.textContent = note.title;
  heading.append(title);

  const summary = inItsLanguage(document.createElement("p"), note);
  summary.textContent = note.summary;
  const result = excerpts.get(note.id);
  if (result) {
    // Pagefind's excerpt is escaped text with <mark> around the matched words.
    void result.data().then((data) => {
      if (summary.isConnected && data.excerpt) {
        summary.innerHTML = data.excerpt;
      }
    }).catch(() => { /* Keep the original summary if the excerpt is unavailable. */ });
  }

  item.append(byline(note), heading, summary);
  return item;
}

function updateRows(): void {
  const total = listLength();
  const initial = Math.min(INITIAL_NOTES, manifest.chunk);
  for (const [position, item] of listItems.querySelectorAll<HTMLElement>(".note-item").entries()) {
    item.hidden = !expanded && position >= initial;
    item.classList.toggle("is-current", view === "split" && selected === Number(item.dataset.id));
  }
  listMore.hidden = total <= initial;
  listMore.textContent = !expanded && total <= manifest.chunk ? `Show all ${total} notes ↓`
    : rendered < total ? "Show more notes ↓" : "Show fewer notes ↑";
}

// Keep prerendered rows until their replacements are ready. A slow query
// must never overwrite a newer list or change the number of visible results.
async function renderList(append = false): Promise<void> {
  const run = ++listRun;
  retryAppend = null;
  const start = append ? rendered : 0;
  const end = Math.min(listLength(), start + manifest.chunk);
  listMore.disabled = true;
  try {
    const ids = Array.from({ length: end - start }, (_, i) => listNote(start + i));
    const notes = await Promise.all(ids.map(loadNote));
    if (run !== listRun) return;
    if (!append) listItems.replaceChildren();
    for (const note of notes) if (note) listItems.append(noteItem(note));
    rendered = end;
    updateRows();
  } catch {
    if (run !== listRun) return;
    searchStatus.textContent = "Could not load notes. Check your connection and try again.";
    listMore.hidden = false;
    listMore.textContent = "Retry";
    retryAppend = append;
    rendered = start;
  } finally {
    if (run === listRun) listMore.disabled = false;
  }
}

function showTopics(open: boolean): void {
  tagBar.hidden = !open;
  topics.setAttribute("aria-expanded", String(open));
}

function setTag(tag: number, active: boolean): void {
  if (active) activeTags.add(tag);
  else activeTags.delete(tag);
  let chip = tagBar.querySelector<HTMLElement>(`[data-tag="${tag}"]`);
  if (!chip && active) {
    chip = document.createElement("button");
    chip.className = "tag";
    chip.dataset.tag = String(tag);
    chip.textContent = manifest.tags[tag]!.label;
    tagBar.prepend(chip);
  }
  chip?.setAttribute("aria-pressed", String(active));
}

// ------------------------------------------------------------ note preview

const COVER_TYPES: Record<string, string> = { webp: "image/webp", jpg: "image/jpeg" };

function showCover(note: Note, address: string): void {
  if (previewCover.getAttribute("href") === address) return;
  previewCover.replaceChildren();
  previewCover.href = address;
  previewCover.hidden = !note.cover;
  if (!note.cover) return;

  previewCover.setAttribute("aria-label", "Open " + note.title);
  const image = document.createElement("img");
  image.alt = note.coverAlt;
  image.loading = "lazy";
  image.decoding = "async";
  image.onerror = () => {
    if (previewCover.contains(image)) previewCover.hidden = true;
  };
  if (typeof note.cover === "string") {
    image.src = note.cover;
    previewCover.append(image);
    return;
  }

  const [url, widths, width, height, formats] = note.cover;
  // Remote covers have one file per format. Local covers have several sizes.
  const srcset = (ext: string) => widths.length
    ? widths.map(w => `${url}-${w}.${ext} ${w}w`).join(", ")
    : `${url}.${ext}`;
  const fallback = formats.includes("jpg") ? "jpg" : formats[formats.length - 1]!;
  const picture = document.createElement("picture");
  if (widths.length) image.sizes = "min(28vw, 15rem)";
  for (const ext of formats) {
    if (ext === fallback) continue;
    const source = document.createElement("source");
    source.type = COVER_TYPES[ext] ?? "";
    if (widths.length) source.sizes = image.sizes;
    source.srcset = srcset(ext);
    picture.append(source);
  }
  if (width && height) {
    image.width = width;
    image.height = height;
    // Reserve the thumbnail's space while the browser fetches the image.
    image.style.setProperty("--cover-ratio", String(width / height));
  }
  if (widths.length) image.srcset = srcset(fallback);
  image.src = widths.length ? `${url}-${widths[0]}.${fallback}` : `${url}.${fallback}`;
  picture.append(image);
  previewCover.append(picture);
}

let focused = false;
function choose(id: number, focus = false, fromScene = false): void {
  selected = id;
  if (!fromScene && (focused || focus)) scene?.select(focus ? id : -1);
  focused = focus && id >= 0;
  const old = listItems.querySelector(".is-current");
  old?.classList.remove("is-current");
  if (view === "split" && id >= 0) listItems.querySelector(`[data-id="${id}"]`)?.classList.add("is-current");
  if (!scene) drawFlat();
  if (id < 0) {
    if (preview.contains(document.activeElement)) {
      viewSwitch.querySelector<HTMLElement>('[aria-pressed="true"]')?.focus({ preventScroll: true });
    }
    preview.hidden = true;
    rememberInAddress();
    return;
  }
  void loadNote(id).then(note => {
    if (!note || selected !== id) return;
    const title = inItsLanguage(document.createElement("h2"), note);
    title.textContent = note.title;
    const summary = inItsLanguage(document.createElement("p"), note);
    summary.textContent = note.summary;
    element("preview-text").replaceChildren(byline(note), title, summary);
    const address = base + encodeURIComponent(note.slug) + "/";
    element<HTMLAnchorElement>("read-note").href = address;
    showCover(note, address);
    previous.hidden = next.hidden = listLength() < 2;
    preview.hidden = false;
    rememberInAddress();
    if (!scene) drawFlat();
  }).catch(() => {
    if (selected === id) {
      preview.hidden = true;
      searchStatus.textContent = "Preview unavailable. Try the list.";
    }
  });
}

function moveSelection(direction: number): void {
  const length = listLength();
  if (!length) return;
  if (selected < 0) {
    choose(listNote(direction > 0 ? 0 : length - 1), true);
    return;
  }
  const index = matches ? matches.indexOf(selected) : manifest.count - 1 - selected;
  choose(listNote((index + length + direction) % length), true);
}

// ------------------------------------------------------------- map labels

interface Marker { id: number; x: number; y: number; radius: number; active: boolean }
const labels = new Map<number, HTMLButtonElement>();
const ring = document.createElement("div");
ring.className = "scene-ring";
labelLayer.append(ring);

function mapButton(id: number, className: string): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = className;
  button.dataset.note = String(id);
  button.tabIndex = -1; // The preview arrows provide stable keyboard navigation.
  labelLayer.append(button);
  return button;
}

function placeLabels(markers: Marker[]): void {
  const w = sceneMount.clientWidth, h = sceneMount.clientHeight;
  const occupied: DOMRect[] = [];
  const shown = new Set<number>();
  ring.hidden = true;

  // The selection always gets space, including on narrow screens.
  markers.sort((a, b) => Number(b.active) - Number(a.active) || b.id - a.id);
  for (const { id, x, y, radius, active } of markers) {
    if (active && ring.hidden) {
      const size = Math.max(34, radius * 2 + 16);
      ring.hidden = false;
      ring.style.width = ring.style.height = size + "px";
      ring.style.transform = `translate(${x - size / 2}px,${y - size / 2}px)`;
    }
    if (!active && shown.size >= (w < 460 ? 4 : 6)) continue;
    const note = loadedNotes.get(id);
    if (!note) {
      void loadNote(id).catch(() => undefined);
      continue;
    }
    const width = Math.min(w - 16, active ? 192 : 122, 14 + note.mapLabel.length * 7.4);
    const left = Math.max(8, Math.min(w - width - 8, x - width / 2));
    const top = active && y > 85 ? y - Math.max(43, radius + 30) : y + Math.max(16, radius + 6);
    const box = new DOMRect(left, Math.max(40, Math.min(h - 27, top)), width, 23);
    if (!active && (occupied.some(b => box.left < b.right && box.right > b.left &&
      box.top < b.bottom && box.bottom > b.top) || markers.some(p => p.x > box.left - 8 && p.x < box.right + 8 &&
      p.y > box.top - 8 && p.y < box.bottom + 8))) continue;
    let label = labels.get(id);
    if (!label) {
      label = mapButton(id, "scene-label");
      label.dir = "auto";
      label.lang = note.lang;
      label.setAttribute("aria-label", note.title);
      label.textContent = note.mapLabel;
      labels.set(id, label);
    }
    label.hidden = false;
    label.classList.toggle("is-active", active);
    label.style.width = width + "px";
    label.style.transform = `translate(${Math.round(box.x)}px,${Math.round(box.y)}px)`;
    shown.add(id);
    occupied.push(box);
  }
  for (const [id, label] of labels) {
    if (!shown.has(id)) {
      label.hidden = true;
      if (labels.size > 96) {
        label.remove();
        labels.delete(id);
      }
    }
  }
}

function drawFlat(): void {
  if (!flat || scene || mapPanel.hidden) return;
  const points = flat.draw(flatCanvas, matches, selected);
  for (const el of labelLayer.querySelectorAll(".scene-point")) el.remove();
  const missing = [];
  for (const p of points) {
    const button = mapButton(p.id, "scene-point");
    button.style.setProperty("--star", p.color);
    button.style.transform = `translate(${p.x - 22}px,${p.y - 22}px)`;
    const note = loadedNotes.get(p.id);
    button.setAttribute("aria-label", note?.title ?? "Preview note");
    if (!note) missing.push(loadNote(p.id));
  }
  if (missing.length) void Promise.all(missing).then(notes => {
    if (notes.every(Boolean)) drawFlat();
  }).catch(() => undefined);
  placeLabels(points.map(p => ({ ...p, radius: 5, active: p.id === selected })));
}

let frame = 0;
let onscreen = true;
function updateAnimation(): void {
  if (!scene) return;
  const paused = mapPanel.hidden || document.hidden || !onscreen;
  scene.set_paused(paused);
  cancelAnimationFrame(frame);
  if (!paused) frame = requestAnimationFrame(drawLabels);
}

function drawLabels(): void {
  if (!scene) return;
  const data = scene.labels();
  const markers: Marker[] = [];
  for (let at = 0; at + LABEL_STRIDE <= data.length; at += LABEL_STRIDE) {
    const id = data[at]!;
    markers.push({ id, x: data[at + 1]!, y: data[at + 2]!, radius: data[at + 3]!,
      active: id === selected || data[at + 4]! > 0 });
  }
  placeLabels(markers);
  frame = requestAnimationFrame(drawLabels);
}

function syncMatches(): void {
  if (matches) scene?.set_matches(matches);
  else scene?.clear_matches();
}

/** Resolves when the scene sends `name`, and rejects if it sends `failure` first. */
function sceneEvent(name: string, failure?: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const settle = (error?: Error) => {
      window.removeEventListener(name, onEvent);
      if (failure) {
        window.removeEventListener(failure, onFailure);
      }
      if (error) {
        reject(error);
      } else {
        resolve();
      }
    };
    const onEvent = () => settle();
    const onFailure = () => settle(new Error(`the scene sent ${failure}`));
    window.addEventListener(name, onEvent);
    if (failure) {
      window.addEventListener(failure, onFailure);
    }
  });
}

/** Rejects if `promise` takes longer than `milliseconds`, counted from now. */
function within<T>(promise: Promise<T>, milliseconds: number, what: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error(`${what} did not arrive in time`)), milliseconds);
    promise.then(resolve, reject).finally(() => window.clearTimeout(timer));
  });
}

async function hasWebGpu(): Promise<boolean> {
  const gpu = (navigator as Navigator & { gpu?: { requestAdapter(): Promise<unknown> } }).gpu;
  if (!gpu) {
    return false;
  }
  try {
    return (await gpu.requestAdapter()) !== null;
  } catch {
    return false;
  }
}

let mapStarted = false;

function useFlatMap(): void {
  scene?.set_paused(true);
  scene = null;
  sceneMount.querySelector("#webgpu-canvas")?.remove();
  flatCanvas.hidden = false;
  drawFlat();
}

async function startMap(): Promise<void> {
  if (mapStarted) return;
  mapStarted = true;
  let bytes: ArrayBuffer;
  try {
    const [renderer, data] = await Promise.all([
      import(asset("assets/js/flat-map.js")) as Promise<typeof import("./flat-map.js")>,
      fetchBytes("data/scene.bin"),
    ]);
    bytes = data;
    flat = new renderer.FlatMap(bytes, manifest.count);
    mapStatus.hidden = true;
    drawFlat();
  } catch {
    mapStarted = false;
    mapStatus.textContent = "Map unavailable. Switch to List or try again.";
    return;
  }
  if (!manifest.webgpu || !await hasWebGpu()) return;
  try {
    const bindings = await import(asset("pkg/pooya_notes.js")) as SceneBindings;
    const ready = sceneEvent("notes:ready");
    await bindings.default({ module_or_path: asset("pkg/pooya_notes_bg.wasm") });
    await within(ready, SCENE_TIMEOUT_MS, "notes:ready");
    bindings.set_reduced_motion(reducedMotion.matches);
    const loaded = sceneEvent("notes:scene", "notes:failed");
    bindings.load_scene(new Uint8Array(bytes));
    await within(loaded, SCENE_TIMEOUT_MS, "notes:scene");
    scene = bindings;
    flatCanvas.hidden = true;
    for (const el of labelLayer.querySelectorAll(".scene-point")) el.remove();
    syncMatches();
    if (focused) scene.select(selected);
    updateAnimation();
  } catch (error) {
    console.warn("Using the 2D note map", error);
    useFlatMap();
  }
}

// ------------------------------------------------------- layout and input

function setView(): void {
  const target = requested ?? (narrowScreen.matches ? "list" : "split");
  view = narrowScreen.matches && target === "split" ? "list" : target;
  document.body.classList.remove("view-list", "view-split", "view-map");
  document.body.classList.add("view-" + view);
  timeline.hidden = view === "map";
  for (const button of viewSwitch.querySelectorAll<HTMLButtonElement>("[data-view]")) {
    button.setAttribute("aria-pressed", String(button.dataset.view === view));
  }
  expand.setAttribute("aria-label", view === "map" ? "Return to split view" : "Expand map");
  expand.querySelector("path")!.setAttribute("d", view === "map"
    ? "M8 3v5H3m14 0h-5V3m0 14v-5h5M3 12h5v5" : "M3 8V3h5m4 0h5v5m0 4v5h-5m-4 0H3v-5");
  showTopics(false);
  showStatus();
  updateRows();
  if (view !== "list") {
    void startMap();
    const keep = selected >= 0 && (!matches || matches.includes(selected));
    choose(keep ? selected : listLength() ? listNote(0) : -1, (keep && focused) || listLength() === 1);
  }
  updateAnimation();
  rememberInAddress();
}

function listen(): void {
  let timer = 0;
  function search(): void {
    window.clearTimeout(timer);
    query = searchInput.value.trim();
    expanded = false;
    showTopics(false);
    void applyFilters();
  }
  searchInput.addEventListener("input", () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(search, SEARCH_DELAY_MS);
  });
  searchInput.addEventListener("focus", () => void loadSearch().catch(() => undefined), { once: true });
  searchForm.addEventListener("submit", event => {
    event.preventDefault();
    search();
    searchInput.blur();
  });

  topics.addEventListener("click", () => showTopics(tagBar.hidden));
  tagBar.addEventListener("click", event => {
    const chip = (event.target as HTMLElement).closest<HTMLElement>("[data-tag]");
    if (!chip) return;
    event.preventDefault();
    const tag = Number(chip.dataset.tag);
    setTag(tag, !activeTags.has(tag));
    search();
    topics.focus({ preventScroll: true });
  });
  tagBar.addEventListener("keydown", event => {
    if (event.key === " " && event.target instanceof HTMLAnchorElement) {
      event.preventDefault();
      event.target.click();
    }
  });
  clear.addEventListener("click", () => {
    for (const tag of activeTags) setTag(tag, false);
    searchInput.value = "";
    search();
    searchInput.focus();
  });
  viewSwitch.addEventListener("click", event => {
    const button = (event.target as Element).closest<HTMLButtonElement>("[data-view]");
    if (!button) return;
    requested = button.dataset.view as View;
    setView();
  });
  expand.addEventListener("click", () => {
    requested = view === "map" ? "split" : "map";
    setView();
  });
  listMore.addEventListener("click", () => {
    if (retryAppend !== null) {
      showStatus();
      void renderList(retryAppend);
    } else if (expanded && rendered < listLength()) {
      void renderList(true);
    } else {
      expanded = !expanded;
      updateRows();
      if (expanded && rendered < Math.min(listLength(), manifest.chunk)) void renderList();
      if (!expanded) {
        if (view === "split" && listItems.querySelector(".is-current[hidden]")) choose(listNote(0));
        listMore.scrollIntoView({ block: "nearest" });
      }
    }
    rememberInAddress();
  });

  function followRow(event: Event): void {
    const row = (event.target as Element).closest<HTMLElement>(".note-item");
    if (view === "split" && row && selected !== Number(row.dataset.id)) choose(Number(row.dataset.id));
  }
  // Rows can move under a stationary pointer when expanding the archive.
  listItems.addEventListener("pointermove", event => {
    if (event.pointerType === "mouse") followRow(event);
  });
  listItems.addEventListener("focusin", followRow);
  labelLayer.addEventListener("click", event => {
    const id = (event.target as HTMLElement).closest<HTMLElement>("[data-note]")?.dataset.note;
    if (id !== undefined) choose(Number(id), true);
  });
  previous.addEventListener("click", () => moveSelection(-1));
  next.addEventListener("click", () => moveSelection(1));
  element("dismiss").addEventListener("click", () => choose(-1));

  narrowScreen.addEventListener("change", setView);
  window.addEventListener("keydown", event => {
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
    if (view !== "list" && event.target instanceof Element &&
        (mapPanel.contains(event.target) || viewSwitch.contains(event.target)) &&
        (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
      event.preventDefault();
      moveSelection(event.key === "ArrowLeft" ? -1 : 1);
    } else if (event.key === "/" && event.target !== searchInput) {
      event.preventDefault();
      searchInput.focus();
    } else if (event.key === "Escape") {
      if (!tagBar.hidden) { showTopics(false); topics.focus(); }
      else if (event.target === searchInput) searchInput.blur();
      else if (view !== "list") choose(-1);
    }
  });
  window.addEventListener("notes:select", event => {
    const id = (event as CustomEvent<number>).detail;
    if ((id === selected && focused) || (id < 0 && !focused) || (id >= 0 && matches && !matches.includes(id))) return;
    choose(id, id >= 0, true);
  });
  reducedMotion.addEventListener("change", () => scene?.set_reduced_motion(reducedMotion.matches));
  window.addEventListener("notes:lost", useFlatMap);
  document.addEventListener("visibilitychange", updateAnimation);
  window.addEventListener("pageshow", updateAnimation);
  new IntersectionObserver(entries => {
    onscreen = entries[0]!.isIntersecting;
    updateAnimation();
  }).observe(sceneMount);
  new ResizeObserver(drawFlat).observe(sceneMount);
}

async function start(): Promise<void> {
  manifest = await fetchJson<Manifest>("data/manifest.json");
  const params = new URLSearchParams(location.search);
  query = manifest.search ? (params.get("q") ?? "").trim() : "";
  searchInput.disabled = !manifest.search;
  searchInput.value = query;
  for (const chip of tagBar.querySelectorAll<HTMLElement>("[data-tag]")) {
    chip.setAttribute("role", "button");
    chip.setAttribute("aria-pressed", "false");
  }
  for (const name of params.getAll("tag")) {
    const tag = manifest.tags.findIndex(info => info.name === name);
    if (tag >= 0) setTag(tag, true);
  }
  const layout = params.get("view");
  if (layout === "list" || layout === "map" || layout === "split") requested = layout;
  if (layout === "3d") requested = "map";
  const located = await findNote(params.get("note") ?? "");
  if (located >= 0) requested = "map";
  expanded = !!history.state?.expanded;
  rendered = listItems.childElementCount;
  const saved = history.state?.selected;
  if (query || activeTags.size) await applyFilters();
  selected = located >= 0 ? located : Number.isInteger(saved) && saved >= 0 && saved < manifest.count ? saved : -1;
  focused = located >= 0;
  viewSwitch.hidden = topics.hidden = false;
  listen();
  setView();
}

start().catch(error => {
  console.error(error);
  searchStatus.textContent = "Search and map unavailable. Browse the notes below.";
});
