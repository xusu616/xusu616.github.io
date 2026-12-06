/* SPDX-License-Identifier: GPL-3.0-or-later
 * Copyright (C) 2026 rD227 (XvSu)
 * This program is free software: you can redistribute it and/or modify it
 * under the GNU General Public License, version 3 or any later version.
 * This program is distributed WITHOUT ANY WARRANTY; see the component LICENSE.
 */
'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const garden = require('../source/js/pixel-garden-core');
const SNAPSHOT_VERSION = 3;
const GITLAB_PAGE_SIZE = 100;
const GITLAB_PROJECT_BATCH_SIZE = 6;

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
    Array.isArray(data.contributions) && data.contributions.length >= 7 &&
    data.contributions.every(item => /^\d{4}-\d{2}-\d{2}$/.test(item.date) && Number.isSafeInteger(item.count) && item.count >= 0);
}

function validSource(source, minimumDays = 0) {
  return source && Number.isFinite(Date.parse(source.updatedAt)) &&
    Array.isArray(source.contributions) && source.contributions.length >= minimumDays &&
    source.contributions.every(item => /^\d{4}-\d{2}-\d{2}$/.test(item.date) && Number.isSafeInteger(item.count) && item.count >= 0);
}

// Daily totals can overlap across GitHub, GitLab and the local snapshot.
function mergeContributions(listA, listB, today) {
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
  // Ensure all days from 2025-01-01 (or -730 days) up to today have at least 0
  // so scrolling backward in Month/Week view never shows '?' (count: null) while GitHub is unavailable.
  if (today && /^\d{4}-\d{2}-\d{2}$/.test(today)) {
    for (let offset = -730; offset <= 0; offset++) {
      const date = garden.shiftDate(today, offset);
      if (date >= '2025-01-01' && !map.has(date)) map.set(date, 0);
    }
  }
  return Array.from(map.entries())
    .map(([date, count]) => ({ date, count }))
    .sort((a, b) => a.date.localeCompare(b.date));
}

async function* gitLabPages(endpoint, params, maxPages = Infinity) {
  for (let page = 1; page <= maxPages; page++) {
    const query = new URLSearchParams({ ...params, per_page: GITLAB_PAGE_SIZE, page });
    const response = await fetch(`https://gitlab.com/api/v4/${endpoint}?${query}`, {
      headers: { 'User-Agent': 'Hexo-Pixel-Garden' },
      signal: AbortSignal.timeout(10000)
    });
    if (!response.ok) throw new Error(`GitLab returned HTTP ${response.status} for ${endpoint}`);
    const items = await response.json();
    if (!Array.isArray(items)) throw new Error(`Invalid GitLab response for ${endpoint}`);
    yield items;
    if (items.length < GITLAB_PAGE_SIZE) return;
  }
}

async function fetchGitLabContributions(username, timezone, today) {
  const projects = new Set();
  // Push activity identifies repositories. Counts come from their commit records.
  for await (const events of gitLabPages(`users/${encodeURIComponent(username)}/events`, { action: 'pushed' }, 5)) {
    for (const event of events) {
      if (event?.push_data?.ref_type === 'branch' && Number.isSafeInteger(event.project_id)) projects.add(event.project_id);
    }
  }

  const earliest = garden.shiftDate(today, -730);
  const since = `${garden.shiftDate(earliest, -1)}T00:00:00Z`;
  const seen = new Set();
  const counts = new Map();
  const projectIds = [...projects];
  const failures = [];
  for (let index = 0; index < projectIds.length; index += GITLAB_PROJECT_BATCH_SIZE) {
    const results = await Promise.allSettled(projectIds.slice(index, index + GITLAB_PROJECT_BATCH_SIZE).map(async projectId => {
      const pages = gitLabPages(`projects/${projectId}/repository/commits`, { all: true, author: username, since });
      for await (const commits of pages) {
        for (const commit of commits) {
          if (!commit?.id || seen.has(commit.id) || !Number.isFinite(Date.parse(commit.authored_date))) continue;
          const date = garden.dateKey(new Date(commit.authored_date), timezone);
          if (date < earliest || date > today) continue;
          seen.add(commit.id);
          counts.set(date, (counts.get(date) || 0) + 1);
        }
      }
    }));
    for (const result of results) {
      if (result.status === 'rejected') failures.push(result.reason.message);
    }
  }
  if (failures.length) throw new Error(`GitLab commit history incomplete (${failures.length} projects): ${failures[0]}`);
  return Array.from(counts.entries()).map(([date, count]) => ({ date, count }));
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
  let snapshot = { username, updatedAt: null, source: 'github', contributions: [], unavailable: true };
  // Standalone builds can supply an offline snapshot without requesting GitHub.
  if (options.snapshot !== undefined) {
    if (!validSnapshot(options.snapshot, username)) throw new Error('Invalid contribution snapshot');
    snapshot = options.snapshot;
  } else {
    // Old combined snapshots cannot distinguish an inflated push count from
    // real GitHub or GitLab activity. Reuse only separately saved sources.
    const sources = {};
    function rememberSources(saved) {
      if (!validSnapshot(saved, username) || saved.version !== SNAPSHOT_VERSION || !saved.sources) return;
      for (const name of ['github', 'gitlab']) {
        const value = saved.sources[name];
        if (validSource(value, name === 'github' ? 7 : 0) &&
            (name === 'github' || (gitlabUsername && value.username === gitlabUsername && value.timezone === timezone)) &&
            (!sources[name] || Date.parse(value.updatedAt) > Date.parse(sources[name].updatedAt))) sources[name] = value;
      }
    }
    try { rememberSources(JSON.parse(await fs.readFile(cachePath, 'utf8'))); } catch (_) { /* No saved source cache. */ }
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
      stale = Boolean(sources.github);
    }
    if (gitlabUsername) {
      try {
        const contributions = await fetchGitLabContributions(gitlabUsername, timezone, today);
        sources.gitlab = { username: gitlabUsername, timezone, updatedAt: new Date().toISOString(), contributions };
      } catch (error) {
        hexo.log.warn(`[pixel-garden] ${error.message}; using available snapshots`);
        stale ||= Boolean(sources.gitlab);
      }
    }

    let localSnap;
    try {
      const value = JSON.parse(await fs.readFile(localSnapshotPath, 'utf8'));
      if (validSnapshot(value, username)) localSnap = value;
    } catch (_) { /* Optional local git snapshot. */ }
    if (sources.github || sources.gitlab || localSnap) {
      const contributions = mergeContributions(sources.github?.contributions, sources.gitlab?.contributions, today);
      const updatedAt = [sources.github?.updatedAt, sources.gitlab?.updatedAt, localSnap?.updatedAt].filter(Boolean).sort().at(-1);
      snapshot = { username, updatedAt, source: 'merged', version: SNAPSHOT_VERSION, sources,
        contributions: mergeContributions(contributions, localSnap?.contributions, today), unavailable: false, stale };
    }
  }
  if (options.snapshot === undefined && !snapshot.unavailable) {
    try {
      await fs.mkdir(path.dirname(cachePath), { recursive: true });
      await fs.writeFile(cachePath, JSON.stringify(snapshot));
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
