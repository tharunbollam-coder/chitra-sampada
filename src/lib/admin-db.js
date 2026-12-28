// src/lib/admin-db.js
// Server-side SQLite / D1 data mutations using parameterized queries.

import { getDatabase, invalidateAnimeCache, invalidateBlogCache, invalidateVibesCache } from './d1.js';
import { calculateFillerPercentage, FILLER_CATEGORY, getStoredEpisodeCount, summarizeFillerCounts, validateEpisodeString } from './filler-utils.js';
import { parseAnimeSectionVisibility } from './anime-tabs.js';
import { sanitizeSlug, getSlugValidationError, RESERVED_ANIME_SLUGS, RESERVED_ANIME_SLUG_MESSAGE } from './slug-validator.js';

/**
 * Fetch an anime entry by ID along with all its related normalized records.
 * @param {string} idOrSlug
 * @param {any} [contextOrLocals]
 */
export async function getAnimeById(idOrSlug, contextOrLocals = null) {
  if (!idOrSlug) return null;
  const db = await getDatabase(contextOrLocals);

  const animeRow = await db.queryOne(`SELECT * FROM anime WHERE id = ? OR slug = ?`, idOrSlug, idOrSlug);
  if (!animeRow) return null;

  const actualId = animeRow.id;

  const [
    aliasesRes,
    genresRes,
    vibesRes,
    fillerRes,
    charsRes,
    mediaRes,
    recsRes,
    streamingRes,
    franchiseRes
  ] = await Promise.allSettled([
    db.query(`SELECT alias FROM anime_aliases WHERE anime_id = ?`, actualId),
    db.query(`SELECT genre FROM anime_genres WHERE anime_id = ?`, actualId),
    db.query(`SELECT vibe_id FROM anime_vibes WHERE anime_id = ?`, actualId),
    db.query(`SELECT * FROM anime_filler_ranges WHERE anime_id = ?`, actualId),
    db.query(`SELECT id, rank, name, category, role, commentary FROM anime_characters WHERE anime_id = ? ORDER BY rank ASC`, actualId),
    db.query(`SELECT id, section, title, badge, link_slug as linkSlug, editorial_note as editorialNote, item_order as itemOrder FROM anime_related_media WHERE anime_id = ? ORDER BY item_order ASC, id ASC`, actualId),
    db.query(`SELECT id, target_anime_id as targetAnimeId, category_badge as categoryBadge, editorial_note as editorialNote, item_order as itemOrder FROM anime_recommendations WHERE anime_id = ? ORDER BY item_order ASC, id ASC`, actualId),
    db.query(`SELECT id, platform_name as platformName, stream_url as streamUrl, logo_url as logoUrl, note, display_order as displayOrder, is_active as isActive FROM anime_streaming_platforms WHERE anime_id = ? ORDER BY display_order ASC, id ASC`, actualId),
    animeRow.franchise_id ? db.queryOne(`SELECT id, name, watch_order_note FROM franchises WHERE id = ?`, animeRow.franchise_id) : Promise.resolve(null)
  ]);

  const aliases = aliasesRes.status === 'fulfilled' && Array.isArray(aliasesRes.value) ? aliasesRes.value.map(r => r.alias) : [];
  const genres = genresRes.status === 'fulfilled' && Array.isArray(genresRes.value) ? genresRes.value.map(r => r.genre) : [];
  const vibes = vibesRes.status === 'fulfilled' && Array.isArray(vibesRes.value) ? vibesRes.value.map(r => r.vibe_id) : [];
  const fillerRows = fillerRes.status === 'fulfilled' && Array.isArray(fillerRes.value) ? fillerRes.value : [];
  const characters = charsRes.status === 'fulfilled' && Array.isArray(charsRes.value) ? charsRes.value : [];
  const relatedMedia = mediaRes.status === 'fulfilled' && Array.isArray(mediaRes.value) ? mediaRes.value : [];
  const recommendations = recsRes.status === 'fulfilled' && Array.isArray(recsRes.value) ? recsRes.value : [];
  const streamingPlatforms = streamingRes.status === 'fulfilled' && Array.isArray(streamingRes.value) ? streamingRes.value : [];
  const franchiseRow = franchiseRes.status === 'fulfilled' ? franchiseRes.value : null;
  const franchiseWatchOrderNote = franchiseRow?.watch_order_note || null;

  const getEp = (t) => {
    const row = fillerRows.find(r => r.type === t);
    return row?.episodes || row?.range || '';
  };
  const getCount = (t) => {
    const row = fillerRows.find(r => r.type === t);
    if (!row) return 0;
    const storedCount = typeof row.episode_count === 'number' ? row.episode_count : row.episodeCount;
    return getStoredEpisodeCount(row.episodes || row.range || '', storedCount);
  };

  const fillerBreakdown = {
    mangaCanon: getEp(FILLER_CATEGORY.mangaCanon),
    animeCanon: getEp(FILLER_CATEGORY.animeCanon),
    mixedCanon: getEp(FILLER_CATEGORY.mixedCanon),
    filler: getEp(FILLER_CATEGORY.filler)
  };

  const countManga = getCount(FILLER_CATEGORY.mangaCanon);
  const countAnime = getCount(FILLER_CATEGORY.animeCanon);
  const countMixed = getCount(FILLER_CATEGORY.mixedCanon);
  const countFiller = getCount(FILLER_CATEGORY.filler);
  const { totalEpisodes: totalBreakdownEpisodes, canonEpisodes: canonBreakdownEpisodes } =
    summarizeFillerCounts(countManga, countAnime, countMixed, countFiller);
  const calculatedFillerPercentage = calculateFillerPercentage(countFiller, totalBreakdownEpisodes, {
    fallback: animeRow.filler_percentage || 0
  });
  const effectiveEpisodes = totalBreakdownEpisodes > 0 ? totalBreakdownEpisodes : animeRow.episodes;

  const reviewText = animeRow.review_paragraphs || '';
  const powerText = animeRow.power_system_paragraphs || '';
  const lessonTakeaway = animeRow.lesson_takeaway || '';
  const goodToKnow = animeRow.good_to_know || '';

  const sectionVisibility = parseAnimeSectionVisibility(animeRow.section_visibility);

  return {
    id: animeRow.id,
    slug: animeRow.slug,
    title: animeRow.title,
    originalTitle: animeRow.original_title || '',
    year: animeRow.year,
    type: animeRow.type || 'series',
    runtime: (animeRow.runtime !== null && animeRow.runtime !== undefined && animeRow.runtime !== '') ? Number(animeRow.runtime) : null,
    movieCanonType: animeRow.movie_canon_type || null,
    episodes: effectiveEpisodes,
    status: animeRow.status,
    personalRating: animeRow.personal_rating !== null ? animeRow.personal_rating : '',
    ageRating: (animeRow.age_rating !== null && animeRow.age_rating !== undefined && animeRow.age_rating !== '') ? Number(animeRow.age_rating) : null,
    poster: animeRow.poster || '',
    backdrop: animeRow.backdrop || '',
    addedDate: animeRow.added_date || '',
    lastUpdated: animeRow.last_updated || '',
    honestyStatus: animeRow.honesty_status,
    fillerPercentage: calculatedFillerPercentage,
    trending: Boolean(animeRow.trending),
    communitySuggested: Boolean(animeRow.community_suggested),
    synopsis: animeRow.synopsis || '',
    franchiseId: animeRow.franchise_id || '',
    franchiseName: franchiseRow?.name || null,
    franchiseWatchOrderNote,
    franchiseStepOrder: animeRow.franchise_step_order || '',
    watchOrderNote: animeRow.watch_order_note || '',
    fillerNote: animeRow.filler_note || '',
    characterRelatedPostSlug: animeRow.character_related_post_slug || '',
    sectionVisibility,
    aliases,
    genres,
    vibes,
    review_paragraphs: reviewText,
    power_system_paragraphs: powerText,
    lesson_takeaway: lessonTakeaway,
    what_i_learned_paragraphs: lessonTakeaway,
    goodToKnow,
    good_to_know: goodToKnow,
    review: {
      heading: animeRow.review_heading || '',
      paragraphs: reviewText,
      text: reviewText,
      type: (animeRow.review_type === 'quick' || animeRow.review_type === 'quick_take') ? 'quick' : 'full',
      spoilerLevel: animeRow.review_spoiler_level || 'none'
    },
    lessons: {
      takeaway: lessonTakeaway,
      paragraphs: lessonTakeaway,
      text: lessonTakeaway
    },
    source: {
      title: animeRow.source_title || '',
      originalTitle: animeRow.source_original_title || '',
      author: animeRow.source_author || '',
      type: animeRow.source_type || 'Manga',
      volumes: animeRow.source_volumes || '',
      publicationStatus: animeRow.source_publication_status || 'Ongoing',
      adaptationStatus: animeRow.source_adaptation_status || '',
      coverage: animeRow.source_coverage || '',
      notes: animeRow.source_notes || ''
    },
    powerSystem: {
      name: animeRow.power_system_name || '',
      paragraphs: powerText,
      text: powerText
    },
    fillerBreakdown: {
      ...fillerBreakdown,
      totalEpisodes: totalBreakdownEpisodes,
      canonEpisodes: canonBreakdownEpisodes,
      fillerPercentage: calculatedFillerPercentage,
      counts: {
        mangaCanon: countManga,
        animeCanon: countAnime,
        mixedCanon: countMixed,
        filler: countFiller
      }
    },
    fillerRows,
    characters,
    universe: relatedMedia,
    recommendations,
    streamingPlatforms
  };
}

export class AnimeSlugValidationError extends Error {
  constructor(message, responseMessage = message) {
    super(message);
    this.responseMessage = responseMessage;
  }
}

/** Save core anime fields + aliases, genres, vibes. */
/**
 * Normalize media format values to 'series', 'movie', or 'special'.
 * @param {unknown} type
 * @param {'series' | 'movie' | 'special'} [fallback]
 */
export function normalizeMediaFormat(type, fallback = 'series') {
  if (type === undefined || type === null || String(type).trim() === '') {
    return fallback;
  }
  const normalized = String(type).trim().toLowerCase();
  if (normalized === 'movie' || normalized === 'film') return 'movie';
  if (normalized === 'special' || normalized === 'tv special') return 'special';
  if (normalized === 'series' || normalized === 'tv series' || normalized === 'tv') return 'series';
  return fallback;
}

export async function saveAnimeCore(data, contextOrLocals = null) {
  const db = await getDatabase(contextOrLocals);
  const {
    id,
    slug,
    title,
    originalTitle = '',
    year,
    episodes,
    type = 'series',
    runtime = null,
    movieCanonType = null,
    status = undefined,
    honestyStatus = 'watched',
    personalRating = null,
    ageRating,
    communitySuggested,
    poster = '',
    backdrop = '',
    addedDate = '',
    lastUpdated = '',
    trending = 0,
    fillerPercentage = 0,
    synopsis = '',
    aliases = [],
    genres = [],
    vibes = []
  } = data;

  const cleanId = sanitizeSlug(id);
  const cleanSlug = sanitizeSlug(slug);
  const cleanTitle = String(title || '').trim();

  if (!cleanId || !cleanSlug || !cleanTitle) {
    throw new Error('ID, Slug, and Title are required.');
  }

  const idError = getSlugValidationError(cleanId, 'Internal ID');
  if (idError) throw new Error(idError);

  const slugError = getSlugValidationError(cleanSlug, 'URL Slug');
  if (slugError) throw new Error(slugError);

  // Slug uniqueness check against all other anime
  const slugConflict = await db.queryOne(
    `SELECT id, title FROM anime WHERE slug = ? AND id != ?`,
    cleanSlug,
    cleanId
  );
  if (slugConflict) {
    throw new AnimeSlugValidationError(
      `The slug "${cleanSlug}" is already in use by anime "${slugConflict.title}".`,
      `Slug "${cleanSlug}" is already used by anime "${slugConflict.title || slugConflict.id}"`
    );
  }

  const existing = await db.queryOne(`SELECT * FROM anime WHERE id = ?`, cleanId);
  if (RESERVED_ANIME_SLUGS.has(cleanSlug) && existing?.slug !== cleanSlug) {
    throw new AnimeSlugValidationError(RESERVED_ANIME_SLUG_MESSAGE);
  }

  const existingType = existing?.type ? normalizeMediaFormat(existing.type, 'series') : 'series';
  const finalType = normalizeMediaFormat(type, existingType);
  const finalRuntime = (finalType === 'movie' || finalType === 'special')
    ? ((runtime !== undefined && runtime !== null && runtime !== '') ? Number(runtime) : (existing?.runtime ?? null))
    : null;
  const finalMovieCanonType = finalType === 'movie'
    ? (movieCanonType !== undefined && movieCanonType !== null ? String(movieCanonType).trim() : (existing?.movie_canon_type ?? null))
    : null;

  const parsedRating = personalRating !== '' && personalRating !== null && personalRating !== undefined
    ? Number(personalRating)
    : (existing?.personal_rating ?? null);
  const parsedAgeRating = (ageRating !== undefined && ageRating !== null && ageRating !== '')
    ? parseInt(ageRating, 10)
    : (existing?.age_rating ?? null);
  const parsedYear = Number(year) || (existing?.year ?? 0);
  let parsedEpisodes = (episodes !== undefined && episodes !== null && episodes !== '')
    ? Number(episodes)
    : (Number(existing?.episodes) || 0);
  if (finalType === 'movie' && (!parsedEpisodes || parsedEpisodes < 1)) {
    parsedEpisodes = 1;
  }
  const parsedTrending = trending ? 1 : (existing?.trending ? 1 : 0);
  const parsedCommunitySuggested = communitySuggested !== undefined && communitySuggested !== null
    ? (communitySuggested ? 1 : 0)
    : (existing?.community_suggested ? 1 : 0);
  const parsedFiller = (fillerPercentage !== undefined && fillerPercentage !== null && fillerPercentage !== '')
    ? (Number(fillerPercentage) || 0)
    : (Number(existing?.filler_percentage) || 0);

  const finalOriginalTitle = originalTitle !== undefined ? String(originalTitle) : (existing?.original_title ?? '');
  let finalStatus = '';
  if (status !== undefined) {
    const s = String(status || '').trim();
    finalStatus = (s === '' || s.toLowerCase() === 'not specified') ? '' : s;
  } else {
    finalStatus = existing?.status ?? '';
  }
  const finalPoster = poster !== undefined ? String(poster) : (existing?.poster ?? '');
  const finalBackdrop = backdrop !== undefined ? String(backdrop) : (existing?.backdrop ?? '');
  const finalAddedDate = addedDate || existing?.added_date || new Date().toISOString().split('T')[0];
  const finalLastUpdated = lastUpdated || new Date().toISOString().split('T')[0];
  let cleanHonestyStatus = (honestyStatus || existing?.honesty_status || 'watched').trim().toLowerCase();
  if (cleanHonestyStatus === 'plan_to_watch') cleanHonestyStatus = 'watchlist';
  if (cleanHonestyStatus === 'dropped') cleanHonestyStatus = 'reference';
  if (!['watched', 'watchlist', 'reference'].includes(cleanHonestyStatus)) {
    cleanHonestyStatus = 'watched';
  }
  const finalHonestyStatus = cleanHonestyStatus;
  const finalSynopsis = synopsis !== undefined ? String(synopsis) : (existing?.synopsis ?? '');

  if (existing) {
    await db.run(`
      UPDATE anime SET
        slug = ?, title = ?, original_title = ?, year = ?, episodes = ?,
        type = ?, runtime = ?, movie_canon_type = ?,
        status = ?, personal_rating = ?, age_rating = ?, poster = ?, backdrop = ?,
        added_date = ?, last_updated = ?, honesty_status = ?,
        filler_percentage = ?, trending = ?, synopsis = ?, community_suggested = ?
      WHERE id = ?
    `,
      cleanSlug, cleanTitle, finalOriginalTitle, parsedYear, parsedEpisodes,
      finalType, finalRuntime, finalMovieCanonType,
      finalStatus, parsedRating, parsedAgeRating, finalPoster, finalBackdrop,
      finalAddedDate, finalLastUpdated, finalHonestyStatus,
      parsedFiller, parsedTrending, finalSynopsis, parsedCommunitySuggested,
      cleanId
    );
  } else {
    await db.run(`
      INSERT INTO anime (
        id, slug, title, original_title, year, episodes,
        type, runtime, movie_canon_type,
        status, personal_rating, age_rating, poster, backdrop,
        added_date, last_updated, honesty_status,
        filler_percentage, trending, synopsis, community_suggested
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `,
      cleanId, cleanSlug, cleanTitle, finalOriginalTitle, parsedYear, parsedEpisodes,
      finalType, finalRuntime, finalMovieCanonType,
      finalStatus, parsedRating, parsedAgeRating, finalPoster, finalBackdrop,
      finalAddedDate, finalLastUpdated, finalHonestyStatus,
      parsedFiller, parsedTrending, finalSynopsis, parsedCommunitySuggested
    );
  }

  // Sync aliases
  await db.run(`DELETE FROM anime_aliases WHERE anime_id = ?`, cleanId);
  for (const a of aliases) {
    const trimmed = String(a).trim();
    if (trimmed) await db.run(`INSERT INTO anime_aliases (anime_id, alias) VALUES (?, ?)`, cleanId, trimmed);
  }

  // Sync genres
  await db.run(`DELETE FROM anime_genres WHERE anime_id = ?`, cleanId);
  for (const g of genres) {
    const trimmed = String(g).trim();
    if (trimmed) await db.run(`INSERT INTO anime_genres (anime_id, genre) VALUES (?, ?)`, cleanId, trimmed);
  }

  // Sync vibes
  await db.run(`DELETE FROM anime_vibes WHERE anime_id = ?`, cleanId);
  for (const v of vibes) {
    const trimmed = String(v).trim();
    if (trimmed) await db.run(`INSERT INTO anime_vibes (anime_id, vibe_id) VALUES (?, ?)`, cleanId, trimmed);
  }

  invalidateAnimeCache(contextOrLocals);
  return { success: true, id: cleanId, slug: cleanSlug };
}

/**
 * Save section visibility flags (Show/Hide on public page).
 */
export async function saveAnimeVisibility(animeId, visibility = {}, contextOrLocals = null) {
  const db = await getDatabase(contextOrLocals);
  const existing = await db.queryOne('SELECT section_visibility FROM anime WHERE id = ?', animeId);
  if (!existing) throw new Error('Anime not found');

  let currentVis = {
    review: true,
    lessons: true,
    goodToKnow: true,
    watchOrder: true,
    fillerList: true,
    characters: true,
    source: true,
    powerSystem: true,
    universe: true,
    recommendations: true,
    streaming: true
  };

  if (existing.section_visibility) {
    try {
      currentVis = { ...currentVis, ...JSON.parse(existing.section_visibility) };
    } catch {}
  }

  const merged = { ...currentVis, ...visibility };
  await db.run(`
    UPDATE anime 
    SET section_visibility = ?, last_updated = date('now') 
    WHERE id = ?
  `, JSON.stringify(merged), animeId);

  invalidateAnimeCache(contextOrLocals);
  return { success: true, visibility: merged };
}

/**
 * Universal save: Persist all anime sections and visibility settings simultaneously.
 * @param {any} payload
 * @param {any} [contextOrLocals]
 */
export async function saveAllAnime(payload, contextOrLocals = null) {
  let animeId = payload.core?.id || payload.animeId;
  if (!animeId) {
    throw new Error('Anime ID is required');
  }

  // 1. Core Information
  if (payload.core) {
    const res = await saveAnimeCore(payload.core, contextOrLocals);
    if (res?.id) animeId = res.id;
  }

  // 2. Personal Take / Review
  if (payload.review) {
    await saveAnimeReview(animeId, payload.review, contextOrLocals);
  }

  // 3. What I Learned / Reflection
  if (payload.lessons) {
    await saveAnimeLessons(animeId, payload.lessons, contextOrLocals);
  }

  // 4. Good to Know (Quick Viewer Notes)
  if (payload.goodToKnow !== undefined) {
    const gtkData = typeof payload.goodToKnow === 'string'
      ? { good_to_know: payload.goodToKnow }
      : payload.goodToKnow;
    await saveAnimeGoodToKnow(animeId, gtkData, contextOrLocals);
  }

  // 4. Watch Order Placement
  if (payload.watchOrder) {
    await saveAnimeWatchOrderLink(animeId, {
      franchiseId: payload.watchOrder.franchiseId,
      franchiseStepOrder: payload.watchOrder.franchiseStepOrder,
      watchOrderNote: payload.watchOrder.watchOrderNote
    }, contextOrLocals);
  }

  // 5. Filler & Canon Episode Breakdown
  let fillerResult = null;
  if (payload.filler) {
    fillerResult = await saveAnimeFillerList(animeId, payload.filler, contextOrLocals);
  }

  // 6. Key Characters
  if (payload.characters) {
    const charsData = Array.isArray(payload.characters) ? payload.characters : (payload.characters.characters || []);
    const relSlug = payload.characters?.relatedPostSlug ?? payload.characters?.characterRelatedPostSlug ?? payload.characterRelatedPostSlug;
    await saveAnimeCharacters(animeId, charsData, relSlug, contextOrLocals);
  }

  // 7. Source Material Guidance
  if (payload.source) {
    await saveAnimeSource(animeId, payload.source, contextOrLocals);
  }

  // 8. Power System / Lore Mechanics
  if (payload.powerSystem) {
    await saveAnimePowerSystem(animeId, payload.powerSystem, contextOrLocals);
  }

  // 9. Related & Universe Media
  if (payload.universe) {
    await saveAnimeRelatedMedia(animeId, payload.universe, contextOrLocals);
  }

  // 10. Shows Like This Recommendations
  if (payload.recommendations) {
    await saveAnimeRecommendations(animeId, payload.recommendations, contextOrLocals);
  }

  // 11. Streaming Platforms / Where to Watch
  if (payload.streaming) {
    const platformsData = Array.isArray(payload.streaming) ? payload.streaming : (payload.streaming.platforms || []);
    await saveAnimeStreamingPlatforms(animeId, platformsData, contextOrLocals);
  }

  // 12. Visibility Toggles
  if (payload.visibility) {
    const finalVis = { ...payload.visibility };
    const hasFillerNote = Boolean(payload.filler?.fillerNote && String(payload.filler.fillerNote).trim().length > 0);
    if (payload.core?.type === 'movie' && !hasFillerNote && finalVis.fillerList !== true) {
      finalVis.fillerList = false;
    }
    await saveAnimeVisibility(animeId, finalVis, contextOrLocals);
  }

  invalidateAnimeCache(contextOrLocals);
  return {
    success: true,
    animeId,
    fillerResult
  };
}

/**
 * Save My Take / Review section.
 * Saves trimmed raw text string directly to review_paragraphs without JSON wrapping.
 * @param {string} animeId
 * @param {any} [reviewData]
 * @param {any} [contextOrLocals]
 */
export async function saveAnimeReview(animeId, { heading = '', paragraphs = '', text = '', review_paragraphs = '', type = 'full', spoilerLevel = 'none' } = {}, contextOrLocals = null) {
  const db = await getDatabase(contextOrLocals);
  const rawInput = review_paragraphs || paragraphs || text || '';
  const reviewContent = typeof rawInput === 'string' ? (rawInput.trim() || null) : (rawInput ? String(rawInput).trim() : null);
  const cleanType = (type === 'quick' || type === 'quick_take') ? 'quick' : 'full';
  const cleanSpoilerLevel = ['none', 'light', 'major'].includes(spoilerLevel) ? spoilerLevel : 'none';

  try {
    await db.run(`
      UPDATE anime 
      SET review_heading = ?, review_paragraphs = ?, review_type = ?, review_spoiler_level = ?, last_updated = CURRENT_TIMESTAMP 
      WHERE id = ?
    `, heading.trim() || null, reviewContent, cleanType, cleanSpoilerLevel, animeId);
  } catch (err) {
    try {
      await db.run(`
        UPDATE anime 
        SET review_heading = ?, review_paragraphs = ?, review_type = ?, last_updated = CURRENT_TIMESTAMP 
        WHERE id = ?
      `, heading.trim() || null, reviewContent, cleanType, animeId);
    } catch {
      await db.run(`
        UPDATE anime 
        SET review_heading = ?, review_paragraphs = ?, last_updated = CURRENT_TIMESTAMP 
        WHERE id = ?
      `, heading.trim() || null, reviewContent, animeId);
    }
  }

  invalidateAnimeCache(contextOrLocals);
  return { success: true };
}

/**
 * Save What I Learned / Reflection section.
 * Saves trimmed raw text string directly to lesson_takeaway without JSON wrapping.
 * @param {string} animeId
 * @param {any} [lessonData]
 * @param {any} [contextOrLocals]
 */
export async function saveAnimeLessons(animeId, { takeaway = '', paragraphs = '', text = '', what_i_learned_paragraphs = '', lesson_takeaway = '' } = {}, contextOrLocals = null) {
  const db = await getDatabase(contextOrLocals);
  const rawInput = what_i_learned_paragraphs || lesson_takeaway || takeaway || text || paragraphs || '';
  const lessonContent = typeof rawInput === 'string' ? (rawInput.trim() || null) : (rawInput ? String(rawInput).trim() : null);

  await db.run(`
    UPDATE anime 
    SET lesson_takeaway = ?, last_updated = date('now') 
    WHERE id = ?
  `, lessonContent, animeId);

  invalidateAnimeCache(contextOrLocals);
  return { success: true };
}

/**
 * Save Good to Know (Quick Viewer Notes) section.
 * Saves trimmed plain text directly to good_to_know without JSON wrapping.
 * @param {string} animeId
 * @param {any} [noteData]
 * @param {any} [contextOrLocals]
 */
export async function saveAnimeGoodToKnow(animeId, { goodToKnow = '', good_to_know = '', text = '' } = {}, contextOrLocals = null) {
  const db = await getDatabase(contextOrLocals);
  const rawInput = good_to_know !== '' ? good_to_know : (goodToKnow !== '' ? goodToKnow : text);
  const content = typeof rawInput === 'string' ? (rawInput.trim() || null) : (rawInput ? String(rawInput).trim() : null);

  await db.run(`
    UPDATE anime 
    SET good_to_know = ?, last_updated = date('now') 
    WHERE id = ?
  `, content, animeId);

  invalidateAnimeCache(contextOrLocals);
  return { success: true };
}

/**
 * Save Watch Order & Franchise Placement for anime.
 * @param {string} animeId
 * @param {any} [watchOrderData]
 * @param {any} [contextOrLocals]
 */
export async function saveAnimeWatchOrderLink(animeId, { franchiseId, franchiseStepOrder, watchOrderNote = null } = {}, contextOrLocals = null) {
  const db = await getDatabase(contextOrLocals);
  const cleanNote = watchOrderNote !== undefined ? (watchOrderNote ? String(watchOrderNote).trim() : null) : undefined;

  // If franchiseId is explicitly passed (e.g. from tests or franchise operations), update it.
  // Otherwise, preserve the existing franchise membership managed by the Franchise Editor.
  if (franchiseId !== undefined) {
    const cleanFranchiseId = franchiseId ? String(franchiseId).trim() : null;
    const cleanStep = franchiseStepOrder ? Number(franchiseStepOrder) : null;
    if (cleanNote !== undefined) {
      await db.run(`
        UPDATE anime 
        SET franchise_id = ?, franchise_step_order = ?, watch_order_note = ?, last_updated = CURRENT_TIMESTAMP 
        WHERE id = ?
      `, cleanFranchiseId, cleanStep, cleanNote, animeId);
    } else {
      await db.run(`
        UPDATE anime 
        SET franchise_id = ?, franchise_step_order = ?, last_updated = CURRENT_TIMESTAMP 
        WHERE id = ?
      `, cleanFranchiseId, cleanStep, animeId);
    }
  } else if (cleanNote !== undefined) {
    await db.run(`
      UPDATE anime 
      SET watch_order_note = ?, last_updated = CURRENT_TIMESTAMP 
      WHERE id = ?
    `, cleanNote, animeId);
  }

  invalidateAnimeCache(contextOrLocals);
  return { success: true };
}

/**
 * Save Filler & Canon Breakdown and recalculate filler_percentage.
 * Accepts { mangaCanon, animeCanon, mixedCanon, filler, fillerNote }.
 * @param {string} animeId
 * @param {any} [breakdown]
 * @param {any} [contextOrLocals]
 */
export async function saveAnimeFillerList(animeId, breakdown = {}, contextOrLocals = null) {
  const db = await getDatabase(contextOrLocals);
  const anime = await db.queryOne(`SELECT episodes FROM anime WHERE id = ?`, animeId);
  if (!anime) throw new Error('Anime not found.');

  const {
    mangaCanon = '',
    animeCanon = '',
    mixedCanon = '',
    filler = '',
    fillerNote = undefined
  } = breakdown;

  const valManga = validateEpisodeString(mangaCanon);
  if (!valManga.valid) throw new Error(`[Manga Canon] ${valManga.error}`);

  const valAnime = validateEpisodeString(animeCanon);
  if (!valAnime.valid) throw new Error(`[Anime Canon] ${valAnime.error}`);

  const valMixed = validateEpisodeString(mixedCanon);
  if (!valMixed.valid) throw new Error(`[Mixed Canon/Filler] ${valMixed.error}`);

  const valFiller = validateEpisodeString(filler);
  if (!valFiller.valid) throw new Error(`[Filler] ${valFiller.error}`);

  await db.run(`DELETE FROM anime_filler_ranges WHERE anime_id = ?`, animeId);

  if (valManga.normalized) {
    await db.run(`
      INSERT INTO anime_filler_ranges (anime_id, type, episodes, episode_count) 
      VALUES (?, ?, ?, ?)
    `, animeId, 'Manga Canon', valManga.normalized, valManga.count);
  }
  if (valAnime.normalized) {
    await db.run(`
      INSERT INTO anime_filler_ranges (anime_id, type, episodes, episode_count) 
      VALUES (?, ?, ?, ?)
    `, animeId, 'Anime Canon', valAnime.normalized, valAnime.count);
  }
  if (valMixed.normalized) {
    await db.run(`
      INSERT INTO anime_filler_ranges (anime_id, type, episodes, episode_count) 
      VALUES (?, ?, ?, ?)
    `, animeId, 'Mixed Canon/Filler', valMixed.normalized, valMixed.count);
  }
  if (valFiller.normalized) {
    await db.run(`
      INSERT INTO anime_filler_ranges (anime_id, type, episodes, episode_count) 
      VALUES (?, ?, ?, ?)
    `, animeId, 'Filler', valFiller.normalized, valFiller.count);
  }

  // Auto-calculate filler percentage from sum of all 4 categories
  const { totalEpisodes, canonEpisodes } = summarizeFillerCounts(valManga.count, valAnime.count, valMixed.count, valFiller.count);
  const calculatedPercentage = calculateFillerPercentage(valFiller.count, totalEpisodes, { capAt100: true });

  const cleanFillerNote = fillerNote !== undefined ? (fillerNote ? String(fillerNote).trim() : null) : undefined;

  if (cleanFillerNote !== undefined) {
    if (!anime.episodes && totalEpisodes > 0) {
      await db.run(`
        UPDATE anime 
        SET filler_percentage = ?, episodes = ?, filler_note = ?, last_updated = CURRENT_TIMESTAMP 
        WHERE id = ?
      `, calculatedPercentage, totalEpisodes, cleanFillerNote, animeId);
    } else {
      await db.run(`
        UPDATE anime 
        SET filler_percentage = ?, filler_note = ?, last_updated = CURRENT_TIMESTAMP 
        WHERE id = ?
      `, calculatedPercentage, cleanFillerNote, animeId);
    }
  } else {
    if (!anime.episodes && totalEpisodes > 0) {
      await db.run(`
        UPDATE anime 
        SET filler_percentage = ?, episodes = ?, last_updated = CURRENT_TIMESTAMP 
        WHERE id = ?
      `, calculatedPercentage, totalEpisodes, animeId);
    } else {
      await db.run(`
        UPDATE anime 
        SET filler_percentage = ?, last_updated = CURRENT_TIMESTAMP 
        WHERE id = ?
      `, calculatedPercentage, animeId);
    }
  }

  invalidateAnimeCache(contextOrLocals);
  return {
    success: true,
    totalEpisodes,
    canonEpisodes,
    fillerPercentage: calculatedPercentage,
    counts: {
      mangaCanon: valManga.count,
      animeCanon: valAnime.count,
      mixedCanon: valMixed.count,
      filler: valFiller.count
    }
  };
}

/**
 * Save Key Characters.
 * @param {string} animeId
 * @param {any} [characters]
 * @param {any} [relatedPostSlug]
 * @param {any} [contextOrLocals]
 */
export async function saveAnimeCharacters(animeId, characters = [], relatedPostSlug = undefined, contextOrLocals = null) {
  const db = await getDatabase(contextOrLocals);
  let charList = characters;
  let relPost = relatedPostSlug;

  if (!Array.isArray(characters) && characters && typeof characters === 'object') {
    charList = characters.characters || [];
    relPost = characters.relatedPostSlug !== undefined ? characters.relatedPostSlug : characters.characterRelatedPostSlug;
  }

  // Deduplicate incoming list by normalized character name
  const seenNames = new Set();
  const dedupedList = [];
  for (const char of charList) {
    const name = String(char?.name || '').trim();
    if (!name) continue;
    const lowerName = name.toLowerCase();
    if (seenNames.has(lowerName)) continue;
    seenNames.add(lowerName);
    dedupedList.push({
      name,
      category: String(char?.category || 'Supporting').trim(),
      role: char?.role ? String(char.role).trim() : null,
      commentary: char?.commentary ? String(char.commentary).trim() : null
    });
  }

  await db.run(`DELETE FROM anime_characters WHERE anime_id = ?`, animeId);

  for (let index = 0; index < dedupedList.length; index++) {
    const char = dedupedList[index];
    const rank = index + 1;
    await db.run(`
      INSERT INTO anime_characters (anime_id, rank, name, category, role, commentary) 
      VALUES (?, ?, ?, ?, ?, ?)
    `, animeId, rank, char.name, char.category, char.role, char.commentary);
  }

  const cleanPostSlug = relPost !== undefined ? (relPost ? String(relPost).trim() : null) : undefined;
  if (cleanPostSlug !== undefined) {
    await db.run(`UPDATE anime SET character_related_post_slug = ?, last_updated = CURRENT_TIMESTAMP WHERE id = ?`, cleanPostSlug, animeId);
  } else {
    await db.run(`UPDATE anime SET last_updated = CURRENT_TIMESTAMP WHERE id = ?`, animeId);
  }

  invalidateAnimeCache(contextOrLocals);
  return { success: true };
}

/**
 * Save Manga & Light Novel Source Guidance.
 * @param {string} animeId
 * @param {any} [source]
 * @param {any} [contextOrLocals]
 */
export async function saveAnimeSource(animeId, source = {}, contextOrLocals = null) {
  const db = await getDatabase(contextOrLocals);
  await db.run(`
    UPDATE anime SET
      source_title = ?,
      source_original_title = ?,
      source_author = ?,
      source_type = ?,
      source_volumes = ?,
      source_publication_status = ?,
      source_adaptation_status = ?,
      source_coverage = ?,
      source_notes = ?,
      last_updated = date('now')
    WHERE id = ?
  `,
    source.title?.trim() || null,
    source.originalTitle?.trim() || null,
    source.author?.trim() || null,
    source.type?.trim() || 'Manga',
    source.volumes?.trim() || null,
    source.publicationStatus?.trim() || 'Ongoing',
    source.adaptationStatus?.trim() || null,
    source.coverage?.trim() || null,
    source.notes?.trim() || null,
    animeId
  );

  invalidateAnimeCache(contextOrLocals);
  return { success: true };
}

/**
 * Save Power System.
 * Saves trimmed raw text string directly to power_system_paragraphs without JSON wrapping.
 * @param {string} animeId
 * @param {any} [powerData]
 * @param {any} [contextOrLocals]
 */
export async function saveAnimePowerSystem(animeId, { name = '', paragraphs = '', text = '', power_system_paragraphs = '' } = {}, contextOrLocals = null) {
  const db = await getDatabase(contextOrLocals);
  const rawInput = power_system_paragraphs || paragraphs || text || '';
  const powerContent = typeof rawInput === 'string' ? (rawInput.trim() || null) : (rawInput ? String(rawInput).trim() : null);

  await db.run(`
    UPDATE anime 
    SET power_system_name = ?, power_system_paragraphs = ?, last_updated = date('now') 
    WHERE id = ?
  `, name?.trim() || null, powerContent, animeId);

  invalidateAnimeCache(contextOrLocals);
  return { success: true };
}

/**
 * Save Related & Universe Media.
 * @param {string} animeId
 * @param {any[]} [items]
 * @param {any} [contextOrLocals]
 */
export async function saveAnimeRelatedMedia(animeId, items = [], contextOrLocals = null) {
  const db = await getDatabase(contextOrLocals);
  await db.run(`DELETE FROM anime_related_media WHERE anime_id = ?`, animeId);

  for (let index = 0; index < items.length; index++) {
    const item = items[index];
    const section = item.section === 'non_canon' ? 'non_canon' : 'canon';
    const title = String(item.title || '').trim();
    const badge = String(item.badge || '').trim();
    const linkSlug = item.linkSlug ? String(item.linkSlug).trim() : null;
    const editorialNote = item.editorialNote ? String(item.editorialNote).trim() : null;
    const itemOrder = Number(item.itemOrder || index + 1);

    if (title && badge) {
      await db.run(`
        INSERT INTO anime_related_media (anime_id, section, title, badge, link_slug, editorial_note, item_order) 
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `, animeId, section, title, badge, linkSlug, editorialNote, itemOrder);
    }
  }

  await db.run(`UPDATE anime SET last_updated = date('now') WHERE id = ?`, animeId);
  invalidateAnimeCache(contextOrLocals);
  return { success: true };
}

/**
 * Save Shows Like This Recommendations.
 * @param {string} animeId
 * @param {any[]} [items]
 * @param {any} [contextOrLocals]
 */
export async function saveAnimeRecommendations(animeId, items = [], contextOrLocals = null) {
  const db = await getDatabase(contextOrLocals);
  await db.run(`DELETE FROM anime_recommendations WHERE anime_id = ?`, animeId);

  for (let index = 0; index < items.length; index++) {
    const item = items[index];
    const targetAnimeId = String(item.targetAnimeId || '').trim();
    const categoryBadge = String(item.categoryBadge || '').trim();
    const editorialNote = item.editorialNote ? String(item.editorialNote).trim() : null;
    const itemOrder = Number(item.itemOrder || index + 1);

    if (targetAnimeId && categoryBadge) {
      await db.run(`
        INSERT INTO anime_recommendations (anime_id, target_anime_id, category_badge, editorial_note, item_order) 
        VALUES (?, ?, ?, ?, ?)
      `, animeId, targetAnimeId, categoryBadge, editorialNote, itemOrder);
    }
  }

  await db.run(`UPDATE anime SET last_updated = date('now') WHERE id = ?`, animeId);
  invalidateAnimeCache(contextOrLocals);
  return { success: true };
}

/**
 * Delete an anime and all cascading related records.
 * @param {string} animeId
 * @param {any} [contextOrLocals]
 */
export async function deleteAnime(animeId, contextOrLocals = null) {
  const db = await getDatabase(contextOrLocals);
  await db.run(`DELETE FROM anime WHERE id = ?`, animeId);
  invalidateAnimeCache(contextOrLocals);
  return { success: true };
}

// -------------------------------------------------------------
// Franchise & Watch Order Operations
// -------------------------------------------------------------

/**
 * @param {any} [contextOrLocals]
 */
export async function getAllFranchises(contextOrLocals = null) {
  const db = await getDatabase(contextOrLocals);
  const [franchises, animeRows] = await Promise.all([
    db.query(`SELECT id, name, description, watch_order_note FROM franchises ORDER BY name ASC`),
    db.query(`
      SELECT id, slug, title, type, episodes, runtime, franchise_id
      FROM anime
      WHERE franchise_id IS NOT NULL
      ORDER BY franchise_step_order ASC, year ASC
    `)
  ]);

  const animeMap = new Map();
  for (const a of animeRows) {
    if (!animeMap.has(a.franchise_id)) animeMap.set(a.franchise_id, []);
    animeMap.get(a.franchise_id).push({
      id: a.id,
      slug: a.slug,
      title: a.title,
      type: a.type,
      episodes: a.episodes,
      runtime: a.runtime
    });
  }

  return franchises.map(f => {
    const desc = f.description === 'Use the Up/Down buttons to reorder entries on any device.' ? '' : (f.description || '');
    return {
      id: f.id,
      name: f.name,
      description: desc,
      watchOrderNote: f.watch_order_note || '',
      anime: animeMap.get(f.id) || []
    };
  });
}

/**
 * @param {any} franchiseData
 * @param {any} [contextOrLocals]
 */
export async function saveFranchise({ id, originalId, name, description = '', watchOrderNote = '', pickedAnimeIds = [] }, contextOrLocals = null) {
  const db = await getDatabase(contextOrLocals);
  const cleanId = sanitizeSlug(id);
  const cleanOriginalId = originalId ? sanitizeSlug(originalId) : null;
  const cleanName = String(name || '').trim();
  let cleanDesc = description ? String(description).trim() : '';
  if (cleanDesc === 'Use the Up/Down buttons to reorder entries on any device.') {
    cleanDesc = '';
  }
  const cleanNote = watchOrderNote ? String(watchOrderNote).trim() : '';

  if (!cleanId || !cleanName) throw new Error('Franchise ID and Name are required.');

  const idError = getSlugValidationError(cleanId, 'Franchise ID');
  if (idError) throw new Error(idError);

  if (cleanOriginalId && cleanOriginalId !== cleanId) {
    const existingNew = await db.queryOne('SELECT id FROM franchises WHERE id = ?', cleanId);
    if (existingNew) {
      throw new Error(`Franchise ID "${cleanId}" is already taken by another franchise.`);
    }

    // Safely cascade ID change across franchises and anime without violating SQLite foreign key constraints
    await db.run('INSERT INTO franchises (id, name, description, watch_order_note) VALUES (?, ?, ?, ?)', cleanId, cleanName, cleanDesc, cleanNote);
    await db.run('UPDATE anime SET franchise_id = ? WHERE franchise_id = ?', cleanId, cleanOriginalId);
    await db.run('DELETE FROM franchises WHERE id = ?', cleanOriginalId);
  } else {
    await db.run(`
      INSERT INTO franchises (id, name, description, watch_order_note) VALUES (?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET name = excluded.name, description = excluded.description, watch_order_note = excluded.watch_order_note
    `, cleanId, cleanName, cleanDesc, cleanNote);
  }

  // Synchronize Franchise Membership (Single Source of Truth)
  if (Array.isArray(pickedAnimeIds)) {
    const targetFid = cleanId;
    if (cleanOriginalId && cleanOriginalId !== cleanId) {
      await db.run(`UPDATE anime SET franchise_id = NULL, franchise_step_order = NULL, last_updated = CURRENT_TIMESTAMP WHERE franchise_id = ?`, cleanOriginalId);
    }

    // Clear currently associated anime that are not in pickedAnimeIds
    const currentLinked = await db.query('SELECT id FROM anime WHERE franchise_id = ?', targetFid);
    for (const row of currentLinked) {
      if (!pickedAnimeIds.includes(row.id)) {
        await db.run('UPDATE anime SET franchise_id = NULL, franchise_step_order = NULL, last_updated = CURRENT_TIMESTAMP WHERE id = ?', row.id);
      }
    }

    // Set franchise_id and franchise_step_order for picked anime in the chosen order
    for (let idx = 0; idx < pickedAnimeIds.length; idx++) {
      const animeId = String(pickedAnimeIds[idx]).trim();
      if (animeId) {
        await db.run(
          'UPDATE anime SET franchise_id = ?, franchise_step_order = ?, last_updated = CURRENT_TIMESTAMP WHERE id = ?',
          targetFid,
          idx + 1,
          animeId
        );
      }
    }
  } else {
    // Update last_updated on all anime belonging to this franchise when franchise details/notes change
    await db.run('UPDATE anime SET last_updated = CURRENT_TIMESTAMP WHERE franchise_id = ?', cleanId);
  }

  invalidateAnimeCache(contextOrLocals);
  return { success: true, id: cleanId, originalId: cleanOriginalId };
}

/**
 * @param {string} franchiseId
 * @param {any} [contextOrLocals]
 */
export async function deleteFranchise(franchiseId, contextOrLocals = null) {
  const db = await getDatabase(contextOrLocals);
  await db.run('UPDATE anime SET franchise_id = NULL, franchise_step_order = NULL, last_updated = CURRENT_TIMESTAMP WHERE franchise_id = ?', franchiseId);
  await db.run(`DELETE FROM franchises WHERE id = ?`, franchiseId);
  invalidateAnimeCache(contextOrLocals);
  return { success: true };
}

// -------------------------------------------------------------
// Blog Management Operations
// -------------------------------------------------------------

function formatAdminBlogPost(post, linkedAnime) {
  const wordCount = post.content ? post.content.trim().split(/\s+/).length : 0;
  return {
    id: post.id,
    slug: post.slug,
    title: post.title,
    excerpt: post.excerpt,
    content: post.content,
    publishedDate: post.published_date,
    lastUpdated: post.last_updated,
    status: post.status,
    coverImage: post.cover_image || null,
    readTime: `${Math.max(1, Math.ceil(wordCount / 200))} min read`,
    linkedAnime
  };
}

/** @param {any} [contextOrLocals] */
export async function getAdminBlogArticleChoices(contextOrLocals = null) {
  const db = await getDatabase(contextOrLocals);
  return db.query('SELECT id, slug, title, status FROM blog_posts ORDER BY published_date DESC');
}

/**
 * @param {any} [contextOrLocals]
 */
export async function getAllAdminBlogPosts(contextOrLocals = null) {
  const db = await getDatabase(contextOrLocals);
  const [posts, links] = await Promise.all([
    db.query(`SELECT * FROM blog_posts ORDER BY published_date DESC`),
    db.query(`
      SELECT bpa.post_id, a.id, a.title, a.slug, a.year
      FROM blog_post_anime bpa
      JOIN anime a ON bpa.anime_id = a.id
    `)
  ]);

  const linksMap = new Map();
  for (const row of links) {
    if (!linksMap.has(row.post_id)) linksMap.set(row.post_id, []);
    linksMap.get(row.post_id).push(row);
  }

  return posts.map((post) => formatAdminBlogPost(post, linksMap.get(post.id) || []));
}

/**
 * @param {string} id
 * @param {any} [contextOrLocals]
 */
export async function getAdminBlogPostById(id, contextOrLocals = null) {
  const db = await getDatabase(contextOrLocals);
  const post = await db.queryOne(`
    SELECT id, slug, title, excerpt, content, published_date, last_updated, status, cover_image
    FROM blog_posts
    WHERE id = ? OR slug = ?
    ORDER BY published_date DESC
    LIMIT 1
  `, id, id);
  if (!post) return null;

  const links = await db.query(`
    SELECT bpa.post_id, a.id, a.title, a.slug, a.year
    FROM blog_post_anime bpa
    JOIN anime a ON bpa.anime_id = a.id
    WHERE bpa.post_id = ?
  `, post.id);
  return formatAdminBlogPost(post, links);
}

/**
 * @param {any} postData
 * @param {any} [contextOrLocals]
 */
export async function saveBlogPost({ id, slug, title, excerpt, content, publishedDate, lastUpdated = '', status = 'published', coverImage = null, cover_image = null, linkedAnimeIds = [] }, contextOrLocals = null) {
  const db = await getDatabase(contextOrLocals);
  const cleanId = sanitizeSlug(id);
  const cleanSlug = sanitizeSlug(slug);
  const cleanTitle = String(title || '').trim();
  const cleanContent = String(content || '').trim();
  const cleanCoverImage = (coverImage || cover_image) ? String(coverImage || cover_image).trim() : null;

  if (!cleanId || !cleanSlug || !cleanTitle || !cleanContent) {
    throw new Error('ID, Slug, Title, and Content are required.');
  }

  const idError = getSlugValidationError(cleanId, 'Post ID');
  if (idError) throw new Error(idError);

  const slugError = getSlugValidationError(cleanSlug, 'Blog Slug');
  if (slugError) throw new Error(slugError);

  await db.run(`
    INSERT INTO blog_posts (id, slug, title, excerpt, content, published_date, last_updated, status, cover_image)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      slug = excluded.slug,
      title = excluded.title,
      excerpt = excluded.excerpt,
      content = excluded.content,
      published_date = excluded.published_date,
      last_updated = excluded.last_updated,
      status = excluded.status,
      cover_image = excluded.cover_image
  `,
    cleanId,
    cleanSlug,
    cleanTitle,
    excerpt ? excerpt.trim() : '',
    cleanContent,
    publishedDate || new Date().toISOString().split('T')[0],
    lastUpdated || new Date().toISOString().split('T')[0],
    status,
    cleanCoverImage
  );

  // Sync linked anime
  await db.run(`DELETE FROM blog_post_anime WHERE post_id = ?`, cleanId);
  for (const animeId of linkedAnimeIds) {
    if (animeId && animeId.trim()) {
      await db.run(`INSERT INTO blog_post_anime (post_id, anime_id) VALUES (?, ?)`, cleanId, animeId.trim());
    }
  }

  invalidateBlogCache(contextOrLocals);
  return { success: true, id: cleanId };
}

/**
 * @param {string} id
 * @param {any} [contextOrLocals]
 */
export async function deleteBlogPost(id, contextOrLocals = null) {
  const db = await getDatabase(contextOrLocals);
  await db.run(`DELETE FROM blog_posts WHERE id = ?`, id);
  invalidateBlogCache(contextOrLocals);
  return { success: true };
}

/**
 * Save streaming platforms / where to watch options for an anime.
 * @param {string} animeId
 * @param {any[]} [platforms]
 * @param {any} [contextOrLocals]
 */
export async function saveAnimeStreamingPlatforms(animeId, platforms = [], contextOrLocals = null) {
  const db = await getDatabase(contextOrLocals);
  const existing = await db.queryOne('SELECT id FROM anime WHERE id = ?', animeId);
  if (!existing) throw new Error('Anime not found');

  // Clear existing streaming platforms for this anime
  await db.run('DELETE FROM anime_streaming_platforms WHERE anime_id = ?', animeId);

  if (Array.isArray(platforms) && platforms.length > 0) {
    let order = 1;
    for (const p of platforms) {
      const name = p.platformName || p.platform_name || p.name;
      if (!name || !name.trim()) continue;

      const streamUrl = p.streamUrl || p.stream_url || p.url || null;
      const logoUrl = p.logoUrl || p.logo_url || null;
      const note = p.note ? p.note.trim() : null;
      const displayOrder = typeof p.displayOrder === 'number' ? p.displayOrder : (typeof p.display_order === 'number' ? p.display_order : order);
      const isActive = p.isActive !== false && p.is_active !== 0 ? 1 : 0;

      await db.run(`
        INSERT INTO anime_streaming_platforms (anime_id, platform_name, stream_url, logo_url, note, display_order, is_active)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `, animeId, name.trim(), streamUrl ? streamUrl.trim() : null, logoUrl ? logoUrl.trim() : null, note, displayOrder, isActive);

      order++;
    }
  }

  await db.run(`UPDATE anime SET last_updated = date('now') WHERE id = ?`, animeId);
  invalidateAnimeCache(contextOrLocals);
  return { success: true };
}

// -------------------------------------------------------------
// Vibe Management Operations (Add, Edit, Visibility Toggle)
// Strictly ZERO Delete functionality per architecture design.
// -------------------------------------------------------------

/**
 * Save or update a vibe in D1.
 * Validates slug format and ensures slug uniqueness across all other vibes.
 * @param {any} [vibeData]
 * @param {any} [contextOrLocals]
 */
export async function saveVibe(vibeData = {}, contextOrLocals = null) {
  const db = await getDatabase(contextOrLocals);
  const {
    id,
    slug,
    name,
    tagline,
    groupLabel,
    group_label,
    colorTheme,
    color_theme,
    seoIntro,
    seo_intro,
    metaDescription,
    meta_description,
    isActive,
    is_active
  } = vibeData;

  const cleanName = String(name || '').trim();
  if (!cleanName) {
    throw new Error('Vibe name is required.');
  }

  const cleanSlug = sanitizeSlug(slug);
  if (!cleanSlug) {
    throw new Error('Vibe slug is required.');
  }

  const slugError = getSlugValidationError(cleanSlug, 'Vibe slug');
  if (slugError) {
    throw new Error(slugError);
  }

  // ID determination: use provided id, or fallback to slug
  const cleanId = sanitizeSlug(id || cleanSlug);
  const idError = getSlugValidationError(cleanId, 'Vibe ID');
  if (idError) {
    throw new Error(idError);
  }

  // Check slug uniqueness against other vibes
  const conflict = await db.queryOne(
    `SELECT id, name FROM vibes WHERE slug = ? AND id != ?`,
    cleanSlug,
    cleanId
  );
  if (conflict) {
    throw new Error(`The slug "${cleanSlug}" is already in use by vibe "${conflict.name}".`);
  }

  const cleanTagline = tagline ? String(tagline).trim() : null;
  const cleanGroup = (groupLabel || group_label) ? String(groupLabel || group_label).trim() : null;
  const cleanColor = (colorTheme || color_theme) ? String(colorTheme || color_theme).trim().toLowerCase() : 'indigo';
  const cleanSeoIntro = (seoIntro || seo_intro) ? String(seoIntro || seo_intro).trim() : null;
  const cleanMetaDesc = (metaDescription || meta_description) ? String(metaDescription || meta_description).trim() : null;

  let cleanActive = 1;
  if (isActive !== undefined) {
    cleanActive = isActive ? 1 : 0;
  } else if (is_active !== undefined) {
    cleanActive = is_active ? 1 : 0;
  }

  await db.run(`
    INSERT INTO vibes (
      id, slug, name, tagline, group_label, color_theme, seo_intro, meta_description, is_active, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
    ON CONFLICT(id) DO UPDATE SET
      slug = excluded.slug,
      name = excluded.name,
      tagline = excluded.tagline,
      group_label = excluded.group_label,
      color_theme = excluded.color_theme,
      seo_intro = excluded.seo_intro,
      meta_description = excluded.meta_description,
      is_active = excluded.is_active,
      updated_at = datetime('now')
  `,
    cleanId,
    cleanSlug,
    cleanName,
    cleanTagline,
    cleanGroup,
    cleanColor,
    cleanSeoIntro,
    cleanMetaDesc,
    cleanActive
  );

  invalidateVibesCache(contextOrLocals);
  invalidateAnimeCache(contextOrLocals);
  return { success: true, id: cleanId, slug: cleanSlug };
}

/**
 * Toggle vibe visibility (is_active) without removing records or associations.
 * @param {string} id
 * @param {any} isActive
 * @param {any} [contextOrLocals]
 */
export async function toggleVibeActive(id, isActive, contextOrLocals = null) {
  if (!id) throw new Error('Vibe ID is required.');
  const db = await getDatabase(contextOrLocals);
  const cleanId = String(id).trim();
  const activeVal = isActive ? 1 : 0;

  await db.run(
    `UPDATE vibes SET is_active = ?, updated_at = datetime('now') WHERE id = ?`,
    activeVal,
    cleanId
  );

  invalidateVibesCache(contextOrLocals);
  invalidateAnimeCache(contextOrLocals);
  return { success: true, id: cleanId, isActive: Boolean(activeVal) };
}
