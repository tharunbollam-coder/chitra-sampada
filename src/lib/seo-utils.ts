// src/lib/seo-utils.ts
/**
 * SEO metadata formatting utilities and helpers for Chitra Sampada.
 * Generates human-readable, snippet-optimized titles and descriptions (140-158 chars)
 * without raw data dumps, concatenated arrays, or boilerplate brand suffixes.
 */
import { getAnimeFillerBadge } from './filler-utils.js';

/**
 * Strip markdown syntax, HTML tags, and excessive punctuation to produce clean plain text.
 */
export function cleanPlainText(text: string | null | undefined): string {
  if (!text || typeof text !== 'string') return '';
  return text
    // Strip markdown images and links
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    // Strip HTML tags
    .replace(/<[^>]+>/g, '')
    // Strip headers, blockquotes, code blocks, lists
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^>\s+/gm, '')
    .replace(/```[\s\S]*?```/g, '')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/^[\*\-+]\s+/gm, '')
    // Strip bold/italic formatting
    .replace(/[*_]{1,3}([^*_]+)[*_]{1,3}/g, '$1')
    // Normalize quotation marks
    .replace(/[""]/g, '"')
    .replace(/['']/g, "'")
    // Collapse whitespace and newlines
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Truncate text cleanly at word boundaries, ensuring it fits within maximum character length.
 */
export function truncateDescription(text: string | null | undefined, maxLen = 160, minLen = 120): string {
  const cleaned = cleanPlainText(text);
  if (!cleaned) return '';
  if (cleaned.length <= maxLen) return cleaned;

  // Find the last word boundary before maxLen
  const truncated = cleaned.slice(0, maxLen - 3);
  const lastSpace = truncated.lastIndexOf(' ');
  const safeEnd = lastSpace >= minLen ? lastSpace : maxLen - 3;
  
  const result = cleaned.slice(0, safeEnd).replace(/[,;:\-\s]+$/, '');
  return `${result}...`;
}

/**
 * Accumulate clean full sentences within a maximum character limit.
 */
export function cutAtSentenceBoundary(text: string | null | undefined, maxLen = 158): string {
  const cleaned = cleanPlainText(text);
  if (!cleaned) return '';
  if (cleaned.length <= maxLen) return cleaned;

  const sentences = cleaned.match(/[^.!?]+[.!?]+/g) || [];
  let result = '';
  for (const s of sentences) {
    const candidate = result ? `${result} ${s.trim()}` : s.trim();
    if (candidate.length <= maxLen) {
      result = candidate;
    } else {
      break;
    }
  }

  if (result.length >= Math.min(135, maxLen - 20)) return result;
  return truncateDescription(cleaned, maxLen, Math.min(125, maxLen - 20));
}

/**
 * Generate a clean, natural lead sentence for the Watch Order tab and descriptions.
 * Never dumps comma-separated titles or "...and X more titles".
 */
export function getWatchOrderLeadSentence(
  animeTitle: string,
  franchiseName?: string | null,
  watchOrderNoteOrAnimeList?: string | null | Array<any>
): string {
  const cleanTitle = (animeTitle || '').trim();
  const rawFranchise = typeof franchiseName === 'string' ? franchiseName.trim() : '';

  // 1. When part of a franchise (franchiseName exists and is not empty)
  if (rawFranchise.length > 0) {
    const cleanFranchiseName = rawFranchise.replace(/\s+franchise$/i, '').trim() || rawFranchise;
    const isSameName = cleanFranchiseName.toLowerCase() === cleanTitle.toLowerCase();

    if (isSameName) {
      return `Complete chronological watch order for the ${cleanFranchiseName} franchise, covering where every series, season, and movie fits into the storyline.`;
    } else {
      return `How to watch ${cleanTitle} and the complete ${cleanFranchiseName} franchise in chronological order, including where every series and movie fits into the timeline.`;
    }
  }

  // 2. When standalone (no franchise note, only anime's own watch order note)
  const noteText = typeof watchOrderNoteOrAnimeList === 'string' ? watchOrderNoteOrAnimeList.trim() : '';
  if (noteText.length > 0) {
    const cleaned = cleanPlainText(noteText);
    const match = cleaned.match(/^([^.!?]+[.!?])/);
    const firstSentence = match ? match[1].trim() : '';
    if (firstSentence.length >= 15 && firstSentence.length <= 160) {
      return firstSentence;
    }
  }

  // Fallback for standalone
  return `Complete chronological watch order and viewing guide for ${cleanTitle}.`;
}

function formatMetaTopicLabel(tab: { key: string; label: string }): string {
  if (tab.key === 'watch-order') return 'watch order';
  if (tab.key === 'filler-list') return 'filler list';
  if (tab.key === 'lessons' || tab.label === 'What I Learned') return 'What I Learned';
  return tab.label;
}

function formatShortRuntime(runtime: number | string | null | undefined): string | null {
  const mins = Number(runtime);
  if (!Number.isFinite(mins) || mins <= 0) return null;
  const rounded = Math.round(mins);
  if (rounded < 60) return `${rounded}m`;
  const hours = Math.floor(rounded / 60);
  const rem = rounded % 60;
  return rem > 0 ? `${hours}h ${rem}m` : `${hours}h`;
}

function buildAnimeTitleTag(title: string, hasWatchOrder: boolean, hasFillerList: boolean): string {
  const brandSuffix = ' | Chitra Sampada';
  const cleanTitle = (title || 'Anime').trim();

  if (hasWatchOrder && hasFillerList) {
    return `${cleanTitle} Watch Order & Filler List${brandSuffix}`;
  }

  if (hasWatchOrder) {
    const full = `${cleanTitle} Watch Order & Guide${brandSuffix}`;
    return full.length <= 85 ? full : `${cleanTitle} Watch Order${brandSuffix}`;
  }

  if (hasFillerList) {
    const full = `${cleanTitle} Filler List & Episode Guide${brandSuffix}`;
    return full.length <= 85 ? full : `${cleanTitle} Filler List${brandSuffix}`;
  }

  return `${cleanTitle} Guide${brandSuffix}`;
}

/**
 * Build metadata for the consolidated anime detail page.
 */
export function buildAnimeMetadata(
  anime: {
    title: string;
    slug: string;
    year?: number | string | null;
    synopsis?: string | null;
    type?: string | null;
    episodes?: number | null;
    runtime?: number | string | null;
    hasFillerData?: boolean;
    fillerPercentage?: number | null;
    fillerList?: { totalEpisodes: number } | null;
    sectionVisibility?: { fillerList?: boolean };
  },
  tabs: ReadonlyArray<{ key: string; label: string }>,
  siteOrigin: string
): { pageTitle: string; pageDescription: string; canonicalUrl: string } {
  const title = (anime.title || 'Anime').trim();
  const { slug } = anime;
  const hasWatchOrder = tabs.some((tab) => tab.key === 'watch-order');
  const hasFillerList = tabs.some((tab) => tab.key === 'filler-list');
  const pageTitle = buildAnimeTitleTag(title, hasWatchOrder, hasFillerList);

  const guideKeys = ['watch-order', 'filler-list'];
  const guideTabs = guideKeys.flatMap((key) => tabs.find((tab) => tab.key === key) ?? []);
  const otherTabs = tabs.filter((tab) => !guideKeys.includes(tab.key));
  const fullTopics = [...guideTabs, ...otherTabs].slice(0, 3).map(formatMetaTopicLabel);
  const compactTopics = (guideTabs.length ? guideTabs : tabs.slice(0, 2)).map(formatMetaTopicLabel);

  const isMovie = anime.type === 'movie';
  const isSpecial = anime.type === 'special';
  const { hasFillerData, isZeroFiller } = getAnimeFillerBadge(anime);
  const factParts: string[] = [];

  if (!isMovie && typeof anime.episodes === 'number' && anime.episodes > 0) {
    factParts.push(`${anime.episodes} ${anime.episodes === 1 ? 'ep' : 'eps'}`);
  } else if (isMovie || isSpecial) {
    const runtimeStr = formatShortRuntime(anime.runtime);
    if (runtimeStr) factParts.push(runtimeStr);
  }

  if (!isMovie && hasFillerData) {
    if (isZeroFiller) {
      factParts.push('0% filler, pure canon');
    } else if (typeof anime.fillerPercentage === 'number') {
      factParts.push(`${anime.fillerPercentage}% filler`);
    }
  } else if (anime.year) {
    factParts.push(String(anime.year));
  }

  const listFmt = new Intl.ListFormat('en');
  const fullGuides = fullTopics.length ? listFmt.format(fullTopics) : 'anime guide';
  const shortGuides = compactTopics.length ? listFmt.format(compactTopics) : 'anime guide';
  const factSuffix = factParts.length ? ` (${factParts.join(', ')})` : '';

  const synopsis = cleanPlainText(anime.synopsis);
  let lead = `${title} ${fullGuides}${factSuffix}:`;
  if (synopsis && lead.length > 105) {
    const compactLead = `${title} ${shortGuides}${factSuffix}:`;
    if (compactLead.length <= 108 || compactLead.length < lead.length) {
      lead = compactLead;
    }
    if (lead.length > 108) {
      lead = `${title} ${shortGuides}:`;
    }
  }

  const MIN_DESC = 140;
  const MAX_DESC = 158;
  let pageDescription: string;

  if (synopsis) {
    const combined = `${lead} ${synopsis}`;
    if (combined.length > MAX_DESC) {
      pageDescription = truncateDescription(combined, MAX_DESC, MIN_DESC - 2);
    } else if (combined.length >= MIN_DESC) {
      pageDescription = combined;
    } else {
      const sentenceEnd = /[.!?]$/.test(combined) ? '' : '.';
      const padded = `${combined}${sentenceEnd} Complete chronological guide, canon episode breakdown, and viewing notes on Chitra Sampada.`;
      pageDescription = padded.length > MAX_DESC
        ? truncateDescription(padded, MAX_DESC, MIN_DESC - 2)
        : padded;
    }
  } else {
    const leadSentence = lead.replace(/:$/, '.');
    const fallback = `${leadSentence} Complete chronological viewing guide with canon vs. filler episode counts, story overview, and key notes on Chitra Sampada.`;
    pageDescription = fallback.length > MAX_DESC
      ? truncateDescription(fallback, MAX_DESC, MIN_DESC - 2)
      : fallback;
  }

  return { pageTitle, pageDescription, canonicalUrl: `${siteOrigin}/anime/${slug}` };
}

/**
 * Build SEO metadata for curated Vibe/Tag pages.
 */
export function buildVibeMetadata(vibe: any): { pageTitle: string; pageDescription: string } {
  const name = (vibe?.name || '').trim();
  const topic = !name || /\banime$/i.test(name) ? (name || 'Anime') : `${name} Anime`;
  const pageTitle = `${topic} | Chitra Sampada`;
  
  let pageDescription: string;
  if (vibe?.metaDescription && cleanPlainText(vibe.metaDescription).length >= 50) {
    pageDescription = truncateDescription(vibe.metaDescription, 160);
  } else if (vibe?.seoIntro && cleanPlainText(vibe.seoIntro).length >= 50) {
    pageDescription = truncateDescription(vibe.seoIntro, 160);
  } else if (vibe?.tagline && cleanPlainText(vibe.tagline).length >= 15) {
    pageDescription = truncateDescription(
      `${cleanPlainText(vibe.tagline)} Browse curated watch orders, filler lists, and curated recommendations for ${name.toLowerCase()} anime.`,
      160
    );
  } else {
    pageDescription = `Browse the ${topic} collection for curated watch guides, filler lists, and editorial reviews where available.`;
  }

  return { pageTitle, pageDescription };
}

/**
 * Build clean SEO metadata for Blog Posts.
 */
export function buildBlogPostMetadata(post: any): { pageTitle: string; pageDescription: string } {
  const title = post?.title || 'Article';
  const pageTitle = title;

  let pageDescription: string;
  if (post?.excerpt && cleanPlainText(post.excerpt).length >= 40) {
    pageDescription = truncateDescription(post.excerpt, 160);
  } else if (post?.content) {
    pageDescription = truncateDescription(post.content, 160);
  } else {
    pageDescription = truncateDescription(
      `Read ${title} on Chitra Sampada. In-depth anime commentary, chronological watch order guides, and transparent viewer insights.`,
      160
    );
  }

  return { pageTitle, pageDescription };
}
