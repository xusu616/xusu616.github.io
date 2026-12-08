/* SPDX-License-Identifier: GPL-3.0-or-later
 * Copyright (C) 2026 rD227 (XvSu)
 * This program is free software: you can redistribute it and/or modify it
 * under the GNU General Public License, version 3 or any later version.
 * This program is distributed WITHOUT ANY WARRANTY; see the component LICENSE.
 */
'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const garden = require('../source/js/pixel-garden-core');
const SNAPSHOT_VERSION = 4;
const GITLAB_PAGE_SIZE = 100;

async function saveCache(file, value) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(temporary, JSON.stringify(value));
    await fs.rename(temporary, file);
  } finally {
    await fs.rm(temporary, { force: true });
  }
}

// Read GitHub's public calendar directly at build time; no token or paid service.
function parseCalendar(html) {
  const tips = new Map();
  for (const match of html.matchAll(/<tool-tip\b([^>]*)>([\s\S]*?)<\/tool-tip>/g)) {
    const id = match[1].match(/\bfor="([^"]+)"/);
    const text = match[2].replace(/<[^>]*>/g, '').trim();
    const count = text.match(/^(No|[\d,]+) contributions?\b/i);
    if (id && count) tips.set(id[1], count[1].toLowerCase() === 'no' ? 0 : Number(count[1].replace(/,/g, '')));
  }
  const contributions = [];
  for (const match of html.matchAll(/<td\b[^>]*\bdata-date="\d{4}-\d{2}-\d{2}"[^>]*>/g)) {
    const date = match[0].match(/\bdata-date="([^"]+)"/)[1];
    const id = match[0].match(/\bid="([^"]+)"/);
    if (id && tips.has(id[1])) contributions.push({ date, count: tips.get(id[1]) });
  }
  if (contributions.length < 7) throw new Error('GitHub calendar format is unavailable');
  return contributions.sort((a, b) => a.date.localeCompare(b.date));
}

function validSnapshot(data, username) {
  return data && data.username === username && Number.isFinite(Date.parse(data.updatedAt)) &&
    Array.isArray(data.contributions) && data.contributions.length > 0 &&
    data.contributions.every(item => /^\d{4}-\d{2}-\d{2}$/.test(item.date) && Number.isSafeInteger(item.count) && item.count >= 0);
}

function validSource(source, minimumDays = 0) {
  return source && Number.isFinite(Date.parse(source.updatedAt)) &&
    Array.isArray(source.contributions) && source.contributions.length >= minimumDays &&
    source.contributions.every(item => /^\d{4}-\d{2}-\d{2}$/.test(item.date) && Number.isSafeInteger(item.count) && item.count >= 0);
}

// Daily totals can overlap across GitHub, GitLab and the local snapshot.
function mergeContributions(listA, listB) {
  const map = new Map();
  for (const list of [listA, listB]) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (item && /^\d{4}-\d{2}-\d{2}$/.test(item.date) && Number.isSafeInteger(item.count) && item.count >= 0) {
        const prev = map.get(item.date);
        map.set(item.date, prev === undefined ? item.count : Math.max(prev, item.count));
      }
    }
  }
  return Array.from(map.entries())
    .map(([date, count]) => ({ date, count }))
    .sort((a, b) => a.date.localeCompare(b.date));
}

async function* gitLabPages(endpoint, params) {
  for (let page = 1; ; page++) {
    const query = new URLSearchParams({ ...params, per_page: GITLAB_PAGE_SIZE, page });
    const response = await fetch(`https://gitlab.com/api/v4/${endpoint}?${query}`, {
      headers: { 'User-Agent': 'Hexo-Pixel-Garden' },
      signal: AbortSignal.timeout(10000)
    });
    if (!response.ok) {
      const error = new Error(`GitLab returned HTTP ${response.status} for ${endpoint}`);
      error.status = response.status;
      throw error;
    }
    const items = await response.json();
    if (!Array.isArray(items)) throw new Error(`Invalid GitLab response for ${endpoint}`);
    yield items;
    if (items.length < GITLAB_PAGE_SIZE) return;
  }
}

async function fetchGitLabContributions(username, timezone, today, cached) {
  const eventsByProject = new Map();
  const earliest = garden.shiftDate(today, -730);
  // Push activity identifies repositories. Counts come from their commit records.
  for await (const events of gitLabPages(`users/${encodeURIComponent(username)}/events`, { action: 'pushed', after: earliest })) {
    for (const event of events) {
      if (event?.push_data?.ref_type === 'branch' && Number.isSafeInteger(event.project_id) &&
          !eventsByProject.has(event.project_id)) eventsByProject.set(event.project_id, event.created_at);
    }
  }

  const since = `${garden.shiftDate(earliest, -1)}T00:00:00Z`;
  const projects = garden.gitLabProjects(cached);
  const failures = [];
  let refreshed = 0;
  for (const [projectId, lastEvent] of eventsByProject) {
    if (projects[projectId]?.lastEvent === lastEvent) continue;
    try {
      const records = new Map();
      const pages = gitLabPages(`projects/${projectId}/repository/commits`, { all: true, author: username, since });
      for await (const commits of pages) {
        for (const commit of commits) {
          if (!commit?.id || !Number.isFinite(Date.parse(commit.authored_date))) continue;
          const date = garden.dateKey(new Date(commit.authored_date), timezone);
          // Keep future author dates in the repository cache. A build crossing
          // midnight must not permanently lose them when lastEvent is reused.
          if (date < earliest) continue;
          records.set(commit.id, { id: commit.id, date });
        }
      }
      // Replace a repository only after every page has arrived. Failed pages
      // cannot erase its previous complete result or other repositories.
      projects[projectId] = { lastEvent, updatedAt: new Date().toISOString(), commits: [...records.values()] };
      refreshed++;
    } catch (error) {
      failures.push(error.message);
      // Stop this update at the server's rate limit; keep completed repositories
      // and fetch the remaining ones on a later build without repeating them.
      if (error.status === 429) break;
    }
  }
  const seen = new Set();
  const counts = new Map();
  for (const project of Object.values(projects)) {
    for (const commit of project.commits) {
      if (seen.has(commit.id) || commit.date < earliest || commit.date > today) continue;
      seen.add(commit.id);
      counts.set(commit.date, (counts.get(commit.date) || 0) + 1);
    }
  }
  if (failures.length && !cached && !refreshed) throw new Error(failures[0]);
  if (!failures.length) {
    // Only a complete GitLab collection establishes zero-commit days. Merging
    // partial sources must never invent zeros for dates that were not fetched.
    for (let offset = -730; offset <= 0; offset++) {
      const date = garden.shiftDate(today, offset);
      if (date >= '2025-01-01' && !counts.has(date)) counts.set(date, 0);
    }
  }
  const contributions = [...counts].map(([date, count]) => ({ date, count }));
  const result = { username, timezone, projects, stale: failures.length > 0, errors: failures,
    updatedAt: failures.length && !refreshed && cached ? cached.updatedAt : new Date().toISOString(),
    contributions };
  return failures.length && cached ? garden.mergeGitLabSources(cached, result, today) : result;
}

async function generate(hexo, options = {}) {
  const settings = hexo.config.pixel_garden;
  if (!settings || settings.enable === false) return [];
  const username = String(settings.username || '');
  if (!/^[a-z\d](?:[a-z\d-]{0,37}[a-z\d])?$/i.test(username)) throw new Error('pixel_garden.username must be a GitHub username');
  const gitlabUsername = String(settings.gitlab_username || '');
  const timezone = settings.timezone || hexo.config.timezone || 'Asia/Shanghai';
  const hemisphere = settings.hemisphere === 'south' ? 'south' : 'north';
  const today = garden.dateKey(new Date(), timezone);
  const sourceDir = hexo.source_dir || path.join(hexo.base_dir, 'source');
  const cachePath = path.join(hexo.base_dir, '.cache', 'pixel-garden', `${username}.json`);
  const localSnapshotPath = path.join(sourceDir, 'garden', 'local-snapshot.json');
  const gitlabSnapshotPath = path.join(sourceDir, 'garden', 'gitlab-snapshot.json');
  let snapshot = { username, updatedAt: null, source: 'github', contributions: [], unavailable: true };
  // Standalone builds can supply an offline snapshot without requesting GitHub.
  if (options.snapshot !== undefined) {
    if (!validSnapshot(options.snapshot, username)) throw new Error('Invalid contribution snapshot');
    snapshot = options.snapshot;
  } else {
    // Old combined snapshots cannot distinguish an inflated push count from
    // real GitHub or GitLab activity. Reuse only separately saved sources.
    const sources = {};
    function rememberSource(name, value) {
      if (!validSource(value, name === 'github' ? 7 : 0) ||
          (name === 'gitlab' && (!gitlabUsername || value.username !== gitlabUsername || value.timezone !== timezone))) return;
      if (name === 'gitlab' && sources.gitlab) sources.gitlab = garden.mergeGitLabSources(sources.gitlab, value, today);
      else if (!sources[name] || Date.parse(value.updatedAt) > Date.parse(sources[name].updatedAt)) sources[name] = value;
    }
    function rememberSources(saved) {
      if (!saved || ![3, SNAPSHOT_VERSION].includes(saved.version) || !saved.sources) return;
      for (const name of ['github', 'gitlab']) {
        const value = saved.sources[name];
        if (name !== 'github' || saved.username === username) rememberSource(name, value);
      }
    }
    // Migrate trusted source records even if the garden/GitHub account changed.
    try {
      for (const file of await fs.readdir(path.dirname(cachePath))) {
        if (!file.endsWith('.json')) continue;
        try { rememberSources(JSON.parse(await fs.readFile(path.join(path.dirname(cachePath), file), 'utf8'))); }
        catch (_) { /* Ignore an unreadable legacy cache, not other sources. */ }
      }
    } catch (_) { /* No cache directory on a clean build. */ }
    // Keep source caches independent of the garden's display/GitHub account.
    // Changing that account must not discard confirmed GitLab commit history.
    for (const [name, account] of [['github', username], ['gitlab', gitlabUsername]]) {
      if (!account) continue;
      try {
        const value = JSON.parse(await fs.readFile(path.join(path.dirname(cachePath), `${name}-${encodeURIComponent(account)}.json`), 'utf8'));
        rememberSource(name, value);
      } catch (_) { /* This source has not been cached yet. */ }
    }
    try { rememberSource('gitlab', JSON.parse(await fs.readFile(gitlabSnapshotPath, 'utf8'))); }
    catch (_) { /* An initial build need not have a committed GitLab snapshot. */ }
    if (gitlabUsername) {
      try {
        const response = await fetch(`https://${encodeURIComponent(gitlabUsername)}.gitlab.io/garden/data.json`, {
          headers: { 'User-Agent': 'Hexo-Pixel-Garden' }, signal: AbortSignal.timeout(8000)
        });
        if (response.ok) rememberSources(await response.json());
      } catch (_) { /* A previous deployment is optional. */ }
    }

    let stale = false;
    try {
      const response = await fetch(`https://github.com/users/${encodeURIComponent(username)}/contributions`, {
        headers: { 'Accept-Language': 'en', 'User-Agent': 'Hexo-Pixel-Garden' },
        signal: AbortSignal.timeout(12000)
      });
      if (!response.ok) throw new Error(`GitHub returned ${response.status}`);
      sources.github = { updatedAt: new Date().toISOString(), contributions: parseCalendar(await response.text()) };
    } catch (error) {
      hexo.log.warn(`[pixel-garden] ${error.message}; using local/cache fallback if available`);
      stale = true;
    }
    if (gitlabUsername) {
      try {
        sources.gitlab = await fetchGitLabContributions(gitlabUsername, timezone, today, sources.gitlab);
        if (sources.gitlab.stale) {
          stale = true;
          hexo.log.warn(`[pixel-garden] ${sources.gitlab.errors[0]}; retained confirmed GitLab commits`);
        }
      } catch (error) {
        hexo.log.warn(`[pixel-garden] ${error.message}; using available snapshots`);
        stale = true;
      }
    }

    let localSnap;
    try {
      const value = JSON.parse(await fs.readFile(localSnapshotPath, 'utf8'));
      if (validSnapshot(value, username)) localSnap = value;
    } catch (_) { /* Optional local git snapshot. */ }
    if (localSnap) sources.local = { updatedAt: localSnap.updatedAt, contributions: localSnap.contributions };
    if (sources.github || sources.gitlab || localSnap) {
      const contributions = mergeContributions(sources.github?.contributions, sources.gitlab?.contributions);
      const updatedAt = [sources.github?.updatedAt, sources.gitlab?.updatedAt, localSnap?.updatedAt].filter(Boolean).sort().at(-1);
      snapshot = { username, updatedAt, source: 'merged', version: SNAPSHOT_VERSION, sources,
        contributions: mergeContributions(contributions, localSnap?.contributions), unavailable: false, stale };
    }
    for (const [name, source] of Object.entries(sources)) {
      if (name === 'local') continue;
      const account = name === 'github' ? username : gitlabUsername;
      try {
        await saveCache(path.join(path.dirname(cachePath), `${name}-${encodeURIComponent(account)}.json`), source);
      } catch (error) { hexo.log.warn(`[pixel-garden] Could not save ${name} cache: ${error.message}`); }
    }
  }
  // Source time does not change on failure. The revision also tracks coverage
  // and stale-state changes so browser caches cannot mask a failed refresh.
  delete snapshot.revision;
  snapshot.revision = createHash('sha256').update(JSON.stringify(snapshot)).digest('hex').slice(0, 20);
  if (options.snapshot === undefined && !snapshot.unavailable) {
    try {
      await saveCache(cachePath, snapshot);
    } catch (error) { hexo.log.warn(`[pixel-garden] Could not save cache: ${error.message}`); }
  }
  const root = hexo.config.root || '/';
  async function readSheets(filename) {
    try {
      const manifest = JSON.parse(await fs.readFile(path.join(hexo.source_dir || path.join(hexo.base_dir, 'source'), 'garden', 'sprites', filename), 'utf8'));
      return Object.fromEntries(['spring', 'summer', 'autumn', 'winter'].map(season => {
        const sheet = manifest[season];
        if (!sheet || !/^[a-z0-9-]+\.png$/.test(sheet.file) || !Number.isInteger(sheet.width) || !Number.isInteger(sheet.height) || sheet.width <= 0 || sheet.height <= 0) throw new Error('Invalid sprite manifest');
        if (sheet.frames && (sheet.frames.length !== 4 || sheet.frames.some(frame => !['x', 'y', 'width', 'height'].every(key => Number.isInteger(frame[key])) || frame.x < 0 || frame.y < 0 || frame.width <= 0 || frame.height <= 0 || frame.x + frame.width > sheet.width || frame.y + frame.height > sheet.height))) throw new Error('Invalid sprite frames');
        return [season, { url: `${root}garden/sprites/${sheet.file}`, width: sheet.width, height: sheet.height, frames: sheet.frames }];
      }));
    } catch (_) { return undefined; /* Renderers handle missing artwork. */ }
  }
  const spriteSheets = await readSheets('manifest.json');
  const weeklySpriteSheets = await readSheets('weekly-manifest.json');
  let decorationSprites;
  try {
    const manifest = JSON.parse(await fs.readFile(path.join(hexo.source_dir || path.join(hexo.base_dir, 'source'), 'garden', 'sprites', 'decoration-manifest.json'), 'utf8'));
    decorationSprites = Object.fromEntries(['sparrow', 'frog', 'squirrel', 'lemonade', 'winterLit'].map(name => {
      const file = manifest[name];
      if (!/^[a-z0-9-]+\.png$/.test(file)) throw new Error('Invalid decoration manifest');
      return [name, `${root}garden/sprites/${file}`];
    }));
  } catch (_) { /* The garden still renders when optional decorations are unavailable. */ }
  const config = { enable: true, username, timezone, hemisphere, liveRefresh: settings.live_refresh !== false,
    snapshotUrl: `${root}garden/data.json?v=${SNAPSHOT_VERSION}`, spriteSheets, weeklySpriteSheets, decorationSprites };
  return [
    { path: 'garden/config.json', data: JSON.stringify(config) },
    { path: 'garden/data.json', data: JSON.stringify(snapshot) },
    { path: 'garden/week.svg', data: garden.renderBadge(garden.makeWeek(snapshot.contributions, today, hemisphere), username) }
  ];
}

if (typeof hexo !== 'undefined') hexo.extend.generator.register('pixel-garden', () => generate(hexo));
module.exports = { parseCalendar, validSnapshot, generate };
