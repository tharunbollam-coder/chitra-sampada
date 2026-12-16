export const CATALOG_FILTERS = ['watched', 'watchlist', 'reference', 'zero', 'community'];
export const CATALOG_FORMATS = ['series', 'movie', 'special'];
export const CATALOG_SORTS = ['default', 'rating-desc', 'rating-asc', 'episodes-desc', 'episodes-asc'];
export const CATALOG_QUERY_PARAMETERS = ['filter', 'format', 'vibe', 'sort', 'q', 'page'];

export function hasCatalogFilters(params) {
  const sort = params.get('sort');
  return Boolean(
    CATALOG_FILTERS.includes(params.get('filter')) ||
    CATALOG_FORMATS.includes(params.get('format')) ||
    (sort !== 'default' && CATALOG_SORTS.includes(sort)) ||
    params.get('vibe') ||
    params.get('q')?.trim()
  );
}

export function getCatalogPageHref(pageNumber, basePath = '/anime/catalog') {
  return pageNumber <= 1 ? basePath : `${basePath}?page=${pageNumber}`;
}

export function getCatalogPageNumbers(total, current) {
  if (total <= 7) {
    const pages = [];
    for (let i = 1; i <= total; i++) pages.push(i);
    return pages;
  }
  if (current <= 4) {
    return [1, 2, 3, 4, 5, '...', total];
  }
  if (current >= total - 3) {
    return [1, '...', total - 4, total - 3, total - 2, total - 1, total];
  }
  return [1, '...', current - 1, current, current + 1, '...', total];
}
