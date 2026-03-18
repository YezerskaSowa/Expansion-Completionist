require('dotenv').config({ path: require('path').join(__dirname, '.env') });
const express = require('express');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const fetch = (...args) => import('node-fetch').then(({default: f}) => f(...args));

const app = express();
const port = process.env.PORT || 3000;

const playListMap = {
  'Classic': process.env.SPOTIFY_CLASSIC_PLAYLIST_ID || '',
  'The Burning Crusade': process.env.SPOTIFY_TBC_PLAYLIST_ID || '',
  'Wrath of the Lich King': process.env.SPOTIFY_WOTLK_PLAYLIST_ID || '',
  'Cataclysm': process.env.SPOTIFY_CATACLYSM_PLAYLIST_ID || '',
  'Mists of Pandaria': process.env.SPOTIFY_MOP_PLAYLIST_ID || '',
  'Warlords of Draenor': process.env.SPOTIFY_WOD_PLAYLIST_ID || '',
  'Legion': process.env.SPOTIFY_LEGION_PLAYLIST_ID || '',
  'Battle for Azeroth': process.env.SPOTIFY_BFA_PLAYLIST_ID || '',
  'Shadowlands': process.env.SPOTIFY_SHADOWLANDS_PLAYLIST_ID || '',
  'Dragonflight': process.env.SPOTIFY_DRAGONFLIGHT_PLAYLIST_ID || '',
  'The War Within': process.env.SPOTIFY_TWW_PLAYLIST_ID || '',
  'Midnight': process.env.SPOTIFY_MIDNIGHT_PLAYLIST_ID || '',
  'The Last Titan': process.env.SPOTIFY_TLT_PLAYLIST_ID || ''
};

async function spotifyToken() {
  const id = process.env.SPOTIFY_CLIENT_ID;
  const secret = process.env.SPOTIFY_CLIENT_SECRET;
  if (!id || !secret) throw new Error('Spotify client credentials missing');

  const b64 = Buffer.from(`${id}:${secret}`).toString('base64');
  const res = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST',
    headers: {
      'Authorization': `Basic ${b64}`,
      'Content-Type': 'application/x-www-form-urlencoded'
    },
    body: 'grant_type=client_credentials'
  });
  if (!res.ok) throw new Error('Spotify token fetch failed');

  const json = await res.json();
  return json.access_token;
}

app.get('/api/spotify/random-track', async (req, res) => {
  try {
    const expansion = req.query.expansion;
    if (!expansion) return res.status(400).json({ error: 'expansion query is required' });

    const playlistId = playListMap[expansion];
    if (!playlistId) return res.status(404).json({ error: `Playlist not configured for ${expansion}` });

    const token = await spotifyToken();
    const trackCountResp = await fetch(`https://api.spotify.com/v1/playlists/${playlistId}/tracks?fields=total`, {
      headers: { 'Authorization': `Bearer ${token}` }
    });
    if (!trackCountResp.ok) throw new Error('Failed to fetch playlist size');

    const { total } = await trackCountResp.json();
    if (!total) return res.status(404).json({ error: 'Playlist is empty' });

    const randomOffset = Math.floor(Math.random() * total);
    const itemResp = await fetch(`https://api.spotify.com/v1/playlists/${playlistId}/tracks?offset=${randomOffset}&limit=1`, {
      headers: { 'Authorization': `Bearer ${token}` }
    });
    if (!itemResp.ok) throw new Error('Failed to fetch track');

    const itemJson = await itemResp.json();
    const item = itemJson.items && itemJson.items[0];
    if (!item || !item.track) return res.status(404).json({ error: 'No track found' });

    const { track } = item;
    res.json({ name: track.name, artists: track.artists.map(a => a.name), uri: track.uri, url: track.external_urls.spotify, preview_url: track.preview_url });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

app.use(express.static(__dirname));

// ─── Blizzard Battle.net API ───────────────────────────────────────────────
const BNET_CLIENT_ID = process.env.BLIZZARD_CLIENT_ID;
const BNET_CLIENT_SECRET = process.env.BLIZZARD_CLIENT_SECRET;
const BNET_REGION = process.env.BLIZZARD_REGION || 'eu';
const BNET_REDIRECT_URI = `http://localhost:${port}/api/blizzard/callback`;
const WOW_EXPANSION_MAP_PATH = path.join(__dirname, 'wow-expansion-map.json');

let blizzardUserToken = null; // stored in memory (desktop app, single user)
let blizzardOAuthState = null;

function loadExpansionMap() {
  try {
    if (!fs.existsSync(WOW_EXPANSION_MAP_PATH)) return {};
    const raw = fs.readFileSync(WOW_EXPANSION_MAP_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (err) {
    console.error('Failed to parse wow-expansion-map.json:', err.message);
    return {};
  }
}

function toIdArray(items) {
  return Array.isArray(items) ? items.map(Number).filter(Number.isFinite) : [];
}

function countMappedCollected(collectedIds, mappedIds) {
  const mapped = toIdArray(mappedIds);
  if (!mapped.length) return { collected: null, total: 0, mapped: false };
  const mappedSet = new Set(mapped);
  const collectedSet = new Set(toIdArray(collectedIds));
  const count = [...collectedSet].filter(id => mappedSet.has(id)).length;
  return { collected: count, total: mapped.length, mapped: true };
}

function collectTransmogAppearanceIds(payload) {
  const ids = new Set();

  function maybeAdd(value) {
    const n = Number(value);
    if (Number.isFinite(n) && n > 0) ids.add(n);
  }

  function walk(node, keyHint = '') {
    if (!node) return;
    if (Array.isArray(node)) {
      node.forEach(item => walk(item, keyHint));
      return;
    }
    if (typeof node !== 'object') return;

    if ('appearance_id' in node) maybeAdd(node.appearance_id);
    if (node.appearance && typeof node.appearance === 'object') maybeAdd(node.appearance.id);
    if (node.appearance_source && typeof node.appearance_source === 'object') maybeAdd(node.appearance_source.id);
    if (keyHint.toLowerCase().includes('appearance')) maybeAdd(node.id);

    for (const [childKey, value] of Object.entries(node)) {
      walk(value, childKey);
    }
  }

  walk(payload);
  return [...ids];
}

function standingLabelFromTier(tier) {
  switch (Number(tier)) {
    case 7: return 'Exalted';
    case 6: return 'Revered';
    case 5: return 'Honored';
    case 4: return 'Friendly';
    case 3: return 'Neutral';
    case 2: return 'Unfriendly';
    case 1: return 'Hostile';
    case 0: return 'Hated';
    default: return 'Unknown';
  }
}

const CLASSIC_REPUTATION_GROUPS = [
  {
    title: 'Classic',
    names: [
      'Argent Dawn', 'Bloodsail Buccaneers', 'Brood of Nozdormu', 'Cenarion Circle',
      'Darkmoon Faire', 'Gelkis Clan Centaur', 'Hydraxian Waterlords', 'Magram Clan Centaur',
      'Ravenholdt', 'Thorium Brotherhood', 'Timbermaw Hold', 'Wintersaber Trainers'
    ]
  },
  {
    title: 'Steamwheedle Cartel',
    names: ['Booty Bay', 'Everlook', 'Gadgetzan', 'Ratchet']
  },
  {
    title: 'Horde Forces',
    names: ["Brawl'gar Arena", 'Frostwolf Clan', 'The Defilers', 'Warsong Outriders']
  },
  {
    title: 'Alliance Forces',
    names: ["Bizmo's Brawlpub", 'Silverwing Sentinels', 'Stormpike Guard', 'The League of Arathor']
  },
  {
    title: 'Horde',
    names: [
      'Bilgewater Cartel', 'Darkspear Trolls', 'Dark Talons', 'Huojin Pandaren',
      'Orgrimmar', 'Silvermoon City', 'Thunder Bluff', 'Undercity'
    ]
  },
  {
    title: 'Alliance',
    names: [
      'Darnassus', 'Exodar', 'Gilneas', 'Gnomeregan',
      'Ironforge', 'Obsidian Warders', 'Stormwind', 'Tushui Pandaren'
    ]
  }
];

function slugifyRealmName(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/'/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function normalizeFactionName(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

function reputationSortRank(entry) {
  const tier = Number(entry?.standingTier);
  const value = Number(entry?.value);
  const max = Number(entry?.max);
  const normalizedTier = Number.isFinite(tier) ? tier : -1;
  const normalizedValue = Number.isFinite(value) ? value : -1;
  const normalizedMax = Number.isFinite(max) && max > 0 ? max : 1;
  return (normalizedTier * 1000000) + Math.round((normalizedValue / normalizedMax) * 100000);
}

function toDetailedReputation(r, sourceCharacter, sourceRealm) {
  const factionId = Number(r?.faction?.id);
  const standingTier = Number(r?.standing?.tier);
  const standingName = String(r?.standing?.name || standingLabelFromTier(standingTier));
  const isExalted = standingTier === 7 || standingName.toLowerCase().includes('exalted');
  return {
    id: Number.isFinite(factionId) ? factionId : null,
    name: String(r?.faction?.name || ''),
    standingTier: Number.isFinite(standingTier) ? standingTier : null,
    standingName,
    rawStanding: r?.standing || null,
    value: Number.isFinite(Number(r?.standing?.value)) ? Number(r.standing.value) : null,
    max: Number.isFinite(Number(r?.standing?.max)) ? Number(r.standing.max) : null,
    isExalted,
    sourceCharacter,
    sourceRealm
  };
}

async function fetchAccountCharacters(headers, namespace, locale) {
  const summaryUrl = `https://${BNET_REGION}.api.blizzard.com/profile/user/wow?namespace=${namespace}&locale=${locale}`;
  const response = await fetch(summaryUrl, { headers });
  if (!response.ok) {
    throw new Error(`Account profile summary failed with ${response.status}`);
  }

  const json = await response.json();
  const characters = [];

  for (const account of (json?.wow_accounts || [])) {
    for (const character of (account?.characters || [])) {
      const realm = character?.realm?.slug || slugifyRealmName(character?.realm?.name);
      const name = String(character?.name || '').toLowerCase();
      if (!realm || !name) continue;
      characters.push({
        realm,
        character: name,
        level: Number(character?.level) || null,
        id: Number(character?.id) || null
      });
    }
  }

  const unique = new Map();
  characters.forEach(entry => {
    unique.set(`${entry.realm}:${entry.character}`, entry);
  });
  return [...unique.values()];
}

async function fetchCharacterReputationDetails(realm, character, headers, namespace, locale) {
  const base = `https://${BNET_REGION}.api.blizzard.com/profile/wow/character/${encodeURIComponent(realm.toLowerCase())}/${encodeURIComponent(character.toLowerCase())}`;
  const qs = `?namespace=${namespace}&locale=${locale}`;
  const repRes = await fetch(`${base}/reputations${qs}`, { headers });
  if (!repRes.ok) {
    throw new Error(`Reputations fetch failed for ${character}-${realm} with ${repRes.status}`);
  }
  const repJson = await repRes.json();
  const reputations = Array.isArray(repJson?.reputations) ? repJson.reputations : [];
  return reputations.map(r => toDetailedReputation(r, character, realm));
}

async function aggregateAccountReputationDetails(preferredRealm, preferredCharacter, headers, namespace, locale) {
  let accountCharacters = [];
  try {
    accountCharacters = await fetchAccountCharacters(headers, namespace, locale);
  } catch (_) {
    accountCharacters = [];
  }

  const seedCharacter = {
    realm: String(preferredRealm).toLowerCase(),
    character: String(preferredCharacter).toLowerCase()
  };

  const uniqueCharacters = new Map();
  uniqueCharacters.set(`${seedCharacter.realm}:${seedCharacter.character}`, seedCharacter);
  accountCharacters.forEach(entry => {
    uniqueCharacters.set(`${entry.realm}:${entry.character}`, entry);
  });

  const scannedCharacters = [...uniqueCharacters.values()];
  const settled = await Promise.all(scannedCharacters.map(async entry => {
    try {
      const details = await fetchCharacterReputationDetails(entry.realm, entry.character, headers, namespace, locale);
      return { ok: true, entry, details };
    } catch (error) {
      return { ok: false, entry, error: error.message };
    }
  }));

  const bestByFaction = new Map();
  settled.filter(item => item.ok).forEach(item => {
    item.details.forEach(detail => {
      const key = detail.id !== null ? `id:${detail.id}` : `name:${normalizeFactionName(detail.name)}`;
      const existing = bestByFaction.get(key);
      if (!existing || reputationSortRank(detail) > reputationSortRank(existing)) {
        bestByFaction.set(key, detail);
      }
    });
  });

  return {
    scope: settled.some(item => item.ok && `${item.entry.realm}:${item.entry.character}` !== `${seedCharacter.realm}:${seedCharacter.character}`) ? 'account' : 'character',
    charactersScanned: scannedCharacters,
    failedCharacters: settled.filter(item => !item.ok).map(item => ({ ...item.entry, error: item.error })),
    details: [...bestByFaction.values()]
  };
}

function buildClassicTrackedSummary(details) {
  const byName = new Map();
  (details || []).forEach(entry => {
    const key = normalizeFactionName(entry?.name);
    if (key) byName.set(key, entry);
  });

  let total = 0;
  let exalted = 0;
  const groups = CLASSIC_REPUTATION_GROUPS.map(group => {
    let groupTotal = 0;
    let groupExalted = 0;
    group.names.forEach(name => {
      const row = byName.get(normalizeFactionName(name));
      groupTotal += 1;
      total += 1;
      if (row?.isExalted) {
        groupExalted += 1;
        exalted += 1;
      }
    });
    const pct = groupTotal ? Math.round((groupExalted / groupTotal) * 1000) / 10 : 0;
    return {
      title: group.title,
      total: groupTotal,
      exalted: groupExalted,
      pct,
      names: group.names
    };
  });

  return {
    total,
    exalted,
    pct: total ? Math.round((exalted / total) * 1000) / 10 : 0,
    groups
  };
}

// GET /api/blizzard/login  →  redirects browser to Battle.net authorize page
app.get('/api/blizzard/login', (req, res) => {
  if (!BNET_CLIENT_ID || !BNET_CLIENT_SECRET) {
    return res.status(500).send('Blizzard API credentials are missing in .env');
  }

  blizzardOAuthState = crypto.randomBytes(24).toString('hex');
  const authUrl = new URL(`https://${BNET_REGION}.battle.net/oauth/authorize`);
  authUrl.searchParams.set('client_id', BNET_CLIENT_ID);
  authUrl.searchParams.set('scope', 'wow.profile');
  authUrl.searchParams.set('redirect_uri', BNET_REDIRECT_URI);
  authUrl.searchParams.set('response_type', 'code');
  authUrl.searchParams.set('state', blizzardOAuthState);
  res.redirect(authUrl.toString());
});

// GET /api/blizzard/callback  →  exchanges code for access token, then redirects home
app.get('/api/blizzard/callback', async (req, res) => {
  const { code, state } = req.query;
  if (!code) return res.status(400).send('No authorization code provided.');
  if (!state || state !== blizzardOAuthState) {
    return res.status(400).send('Invalid OAuth state. Please retry /api/blizzard/login.');
  }

  try {
    const b64 = Buffer.from(`${BNET_CLIENT_ID}:${BNET_CLIENT_SECRET}`).toString('base64');
    const tokenRes = await fetch(`https://${BNET_REGION}.battle.net/oauth/token`, {
      method: 'POST',
      headers: {
        'Authorization': `Basic ${b64}`,
        'Content-Type': 'application/x-www-form-urlencoded'
      },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: BNET_REDIRECT_URI
      }).toString()
    });

    if (!tokenRes.ok) {
      const err = await tokenRes.text();
      return res.status(500).send(`Token exchange failed: ${err}`);
    }

    const tokenJson = await tokenRes.json();
    blizzardUserToken = tokenJson.access_token;
    blizzardOAuthState = null;
    res.redirect('/WorldofWarcraft.html?bnet=connected');
  } catch (err) {
    console.error(err);
    res.status(500).send(`OAuth error: ${err.message}`);
  }
});

// GET /api/blizzard/status  →  returns whether user is logged in
app.get('/api/blizzard/status', (req, res) => {
  res.json({ authenticated: !!blizzardUserToken });
});

// GET /api/progress/wow?realm=...&character=...  →  returns raw collection counts
app.get('/api/progress/wow', async (req, res) => {
  try {
    const { realm, character, expansion } = req.query;
    if (!realm || !character) {
      return res.status(400).json({ error: 'realm and character query params are required' });
    }
    if (realm === 'your-realm' || character === 'your-character') {
      return res.status(400).json({
        error: 'Replace placeholder values with your real realm slug and character name.',
        example: '/api/progress/wow?realm=tarren-mill&character=thrall'
      });
    }
    if (!blizzardUserToken) {
      return res.status(401).json({ error: 'Not authenticated. Visit /api/blizzard/login first.' });
    }

    const namespace = `profile-${BNET_REGION}`;
    const locale = 'en_US';
    const base = `https://${BNET_REGION}.api.blizzard.com/profile/wow/character/${encodeURIComponent(realm.toLowerCase())}/${encodeURIComponent(character.toLowerCase())}`;
    const headers = { 'Authorization': `Bearer ${blizzardUserToken}` };
    const qs = `?namespace=${namespace}&locale=${locale}`;

    const [achievRes, mountRes, petRes, toyRes, titleRes, decorRes, transmogRes] = await Promise.all([
      fetch(`${base}/achievements${qs}`, { headers }),
      fetch(`${base}/collections/mounts${qs}`, { headers }),
      fetch(`${base}/collections/pets${qs}`, { headers }),
      fetch(`${base}/collections/toys${qs}`, { headers }),
      fetch(`${base}/titles${qs}`, { headers }),
      fetch(`${base}/housing/decorations${qs}`, { headers }),
      fetch(`https://${BNET_REGION}.api.blizzard.com/profile/user/wow/collections/transmogs${qs}`, { headers })
    ]);

    const failed = [
      ['achievements', achievRes],
      ['mounts', mountRes],
      ['pets', petRes],
      ['toys', toyRes],
      ['titles', titleRes]
    ].find(([, response]) => !response.ok);

    if (failed) {
      const [name, response] = failed;
      const blizzardError = await response.text();
      return res.status(response.status).json({
        error: `Blizzard API request failed for ${name}`,
        status: response.status,
        details: blizzardError
      });
    }

    const [achievJson, mountJson, petJson, toyJson, titleJson, decorJson, transmogJson] = await Promise.all([
      achievRes.json(),
      mountRes.json(),
      petRes.json(),
      toyRes.json(),
      titleRes.json(),
      decorRes.ok ? decorRes.json() : Promise.resolve({ decorations: [] }),
      transmogRes.ok ? transmogRes.json() : Promise.resolve({})
    ]);

    const collectedTransmogAppearanceIds = collectTransmogAppearanceIds(transmogJson);

    const aggregatedReputations = await aggregateAccountReputationDetails(realm, character, headers, namespace, locale);
    const reputationDetails = aggregatedReputations.details;
    const exaltedReputations = reputationDetails.filter(r => r.isExalted);

    const accountCounts = {
      achievements: achievJson?.total_quantity ?? null,
      mounts: mountJson?.mounts?.length ?? null,
      pets: petJson?.pets?.length ?? null,
      companions: petJson?.pets?.length ?? null,
      toys: toyJson?.toys?.length ?? null,
      titles: titleJson?.titles?.length ?? null,
      reputations: exaltedReputations.length,
      decors: decorJson?.decorations?.length ?? null,
      appearances: collectedTransmogAppearanceIds.length,
      weapons: collectedTransmogAppearanceIds.length
    };

    if (expansion) {
      const expansionMap = loadExpansionMap();
      const targetMap = expansionMap[expansion];
      if (!targetMap || typeof targetMap !== 'object') {
        return res.status(400).json({
          error: `Expansion map not found for '${expansion}'.`,
          hint: 'Add this expansion to wow-expansion-map.json'
        });
      }

      const collectedIds = {
        achievements: (achievJson?.achievements || []).map(a => a?.id),
        mounts: (mountJson?.mounts || []).map(m => m?.mount?.id),
        pets: (petJson?.pets || []).map(p => p?.species?.id),
        companions: (petJson?.pets || []).map(p => p?.species?.id),
        toys: (toyJson?.toys || []).map(t => t?.toy?.id),
        titles: (titleJson?.titles || []).map(t => t?.id),
        reputations: exaltedReputations.map(r => r?.id),
        decors: (decorJson?.decorations || []).map(d => d?.id),
        appearances: collectedTransmogAppearanceIds,
        weapons: collectedTransmogAppearanceIds
      };

      // Build renown max-tier lookup and add maxed-renown IDs to collected set
      const renownMaxTiers = {};
      for (const rf of (targetMap.renownReputations || [])) {
        if (rf?.id) renownMaxTiers[rf.id] = rf.maxTier ?? 0;
      }
      const maxRenownIds = reputationDetails
        .filter(r => {
          const fid = r?.id;
          return Number.isFinite(renownMaxTiers[fid]) && (r?.standingTier ?? -1) >= renownMaxTiers[fid];
        })
        .map(r => r?.id);
      const combinedRepIds = [...new Set([...collectedIds.reputations, ...maxRenownIds])];
      const combinedMapRepIds = [
        ...(targetMap.reputations || []),
        ...(targetMap.renownReputations || []).map(rf => rf.id)
      ];

      const mappedAchievements = countMappedCollected(collectedIds.achievements, targetMap.achievements);
      const mappedMounts = countMappedCollected(collectedIds.mounts, targetMap.mounts);
      const mappedPets = countMappedCollected(collectedIds.pets, targetMap.pets);
      const mappedCompanions = countMappedCollected(collectedIds.companions, targetMap.companions);
      const mappedToys = countMappedCollected(collectedIds.toys, targetMap.toys);
      const mappedTitles = countMappedCollected(collectedIds.titles, targetMap.titles);
      const mappedReputations = countMappedCollected(combinedRepIds, combinedMapRepIds);
      const mappedDecors = countMappedCollected(collectedIds.decors, targetMap.decors);
      const mappedAppearances = countMappedCollected(collectedIds.appearances, targetMap.appearances);
      const mappedWeapons = countMappedCollected(collectedIds.weapons, targetMap.weapons);

      const classicTrackedReputations = expansion === 'Classic'
        ? buildClassicTrackedSummary(reputationDetails)
        : null;

      return res.json({
        mode: 'expansion',
        expansion,
        achievements: mappedAchievements.collected,
        mounts: mappedMounts.collected,
        pets: mappedPets.collected,
        companions: mappedCompanions.collected,
        toys: mappedToys.collected,
        titles: mappedTitles.collected,
        reputations: mappedReputations.collected,
        decors: mappedDecors.collected,
        appearances: mappedAppearances.collected,
        weapons: mappedWeapons.collected,
        mappedTotals: {
          achievements: mappedAchievements.total,
          mounts: mappedMounts.total,
          pets: mappedPets.total,
          companions: mappedCompanions.total,
          toys: mappedToys.total,
          titles: mappedTitles.total,
          reputations: mappedReputations.total,
          decors: mappedDecors.total,
          appearances: mappedAppearances.total,
          weapons: mappedWeapons.total
        },
        mappedCategories: {
          achievements: mappedAchievements.mapped,
          mounts: mappedMounts.mapped,
          pets: mappedPets.mapped,
          companions: mappedCompanions.mapped,
          toys: mappedToys.mapped,
          titles: mappedTitles.mapped,
          reputations: mappedReputations.mapped,
          decors: mappedDecors.mapped,
          appearances: mappedAppearances.mapped,
          weapons: mappedWeapons.mapped
        },
        accountFallback: accountCounts,
        reputationScope: aggregatedReputations.scope,
        reputationCharactersScanned: aggregatedReputations.charactersScanned,
        trackedReputations: classicTrackedReputations
      });
    }

    res.json({
      mode: 'account',
      achievements: accountCounts.achievements,
      mounts: accountCounts.mounts,
      pets: accountCounts.pets,
      toys: accountCounts.toys,
      titles: accountCounts.titles,
      reputations: accountCounts.reputations,
      appearances: accountCounts.appearances,
      weapons: accountCounts.weapons,
      reputationScope: aggregatedReputations.scope,
      reputationCharactersScanned: aggregatedReputations.charactersScanned
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

// GET /api/progress/wow/reputations?realm=...&character=...&expansion=...
// Returns detailed account-aware reputation standings and mapped/tracked exalted totals.
app.get('/api/progress/wow/reputations', async (req, res) => {
  try {
    const { realm, character, expansion } = req.query;
    if (!realm || !character) {
      return res.status(400).json({ error: 'realm and character query params are required' });
    }
    if (!blizzardUserToken) {
      return res.status(401).json({ error: 'Not authenticated. Visit /api/blizzard/login first.' });
    }

    const namespace = `profile-${BNET_REGION}`;
    const locale = 'en_US';
    const headers = { 'Authorization': `Bearer ${blizzardUserToken}` };
    const aggregated = await aggregateAccountReputationDetails(realm, character, headers, namespace, locale);
    const detailed = aggregated.details;

    let mappedFactionIds = [];
    if (expansion) {
      const expansionMap = loadExpansionMap();
      const targetMap = expansionMap[expansion];
      if (!targetMap || typeof targetMap !== 'object') {
        return res.status(400).json({
          error: `Expansion map not found for '${expansion}'.`,
          hint: 'Add this expansion to wow-expansion-map.json'
        });
      }

      const renownIds = Array.isArray(targetMap.renownReputations)
        ? targetMap.renownReputations.map(r => Number(r?.id)).filter(Number.isFinite)
        : [];
      mappedFactionIds = [
        ...toIdArray(targetMap.reputations),
        ...renownIds
      ];
    }

    const mappedSet = new Set(toIdArray(mappedFactionIds));
    const mappedRows = detailed.filter(r => r.id !== null && mappedSet.has(r.id));
    const mappedExalted = mappedRows.filter(r => r.isExalted).length;
    const tracked = expansion === 'Classic' ? buildClassicTrackedSummary(detailed) : null;

    res.json({
      mode: 'reputations',
      expansion: expansion || null,
      realm: String(realm).toLowerCase(),
      character: String(character).toLowerCase(),
      scope: aggregated.scope,
      charactersScanned: aggregated.charactersScanned,
      failedCharacters: aggregated.failedCharacters,
      totalReputations: detailed.length,
      reputations: detailed,
      details: detailed.map(r => ({
        ...r,
        isMapped: r.id !== null && mappedSet.has(r.id)
      })),
      mapped: {
        total: mappedSet.size,
        exalted: mappedExalted,
        ids: [...mappedSet]
      },
      tracked,
      updatedAt: new Date().toISOString()
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

// GET /api/progress/wow/debug?realm=...&character=...  →  inspect raw fields for classification
app.get('/api/progress/wow/debug', async (req, res) => {
  try {
    const { realm, character } = req.query;
    if (!realm || !character) {
      return res.status(400).json({ error: 'realm and character query params are required' });
    }
    if (!blizzardUserToken) {
      return res.status(401).json({ error: 'Not authenticated. Visit /api/blizzard/login first.' });
    }

    const namespace = `profile-${BNET_REGION}`;
    const locale = 'en_US';
    const base = `https://${BNET_REGION}.api.blizzard.com/profile/wow/character/${encodeURIComponent(realm.toLowerCase())}/${encodeURIComponent(character.toLowerCase())}`;
    const headers = { 'Authorization': `Bearer ${blizzardUserToken}` };
    const qs = `?namespace=${namespace}&locale=${locale}`;

    const [mountRes, petRes, toyRes, titleRes, repRes, transmogRes] = await Promise.all([
      fetch(`${base}/collections/mounts${qs}`, { headers }),
      fetch(`${base}/collections/pets${qs}`, { headers }),
      fetch(`${base}/collections/toys${qs}`, { headers }),
      fetch(`${base}/titles${qs}`, { headers }),
      fetch(`${base}/reputations${qs}`, { headers }),
      fetch(`https://${BNET_REGION}.api.blizzard.com/profile/user/wow/collections/transmogs${qs}`, { headers })
    ]);

    const [mountJson, petJson, toyJson, titleJson, repJson, transmogJson] = await Promise.all([
      mountRes.ok ? mountRes.json() : null,
      petRes.ok ? petRes.json() : null,
      toyRes.ok ? toyRes.json() : null,
      titleRes.ok ? titleRes.json() : null,
      repRes.ok ? repRes.json() : null,
      transmogRes.ok ? transmogRes.json() : null
    ]);

    const transmogAppearanceIds = collectTransmogAppearanceIds(transmogJson || {});

    // Expose raw transmog sub-structure for ID type analysis
    const appearanceSets = transmogJson?.appearance_sets ?? [];
    const slots = transmogJson?.slots ?? [];
    const rawSlotSample = slots.slice(0, 3).map(s => ({
      slot: s?.slot,
      appearanceCount: Array.isArray(s?.appearances) ? s.appearances.length : 0,
      firstAppearance: s?.appearances?.[0] ?? null
    }));

    res.json({
      sample: {
        mount: mountJson?.mounts?.[0] ?? null,
        pet: petJson?.pets?.[0] ?? null,
        toy: toyJson?.toys?.[0] ?? null,
        title: titleJson?.titles?.[0] ?? null,
        reputation: repJson?.reputations?.[0] ?? null,
        transmogKeySample: transmogJson ? Object.keys(transmogJson).slice(0, 12) : null,
        appearanceSetSample: appearanceSets.slice(0, 2),
        slotSample: rawSlotSample,
        collectedIdSample: transmogAppearanceIds.slice(0, 20)
      },
      counts: {
        mounts: mountJson?.mounts?.length ?? 0,
        pets: petJson?.pets?.length ?? 0,
        toys: toyJson?.toys?.length ?? 0,
        titles: titleJson?.titles?.length ?? 0,
        reputations: repJson?.reputations?.length ?? 0,
        transmogKeys: transmogJson ? Object.keys(transmogJson).length : 0,
        appearanceSets: appearanceSets.length,
        slots: slots.length,
        transmogAppearanceIds: transmogAppearanceIds.length
      }
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

app.listen(port, () => console.log(`Server running on http://localhost:${port}`));
