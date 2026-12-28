// src/lib/admin-api-handler.js
// Universal Admin REST API request router and handler for Astro SSR.

import {
  AnimeSlugValidationError,
  normalizeMediaFormat,
  getAnimeById,
  saveAnimeCore,
  saveAnimeReview,
  saveAnimeLessons,
  saveAnimeGoodToKnow,
  saveAnimeWatchOrderLink,
  saveAnimeFillerList,
  saveAnimeCharacters,
  saveAnimeSource,
  saveAnimePowerSystem,
  saveAnimeRelatedMedia,
  saveAnimeRecommendations,
  saveAnimeStreamingPlatforms,
  saveAnimeVisibility,
  saveAllAnime,
  deleteAnime,
  getAllFranchises,
  saveFranchise,
  deleteFranchise,
  getAllAdminBlogPosts,
  getAdminBlogPostById,
  saveBlogPost,
  deleteBlogPost,
  saveVibe,
  toggleVibeActive
} from './admin-db.js';
import { getDatabase, getSiteSetting, setSiteSetting, getAllAdminVibes, invalidateAllCaches } from './d1.js';
import { vibes } from '../data/vibes.js';
import {
  purgeCloudflareCache,
  purgeHomepageCache,
  getAnimePurgePaths,
  getBlogPurgePaths,
  getFranchisePurgePaths,
  getVibePurgePaths,
  purgeWatchOrdersCache,
  purgeAnimeCacheByIdOrSlug,
  purgeEntireSiteCache
} from './cache-purge.ts';
import { sanitizeSlug, getSlugValidationError } from './slug-validator.js';

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

async function parseJsonBody(request) {
  try {
    return await request.json();
  } catch {
    return {};
  }
}

export async function handleAdminApi({ request, locals, url, params }) {
  try {
    const rawRoute = (params?.route || '').replace(/^\/+|\/+$/g, '');
    const pathParts = url.pathname.replace(/^\/api\/admin\/?/, '').split('/').filter(Boolean);
    const route = rawRoute || pathParts.join('/');
    const method = request.method.toUpperCase();

    // -------------------------------------------------------------
    // 1. Metadata Endpoint
    // -------------------------------------------------------------
    if (route === 'meta' && method === 'GET') {
      const db = await getDatabase(locals);
      const [genresRes, animeRes, franchisesRes, vibesRes] = await Promise.allSettled([
        db.query('SELECT DISTINCT genre FROM anime_genres ORDER BY genre ASC'),
        db.query('SELECT id, title, slug, year, status FROM anime ORDER BY title ASC'),
        db.query('SELECT id, name FROM franchises ORDER BY name ASC'),
        getAllAdminVibes(locals)
      ]);

      const genreRows = genresRes.status === 'fulfilled' && Array.isArray(genresRes.value) ? genresRes.value : [];
      const animeList = animeRes.status === 'fulfilled' && Array.isArray(animeRes.value) ? animeRes.value : [];
      const franchiseList = franchisesRes.status === 'fulfilled' && Array.isArray(franchisesRes.value) ? franchisesRes.value : [];
      const vibesList = vibesRes.status === 'fulfilled' && Array.isArray(vibesRes.value) ? vibesRes.value : [];

      return jsonResponse({
        success: true,
        data: {
          vibes: vibesList.length > 0
            ? vibesList.map(v => ({ id: v.id, title: v.name, name: v.name, tagline: v.tagline, isActive: v.isActive }))
            : vibes.map(v => ({ id: v.id, title: v.title, name: v.title, tagline: v.tagline, isActive: true })),
          existingGenres: genreRows.map(r => r.genre),
          animeList,
          franchises: franchiseList
        }
      });
    }

    // -------------------------------------------------------------
    // 2. Anime Endpoints
    // -------------------------------------------------------------
    if (route === 'anime') {
      if (method === 'GET') {
        const id = url.searchParams.get('id') || url.searchParams.get('slug');
        if (id) {
          const anime = await getAnimeById(id, locals);
          if (!anime) {
            return jsonResponse({ success: false, error: 'Anime not found' }, 404);
          }
          return jsonResponse({ success: true, data: anime });
        }

        const db = await getDatabase(locals);
        const list = await db.query(`
          SELECT id, slug, title, original_title as originalTitle, year, episodes, 
                 type, runtime, movie_canon_type as movieCanonType,
                 status, honesty_status as honestyStatus, personal_rating as personalRating,
                 last_updated as lastUpdated, trending, community_suggested as communitySuggested
          FROM anime
          ORDER BY title ASC
        `);
        return jsonResponse({ success: true, data: list });
      }

      if (method === 'DELETE') {
        const body = await parseJsonBody(request);
        const animeId = body.id || url.searchParams.get('id');
        if (!animeId) {
          return jsonResponse({ success: false, error: 'Anime ID is required for deletion' }, 400);
        }
        const paths = await getAnimePurgePaths(animeId, locals, { includeReferences: true, fallbackSlug: animeId });
        await deleteAnime(animeId, locals);
        await purgeCloudflareCache(paths, locals);
        return jsonResponse({ success: true, message: `Anime "${animeId}" deleted successfully` });
      }
    }

    // Section 1: Core Details
    if (route === 'anime/core' && method === 'POST') {
      const body = await parseJsonBody(request);
      const { id, slug, title, year, episodes } = body;

      if (!id?.trim()) return jsonResponse({ success: false, error: 'Internal ID is required' }, 400);
      if (!slug?.trim()) return jsonResponse({ success: false, error: 'URL Slug is required' }, 400);
      if (!title?.trim()) return jsonResponse({ success: false, error: 'Title is required' }, 400);

      const cleanId = sanitizeSlug(id);
      const cleanSlug = sanitizeSlug(slug);

      const idError = getSlugValidationError(cleanId, 'Internal ID');
      if (idError) {
        return jsonResponse({ success: false, error: idError }, 400);
      }

      const slugError = getSlugValidationError(cleanSlug, 'URL Slug');
      if (slugError) {
        return jsonResponse({ success: false, error: slugError }, 400);
      }

      const normalizedType = normalizeMediaFormat(body.type, 'series');
      const isMovie = normalizedType === 'movie';
      const parsedEpisodes = isMovie ? (parseInt(episodes, 10) || 1) : (parseInt(episodes, 10) || 0);
      const parsedRuntime = (normalizedType === 'movie' || normalizedType === 'special') && body.runtime !== undefined && body.runtime !== null && body.runtime !== ''
        ? parseInt(body.runtime, 10)
        : null;

      const cleanData = {
        ...body,
        id: cleanId,
        slug: cleanSlug,
        title: title.trim(),
        type: normalizedType,
        runtime: parsedRuntime,
        movieCanonType: isMovie ? (body.movieCanonType || null) : null,
        year: parseInt(year, 10) || 0,
        episodes: parsedEpisodes,
        personalRating: body.personalRating !== '' && body.personalRating !== null && body.personalRating !== undefined
          ? parseFloat(body.personalRating)
          : null,
        communitySuggested: Boolean(body.communitySuggested),
        lastUpdated: new Date().toISOString().split('T')[0]
      };

      const before = await getAnimePurgePaths(cleanId, locals, { includeReferences: true });
      let result;
      try {
        result = await saveAnimeCore(cleanData, locals);
      } catch (error) {
        if (error instanceof AnimeSlugValidationError) {
          return jsonResponse({ success: false, error: error.responseMessage }, 400);
        }
        throw error;
      }
      await purgeAnimeCacheByIdOrSlug(cleanId, locals, before, { includeReferences: true, fallbackSlug: cleanSlug });
      return jsonResponse({ success: true, message: 'Core details saved successfully', data: result });
    }

    // Section 2: Review (My Take)
    if (route === 'anime/review' && method === 'POST') {
      const body = await parseJsonBody(request);
      const { animeId, heading, paragraphs, text, review_paragraphs, type, spoilerLevel } = body;
      if (!animeId) return jsonResponse({ success: false, error: 'Anime ID is required' }, 400);
      const content = review_paragraphs !== undefined ? review_paragraphs : (paragraphs !== undefined ? paragraphs : text);
      await saveAnimeReview(animeId, { heading, review_paragraphs: content, type, spoilerLevel }, locals);
      await purgeAnimeCacheByIdOrSlug(animeId, locals);
      return jsonResponse({ success: true, message: 'Review / My Take saved successfully' });
    }

    // Section 3: Lessons (What I Learned)
    if (route === 'anime/lessons' && method === 'POST') {
      const body = await parseJsonBody(request);
      const { animeId, takeaway, text, paragraphs, what_i_learned_paragraphs, lesson_takeaway } = body;
      if (!animeId) return jsonResponse({ success: false, error: 'Anime ID is required' }, 400);
      const content = what_i_learned_paragraphs !== undefined ? what_i_learned_paragraphs : (lesson_takeaway !== undefined ? lesson_takeaway : (takeaway !== undefined ? takeaway : (text || paragraphs)));
      await saveAnimeLessons(animeId, { lesson_takeaway: content }, locals);
      await purgeAnimeCacheByIdOrSlug(animeId, locals);
      return jsonResponse({ success: true, message: 'What I Learned section saved successfully' });
    }

    // Section 4: Good to Know (Quick Viewer Notes)
    if (route === 'anime/good-to-know' && method === 'POST') {
      const body = await parseJsonBody(request);
      const { animeId, goodToKnow, good_to_know, text } = body;
      if (!animeId) return jsonResponse({ success: false, error: 'Anime ID is required' }, 400);
      const content = good_to_know !== undefined ? good_to_know : (goodToKnow !== undefined ? goodToKnow : (text ?? ''));
      await saveAnimeGoodToKnow(animeId, { good_to_know: content }, locals);
      await purgeAnimeCacheByIdOrSlug(animeId, locals);
      return jsonResponse({ success: true, message: 'Good to Know saved successfully' });
    }

    // Section 4: Franchise & Watch Order Link
    if (route === 'anime/watch-order' && method === 'POST') {
      const body = await parseJsonBody(request);
      const { animeId, franchiseId, franchiseStepOrder, watchOrderNote } = body;
      if (!animeId) return jsonResponse({ success: false, error: 'Anime ID is required' }, 400);
      const before = await getAnimePurgePaths(animeId, locals);
      await saveAnimeWatchOrderLink(animeId, { franchiseId, franchiseStepOrder, watchOrderNote }, locals);
      await purgeAnimeCacheByIdOrSlug(animeId, locals, before);
      return jsonResponse({ success: true, message: 'Watch Order link saved successfully' });
    }

    // Section 5: Filler & Canon Breakdown
    if (route === 'anime/filler-ranges' && method === 'POST') {
      const body = await parseJsonBody(request);
      const { animeId, mangaCanon, animeCanon, mixedCanon, filler, fillerNote } = body;
      if (!animeId) return jsonResponse({ success: false, error: 'Anime ID is required' }, 400);

      try {
        const result = await saveAnimeFillerList(animeId, { mangaCanon, animeCanon, mixedCanon, filler, fillerNote }, locals);
        await purgeAnimeCacheByIdOrSlug(animeId, locals);
        return jsonResponse({
          success: true,
          message: `Episode breakdown saved. Total: ${result.totalEpisodes} eps. Filler: ${result.fillerPercentage}%`,
          totalEpisodes: result.totalEpisodes,
          canonEpisodes: result.canonEpisodes,
          fillerPercentage: result.fillerPercentage,
          counts: result.counts
        });
      } catch (err) {
        return jsonResponse({ success: false, error: err.message }, 400);
      }
    }

    // Section 6: Key Characters
    if (route === 'anime/characters' && method === 'POST') {
      const body = await parseJsonBody(request);
      const { animeId, characters, relatedPostSlug, characterRelatedPostSlug } = body;
      if (!animeId) return jsonResponse({ success: false, error: 'Anime ID is required' }, 400);
      if (!Array.isArray(characters)) return jsonResponse({ success: false, error: 'Characters must be an array' }, 400);
      await saveAnimeCharacters(animeId, characters, relatedPostSlug ?? characterRelatedPostSlug, locals);
      await purgeAnimeCacheByIdOrSlug(animeId, locals);
      return jsonResponse({ success: true, message: 'Key Characters saved successfully' });
    }

    // Section 7: Manga & Light Novel Source
    if (route === 'anime/source' && method === 'POST') {
      const body = await parseJsonBody(request);
      const { animeId, source } = body;
      if (!animeId) return jsonResponse({ success: false, error: 'Anime ID is required' }, 400);
      await saveAnimeSource(animeId, source || {}, locals);
      await purgeAnimeCacheByIdOrSlug(animeId, locals);
      return jsonResponse({ success: true, message: 'Source guidance saved successfully' });
    }

    // Section 8: Power System
    if (route === 'anime/power-system' && method === 'POST') {
      const body = await parseJsonBody(request);
      const { animeId, name, paragraphs, text, power_system_paragraphs } = body;
      if (!animeId) return jsonResponse({ success: false, error: 'Anime ID is required' }, 400);
      const content = power_system_paragraphs !== undefined ? power_system_paragraphs : (paragraphs !== undefined ? paragraphs : text);
      await saveAnimePowerSystem(animeId, { name, power_system_paragraphs: content }, locals);
      await purgeAnimeCacheByIdOrSlug(animeId, locals);
      return jsonResponse({ success: true, message: 'Power system details saved successfully' });
    }

    // Section 9: Related & Universe Media
    if (route === 'anime/universe' && method === 'POST') {
      const body = await parseJsonBody(request);
      const { animeId, universe } = body;
      if (!animeId) return jsonResponse({ success: false, error: 'Anime ID is required' }, 400);
      if (!Array.isArray(universe)) return jsonResponse({ success: false, error: 'Universe items must be an array' }, 400);
      await saveAnimeRelatedMedia(animeId, universe, locals);
      await purgeAnimeCacheByIdOrSlug(animeId, locals);
      return jsonResponse({ success: true, message: 'Related & Universe media saved successfully' });
    }

    // Section 10: Shows Like This Recommendations
    if (route === 'anime/recommendations' && method === 'POST') {
      const body = await parseJsonBody(request);
      const { animeId, recommendations } = body;
      if (!animeId) return jsonResponse({ success: false, error: 'Anime ID is required' }, 400);
      if (!Array.isArray(recommendations)) return jsonResponse({ success: false, error: 'Recommendations must be an array' }, 400);
      await saveAnimeRecommendations(animeId, recommendations, locals);
      await purgeAnimeCacheByIdOrSlug(animeId, locals);
      return jsonResponse({ success: true, message: 'Recommendations saved successfully' });
    }

    // Section 11: Streaming Platforms / Where to Watch
    if (route === 'anime/streaming' && method === 'POST') {
      const body = await parseJsonBody(request);
      const { animeId, platforms } = body;
      if (!animeId) return jsonResponse({ success: false, error: 'Anime ID is required' }, 400);
      if (!Array.isArray(platforms)) return jsonResponse({ success: false, error: 'Platforms must be an array' }, 400);
      await saveAnimeStreamingPlatforms(animeId, platforms, locals);
      await purgeAnimeCacheByIdOrSlug(animeId, locals);
      return jsonResponse({ success: true, message: 'Streaming platforms saved successfully' });
    }

    // Section Visibility Toggles (Show/Hide on Public Page)
    if (route === 'anime/visibility' && method === 'POST') {
      const body = await parseJsonBody(request);
      const { animeId, section, visible, isVisible, visibility } = body;
      if (!animeId) return jsonResponse({ success: false, error: 'Anime ID is required' }, 400);
      let payload = {};
      const flag = typeof visible === 'boolean' ? visible : (typeof isVisible === 'boolean' ? isVisible : undefined);
      if (section && typeof flag === 'boolean') {
        payload[section] = flag;
      } else if (visibility && typeof visibility === 'object') {
        payload = visibility;
      }
      const result = await saveAnimeVisibility(animeId, payload, locals);
      await purgeAnimeCacheByIdOrSlug(animeId, locals);
      return jsonResponse({ success: true, message: 'Visibility updated successfully', data: result });
    }

    // Universal Save All (Sections 1-8 + Visibility Toggles)
    if (route === 'anime/save-all' && method === 'POST') {
      const body = await parseJsonBody(request);
      if (!body || (!body.core && !body.animeId)) {
        return jsonResponse({ success: false, error: 'Valid anime payload is required' }, 400);
      }
      if (body.core) {
        if (body.core.id) {
          const idError = getSlugValidationError(body.core.id, 'Internal ID');
          if (idError) return jsonResponse({ success: false, error: idError }, 400);
          body.core.id = sanitizeSlug(body.core.id);
        }
        if (body.core.slug) {
          const slugError = getSlugValidationError(body.core.slug, 'URL Slug');
          if (slugError) return jsonResponse({ success: false, error: slugError }, 400);
          body.core.slug = sanitizeSlug(body.core.slug);
        }
      }
      try {
        const before = await getAnimePurgePaths(body.animeId || body.core?.id, locals, { includeReferences: Boolean(body.core) });
        const result = await saveAllAnime(body, locals);
        await purgeAnimeCacheByIdOrSlug(result.animeId, locals, before, {
          includeReferences: Boolean(body.core),
          fallbackSlug: body.core?.slug
        });
        return jsonResponse({
          success: true,
          message: 'All anime sections and visibility settings saved successfully!',
          data: result
        });
      } catch (err) {
        return jsonResponse({ success: false, error: err.message }, 400);
      }
    }

    // -------------------------------------------------------------
    // 3. Franchise Endpoints
    // -------------------------------------------------------------
    if (route === 'franchises') {
      if (method === 'GET') {
        const list = await getAllFranchises(locals);
        return jsonResponse({ success: true, data: list });
      }

      if (method === 'POST') {
        const body = await parseJsonBody(request);
        const { id, originalId, name } = body;
        if (!id?.trim() || !name?.trim()) {
          return jsonResponse({ success: false, error: 'Franchise ID and Name are required' }, 400);
        }
        const cleanId = sanitizeSlug(id);
        const cleanOriginalId = originalId ? sanitizeSlug(originalId) : undefined;
        const idError = getSlugValidationError(cleanId, 'Franchise ID');
        if (idError) {
          return jsonResponse({ success: false, error: idError }, 400);
        }
        try {
          const before = await getFranchisePurgePaths([cleanOriginalId, cleanId], locals, body.pickedAnimeIds);
          const result = await saveFranchise({ ...body, id: cleanId, originalId: cleanOriginalId }, locals);
          const after = await getFranchisePurgePaths([cleanId], locals);
          await purgeCloudflareCache([...before, ...after], locals);
          return jsonResponse({ success: true, message: 'Franchise saved successfully', data: result });
        } catch (err) {
          return jsonResponse({ success: false, error: err.message }, 400);
        }
      }

      if (method === 'DELETE') {
        const body = await parseJsonBody(request);
        const fid = body.id || url.searchParams.get('id');
        if (!fid) {
          return jsonResponse({ success: false, error: 'Franchise ID is required' }, 400);
        }
        const paths = await getFranchisePurgePaths([fid], locals);
        await deleteFranchise(fid, locals);
        await purgeCloudflareCache(paths, locals);
        return jsonResponse({ success: true, message: `Franchise "${fid}" deleted successfully` });
      }
    }

    // -------------------------------------------------------------
    // 4. Blog Endpoints
    // -------------------------------------------------------------
    if (route === 'blog') {
      if (method === 'GET') {
        const id = url.searchParams.get('id');
        if (id) {
          const post = await getAdminBlogPostById(id, locals);
          if (!post) {
            return jsonResponse({ success: false, error: 'Post not found' }, 404);
          }
          return jsonResponse({ success: true, data: post });
        }
        const posts = await getAllAdminBlogPosts(locals);
        return jsonResponse({ success: true, data: posts });
      }

      if (method === 'POST') {
        const body = await parseJsonBody(request);
        const { id, slug, title, content } = body;
        if (!id?.trim() || !slug?.trim() || !title?.trim() || !content?.trim()) {
          return jsonResponse({ success: false, error: 'ID, Slug, Title, and Content are required.' }, 400);
        }

        const cleanId = sanitizeSlug(id);
        const cleanSlug = sanitizeSlug(slug);

        const idError = getSlugValidationError(cleanId, 'Post ID');
        if (idError) {
          return jsonResponse({ success: false, error: idError }, 400);
        }

        const slugError = getSlugValidationError(cleanSlug, 'Blog Slug');
        if (slugError) {
          return jsonResponse({ success: false, error: slugError }, 400);
        }

        const db = await getDatabase(locals);
        const existingSlug = await db.queryOne('SELECT id FROM blog_posts WHERE slug = ? AND id != ?', cleanSlug, cleanId);
        if (existingSlug) {
          return jsonResponse({
            success: false,
            error: `Slug "${cleanSlug}" is already in use by another blog post (${existingSlug.id})`
          }, 400);
        }

        const before = await getBlogPurgePaths(cleanId, locals);
        const result = await saveBlogPost({
          ...body,
          id: cleanId,
          slug: cleanSlug,
          title: title.trim(),
          content: content.trim(),
          lastUpdated: new Date().toISOString().split('T')[0]
        }, locals);
        const after = await getBlogPurgePaths(cleanId, locals, cleanSlug);
        await purgeCloudflareCache([...before, ...after], locals);
        return jsonResponse({ success: true, message: 'Blog post saved successfully', data: result });
      }

      if (method === 'DELETE') {
        const body = await parseJsonBody(request);
        const pid = body.id || url.searchParams.get('id');
        if (!pid) {
          return jsonResponse({ success: false, error: 'Blog Post ID is required' }, 400);
        }
        const paths = await getBlogPurgePaths(pid, locals, pid);
        await deleteBlogPost(pid, locals);
        await purgeCloudflareCache(paths, locals);
        return jsonResponse({ success: true, message: `Blog post "${pid}" deleted successfully` });
      }
    }

    // -------------------------------------------------------------
    // 5. Site Settings Endpoints
    // -------------------------------------------------------------
    if (route === 'settings') {
      if (method === 'GET') {
        const key = url.searchParams.get('key');
        if (key) {
          const val = await getSiteSetting(key, null, locals);
          return jsonResponse({ success: true, key, value: val });
        }
        const db = await getDatabase(locals);
        const rows = await db.query('SELECT key, value FROM site_settings');
        const settingsMap = {};
        for (const r of rows) {
          settingsMap[r.key] = r.value;
        }
        return jsonResponse({ success: true, data: settingsMap });
      }

      if (method === 'POST') {
        const body = await parseJsonBody(request);
        const { key, value } = body;
        if (!key?.trim()) {
          return jsonResponse({ success: false, error: 'Setting key is required' }, 400);
        }
        const trimmedKey = key.trim();
        const result = await setSiteSetting(trimmedKey, value ?? '', locals);
        await purgeHomepageCache(locals);
        return jsonResponse({ success: true, message: 'Setting saved successfully', data: result });
      }
    }

    // -------------------------------------------------------------
    // 6. Vibes Endpoints (Add, Edit, Visibility Toggle)
    // Strictly ZERO Delete functionality per architecture design.
    // -------------------------------------------------------------
    if (route === 'vibes' || route.startsWith('vibes/')) {
      if (method === 'GET') {
        const list = await getAllAdminVibes(locals);
        return jsonResponse({ success: true, data: list });
      }

      if (method === 'POST' && route !== 'vibes/visibility') {
        const body = await parseJsonBody(request);
        const before = await getVibePurgePaths(sanitizeSlug(body.id || body.slug), locals);
        const result = await saveVibe(body, locals);
        const after = await getVibePurgePaths(result.id, locals, result.slug);
        await purgeCloudflareCache([...before, ...after], locals);
        return jsonResponse({ success: true, message: 'Vibe saved successfully', data: result });
      }

      if (method === 'PATCH' || (method === 'POST' && route === 'vibes/visibility')) {
        const body = await parseJsonBody(request);
        const vid = body.id || url.searchParams.get('id');
        const isActive = body.isActive !== undefined ? body.isActive : body.is_active;
        if (!vid) {
          return jsonResponse({ success: false, error: 'Vibe ID is required' }, 400);
        }
        const result = await toggleVibeActive(vid, isActive, locals);
        await purgeCloudflareCache(await getVibePurgePaths(vid, locals), locals);
        return jsonResponse({ success: true, message: 'Vibe visibility updated', data: result });
      }

      if (method === 'DELETE') {
        return jsonResponse({ success: false, error: 'Vibes cannot be deleted.' }, 405);
      }
    }

    // -------------------------------------------------------------
    // 7. Manual Cache Purge Endpoint (Cloudflare Edge Cache)
    // -------------------------------------------------------------
    if (route === 'purge-cache' && method === 'POST') {
      const body = await parseJsonBody(request);
      const target = body.target || 'all'; // 'homepage' | 'watch-orders' | 'all' | 'custom'
      invalidateAllCaches(locals);
      let purgeResult;

      if (target === 'homepage') {
        purgeResult = await purgeHomepageCache(locals);
      } else if (target === 'watch-orders' || target === 'watch-order') {
        purgeResult = await purgeWatchOrdersCache(locals);
      } else if (target === 'all' || target === 'full-site') {
        purgeResult = await purgeEntireSiteCache(locals);
      } else if (target === 'custom' && Array.isArray(body.paths)) {
        purgeResult = await purgeCloudflareCache(body.paths, locals);
      } else {
        return jsonResponse({ success: false, error: `Invalid purge target: "${target}"` }, 400);
      }

      if (!purgeResult.success) {
        return jsonResponse({
          success: false,
          error: purgeResult.error || 'Failed to purge Cloudflare edge cache',
          skipped: purgeResult.skipped
        }, 500);
      }

      return jsonResponse({
        success: true,
        message: purgeResult.skipped
          ? 'Cache purge skipped (Cloudflare credentials not configured in local environment).'
          : target === 'all'
          ? 'Entire site Cloudflare edge cache purged successfully!'
          : `${target.charAt(0).toUpperCase() + target.slice(1)} edge cache purged successfully!`,
        data: purgeResult
      });
    }

    return jsonResponse({ success: false, error: `Admin route ${method} /${route} not found` }, 404);
  } catch (err) {
    console.error('[Admin API Error]', err);
    return jsonResponse({ success: false, error: err.message || 'Internal server error' }, 500);
  }
}
