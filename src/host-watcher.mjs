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

/**
 * Auto-discovers sibling `*-host` git repos containing a cooknship host,
 * or uses explicit paths from `COOKNSHIP_HOSTS` (comma-separated).
 */
export function discoverHostPaths(cwd) {
  if (process.env.COOKNSHIP_HOSTS) {
    return process.env.COOKNSHIP_HOSTS
      .split(',')
      .map(s => s.trim())
      .filter(Boolean)
      .map(p => path.resolve(cwd, p));
  }
  const parent = path.resolve(cwd, '..');
  const found = [];
  try {
    for (const entry of fs.readdirSync(parent, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      if (!entry.name.endsWith('-host')) continue;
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

export async function readLiveHost(repoPath, { fetchRemote = true } = {}) {
  const id = path.basename(repoPath);
  const theme = pickTheme(id);
  const label = id.replace(/-host$/i, '').toUpperCase();

  let fetchError = null;
  if (fetchRemote) {
    try {
      await git(repoPath, [
        'fetch', 'origin',
        'refs/heads/cooknship/book:refs/remotes/origin/cooknship/book',
        '--depth=1', '--quiet'
      ]);
    } catch (err) {
      fetchError = err.message || 'git fetch failed';
    }
  }

  let readmeMd = '';
  try {
    readmeMd = await git(repoPath, ['show', 'origin/cooknship/book:README.md']);
  } catch (err) {
    return {
      id,
      label,
      repoPath,
      accent: theme.accent,
      tileTint: theme.tileTint,
      error: `Could not read origin/cooknship/book:README.md (${err.message})`,
      fetchError,
      entries: 0,
      tip: '—',
      asOf: '',
      ci: { totalRuns: 0, unusedRuns: 0, usefulRuns: 0, usefulCiPct: 0 },
      waiting: [],
      intents: [],
      counts: { met: 0, partial: 0, inWork: 0, awaitingVerdict: 0, certified: 0, planned: 0, parked: 0, waiting: 0 }
    };
  }

  const parsed = parseBookReadme(readmeMd);

  // Enrich every "Waiting on you" item with its real `intents/<id>.md` details!
  const enrichedWaiting = await Promise.all(parsed.waiting.map(async (w) => {
    let detail = {};
    try {
      const md = await git(repoPath, ['show', `origin/cooknship/book:${w.bookPath}`]);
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

  // Pick active work item for stove visualization
  const activeIntent = parsed.intents.find(i => i.state === 'in work' || i.state === 'awaiting the verdict') || null;

  return {
    id,
    label,
    repoPath,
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

export class HostWatcher extends EventEmitter {
  constructor(hostPaths, gamification, { pollMs = 5000 } = {}) {
    super();
    this.hostPaths = hostPaths;
    this.gamification = gamification;
    this.pollMs = pollMs;
    this.snapshot = { updatedAt: null, hosts: [], summary: null };
    this._timer = null;
    this._polling = false;
  }

  async refresh({ fetchRemote = true } = {}) {
    if (this._polling) return this.snapshot;
    this._polling = true;
    try {
      const hosts = await Promise.all(
        this.hostPaths.map(p => readLiveHost(p, { fetchRemote }))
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
