import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { parseBookReadme, parseIntentPage, buildCliCommands } from './book-parser.mjs';

const execFileAsync = promisify(execFile);

const PRODUCT_THEMES = [
  { match: /wealth/i, accent: '#10b981', tileTint: [16, 185, 129], defaultArtifact: 'coin', artifacts: { chart: /screen|chart|spark|hold|table|ui/i, key: /signoff|release|auth|key|pass/i, coin: /.*/ } },
  { match: /xfutebol|futebol/i, accent: '#f97316', tileTint: [249, 115, 22], defaultArtifact: 'ball', artifacts: { pitch: /pitch|offside|ws|reconnect|mode/i, reel: /replay|apk|app|explainer/i, ball: /.*/ } },
  { match: /.*/, accent: '#3b82f6', tileTint: [59, 130, 246], defaultArtifact: 'key', artifacts: { chart: /book|board/i, key: /.*/ } }
];

function pickTheme(hostId) {
  return PRODUCT_THEMES.find(t => t.match.test(hostId)) || PRODUCT_THEMES[PRODUCT_THEMES.length - 1];
}

function pickArtifact(theme, intentId, title) {
  const hay = `${intentId} ${title}`;
  for (const [art, re] of Object.entries(theme.artifacts)) {
    if (re.test(hay)) return art;
  }
  return theme.defaultArtifact;
}

export function isGitHubSlug(spec) {
  return /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(spec) && !spec.startsWith('.') && !spec.startsWith('/');
}

/**
 * Discovers Cooknship hosts from:
 * 1) COOKNSHIP_HOSTS env var (comma-separated local paths OR GitHub `owner/repo` slugs)
 * 2) Saved hosts in `.arena-state.json`
 * 3) Sibling `*-host` git directories (`../*-host`)
 * 4) Signed-in `gh repo list` `*-host` repositories (works with zero local clones!)
 */
export async function discoverHosts(cwd, savedSpecs = []) {
  if (process.env.COOKNSHIP_HOSTS) {
    return process.env.COOKNSHIP_HOSTS
      .split(',')
      .map(s => s.trim())
      .filter(Boolean)
      .map(s => (isGitHubSlug(s) ? s : path.resolve(cwd, s)));
  }

  const specs = new Set();
  for (const s of savedSpecs || []) {
    if (s) specs.add(s);
  }

  // Sibling local *-host git directories
  const parent = path.resolve(cwd, '..');
  try {
    for (const entry of fs.readdirSync(parent, { withFileTypes: true })) {
      if (!entry.isDirectory() || !entry.name.endsWith('-host')) continue;
      const full = path.join(parent, entry.name);
      if (fs.existsSync(path.join(full, '.git'))) specs.add(full);
    }
  } catch (_) {}

  // Fallback: auto-discover *-host repos from signed-in `gh` CLI (zero local clones needed!)
  if (specs.size === 0) {
    try {
      const { stdout } = await execFileAsync('gh', ['repo', 'list', '--limit', '50', '--json', 'nameWithOwner'], { timeout: 10000 });
      const repos = JSON.parse(stdout);
      for (const r of repos) {
        if (r?.nameWithOwner && r.nameWithOwner.endsWith('-host')) {
          specs.add(r.nameWithOwner);
        }
      }
    } catch (_) {}
  }

  return Array.from(specs).sort();
}

export function discoverHostPaths(cwd) {
  const parent = path.resolve(cwd, '..');
  const found = [];
  try {
    for (const entry of fs.readdirSync(parent, { withFileTypes: true })) {
      if (!entry.isDirectory() || !entry.name.endsWith('-host')) continue;
      const full = path.join(parent, entry.name);
      if (fs.existsSync(path.join(full, '.git'))) found.push(full);
    }
  } catch (_) {}
  return found.sort();
}

async function git(repoPath, args) {
  const { stdout } = await execFileAsync('git', ['-C', repoPath, ...args], {
    timeout: 15000,
    maxBuffer: 4 * 1024 * 1024
  });
  return stdout;
}

async function readGitHubBookFile(slug, filePath) {
  // Prefer `gh api` (works for both private and public repos using user's gh auth)
  try {
    const { stdout } = await execFileAsync('gh', [
      'api',
      '-H', 'Accept: application/vnd.github.raw+json',
      `repos/${slug}/contents/${filePath}?ref=cooknship/book`
    ], { timeout: 12000, maxBuffer: 4 * 1024 * 1024 });
    return stdout;
  } catch (_) {
    // Fallback to public raw.githubusercontent.com
    const res = await fetch(`https://raw.githubusercontent.com/${slug}/cooknship/book/${filePath}`);
    if (!res.ok) throw new Error(`HTTP ${res.status} for ${slug}:${filePath}`);
    return await res.text();
  }
}

export async function readLiveHost(spec, { fetchRemote = true } = {}) {
  const isRemote = isGitHubSlug(spec);
  const id = isRemote ? spec.split('/')[1] : path.basename(spec);
  const theme = pickTheme(id);
  const label = id.replace(/-host$/i, '').toUpperCase();

  let fetchError = null;
  let readmeMd = '';

  if (isRemote) {
    try {
      readmeMd = await readGitHubBookFile(spec, 'README.md');
    } catch (err) {
      return emptyHost(id, label, spec, theme, `Could not read ${spec} cooknship/book (${err.message})`);
    }
  } else {
    if (fetchRemote) {
      try {
        await git(spec, [
          'fetch', 'origin',
          'refs/heads/cooknship/book:refs/remotes/origin/cooknship/book',
          '--depth=1', '--quiet'
        ]);
      } catch (err) {
        fetchError = err.message || 'git fetch failed';
      }
    }
    try {
      readmeMd = await git(spec, ['show', 'origin/cooknship/book:README.md']);
    } catch (err) {
      return emptyHost(id, label, spec, theme, `Could not read origin/cooknship/book:README.md (${err.message})`, fetchError);
    }
  }

  const parsed = parseBookReadme(readmeMd, { githubSlug: isRemote ? spec : '' });

  // Enrich every "Waiting on you" item with its real `intents/<id>.md`
  const enrichedWaiting = await Promise.all(parsed.waiting.map(async (w) => {
    let detail = {};
    try {
      const md = isRemote
        ? await readGitHubBookFile(spec, w.bookPath)
        : await git(spec, ['show', `origin/cooknship/book:${w.bookPath}`]);
      detail = parseIntentPage(md);
    } catch (_) {}

    const intentRow = parsed.intents.find(i => i.id === w.intentId);
    const loops = intentRow ? intentRow.loops : 0;
    const cli = buildCliCommands(w);
    const artifact = pickArtifact(theme, w.intentId, detail.whatYouWillSee || '');

    return {
      ...w,
      hostId: id,
      hostLabel: label,
      accent: theme.accent,
      artifact,
      loops,
      isSalvage: loops >= 1 && (w.type === 'SpecAccept' || w.type === 'Judge' || w.type === 'Verdict'),
      isUnblock: w.type === 'ResolveBlocked' || w.type === 'Unstick',
      kind: detail.kind || 'Feature',
      state: detail.state || (intentRow ? intentRow.state : ''),
      whatYouWillSee: detail.whatYouWillSee || w.answer,
      approach: detail.approach || '',
      evidenceUrl: detail.evidenceUrl || '',
      wis: detail.wis || [],
      checks: detail.checks || [],
      reviewNote: detail.reviewNote || '',
      pathScope: detail.pathScope || '',
      cli
    };
  }));

  const activeIntent = parsed.intents.find(i => i.state === 'in work' || i.state === 'awaiting the verdict') || null;

  return {
    id,
    label,
    spec,
    source: isRemote ? 'github' : 'local',
    accent: theme.accent,
    tileTint: theme.tileTint,
    fetchError,
    ...parsed,
    waiting: enrichedWaiting,
    activeWork: activeIntent ? {
      id: activeIntent.id,
      state: activeIntent.state,
      loops: activeIntent.loops,
      size: activeIntent.size,
      artifact: pickArtifact(theme, activeIntent.id, activeIntent.state)
    } : null
  };
}

function emptyHost(id, label, spec, theme, error, fetchError = null) {
  return {
    id, label, spec,
    accent: theme.accent,
    tileTint: theme.tileTint,
    error, fetchError,
    entries: 0, tip: '—', asOf: '',
    ci: { totalRuns: 0, unusedRuns: 0, usefulRuns: 0, usefulCiPct: 0 },
    waiting: [], intents: [],
    counts: { met: 0, partial: 0, inWork: 0, awaitingVerdict: 0, certified: 0, planned: 0, parked: 0, waiting: 0 }
  };
}

export class HostWatcher extends EventEmitter {
  constructor(hostSpecs, gamification, { pollMs = 5000 } = {}) {
    super();
    this.hostSpecs = [...hostSpecs];
    this.gamification = gamification;
    this.pollMs = pollMs;
    this.snapshot = { updatedAt: null, hosts: [], summary: null };
    this._timer = null;
    this._polling = false;
  }

  addHost(spec) {
    const clean = String(spec || '').trim();
    if (!clean) return;
    if (!this.hostSpecs.includes(clean)) this.hostSpecs.push(clean);
  }

  async refresh({ fetchRemote = true } = {}) {
    if (this._polling) return this.snapshot;
    this._polling = true;
    try {
      const hosts = await Promise.all(
        this.hostSpecs.map(s => readLiveHost(s, { fetchRemote }))
      );
      this.gamification.reconcile(hosts);
      const summary = this.gamification.getSummary(hosts);
      this.snapshot = {
        updatedAt: new Date().toISOString(),
        pollMs: this.pollMs,
        hosts,
        summary
      };
      this.emit('update', this.snapshot);
      return this.snapshot;
    } finally {
      this._polling = false;
    }
  }

  start() {
    this.refresh({ fetchRemote: true }).catch(() => {});
    this._timer = setInterval(() => {
      this.refresh({ fetchRemote: true }).catch(() => {});
    }, this.pollMs);
  }

  stop() {
    if (this._timer) clearInterval(this._timer);
  }
}
