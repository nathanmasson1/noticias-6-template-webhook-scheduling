import fs from 'node:fs/promises';
import path from 'node:path';
import { XMLParser } from 'fast-xml-parser';
import { callAI, loadAISettings, resolveApiKey } from './ai-provider';
import { readDataFile, readFileFromRepo, readPluginsConfig, writeFileToRepo } from '../_server';

export type AINewsConfig = {
    enabled: boolean;
    feedUrl: string;
    portalUrl: string;
    author: string;
    category: string;
    blockedTitleKeywords: string[];
    reporterImages: string[];
    maxItemsPerRun: number;
    importedSources: string[];
    importedGuids: string[];
    lastRunAt?: string;
};

type FeedItem = {
    title: string;
    link: string;
    guid: string;
    pubDate?: string;
    description?: string;
};

type ImportOptions = {
    force?: boolean;
    maxItems?: number;
};

type RepoOptions = {
    token: string;
    owner: string;
    repo: string;
};

const CONFIG_PATH = 'src/data/pluginsConfig.json';
const BLOG_DIR = 'src/content/blog';
const DEFAULT_FEED_URL = 'https://conexaoto.com.br/feed/';
const DEFAULT_PORTAL_URL = 'https://conexaoto.com.br/';
const DEFAULT_REPORTER_IMAGES = [
    '/uploads/reporters/1782051004160-reporter1.jpg',
    '/uploads/reporters/1782051004175-reporter2.jpg',
    '/uploads/reporters/1782051996921-reporter3.jpg',
];
const DEFAULT_BLOCKED_TITLE_KEYWORDS = [
    'morre',
    'morte',
    'assassinato',
    'assassino',
    'UTI',
    'morreu',
    'acidente',
    'feminicídio',
];

function getRepoOptions(): RepoOptions {
    return {
        token: process.env.GITHUB_TOKEN || import.meta.env.GITHUB_TOKEN || '',
        owner: process.env.GITHUB_OWNER || import.meta.env.GITHUB_OWNER || '',
        repo: process.env.GITHUB_REPO || import.meta.env.GITHUB_REPO || '',
    };
}

function hasRepoOptions(options: RepoOptions) {
    return Boolean(options.token && options.owner && options.repo);
}

function firstValue(value: any): string {
    if (Array.isArray(value)) return firstValue(value[0]);
    if (value && typeof value === 'object') return String(value['#text'] || value._ || value.href || '').trim();
    return String(value || '').trim();
}

function normalizeUrl(url: string) {
    try {
        const parsed = new URL(url);
        parsed.hash = '';
        parsed.search = '';
        return parsed.toString().replace(/\/$/, '');
    } catch {
        return url.trim().replace(/\/$/, '');
    }
}

function normalizeText(value: string) {
    return value
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/[^a-z0-9\s-]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

function slugify(value: string) {
    return normalizeText(value)
        .replace(/\s+/g, '-')
        .replace(/-+/g, '-')
        .replace(/^-|-$/g, '')
        .slice(0, 90) || 'noticia-quanta';
}

function yamlQuote(value: string) {
    return JSON.stringify(value || '');
}

function decodeEntities(value: string) {
    return value
        .replace(/&nbsp;/gi, ' ')
        .replace(/&amp;/gi, '&')
        .replace(/&quot;/gi, '"')
        .replace(/&#39;/g, "'")
        .replace(/&apos;/gi, "'")
        .replace(/&lt;/gi, '<')
        .replace(/&gt;/gi, '>');
}

function stripHtml(value: string) {
    return decodeEntities(value.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
}

function ensureAbsoluteUrl(url: string, base = DEFAULT_PORTAL_URL) {
    try {
        return new URL(url, base).toString();
    } catch {
        return url;
    }
}

function inferSourceSite(...urls: string[]) {
    const joined = urls.join(' ');
    if (/jctocantins\.com\.br/i.test(joined)) return 'JC Tocantins';
    if (/conexaoto\.com\.br/i.test(joined)) return 'Conexão Tocantins';
    if (/rdnews\.com\.br/i.test(joined)) return 'RDNews';
    if (/gazetadopovo\.com\.br/i.test(joined)) return 'Gazeta do Povo';
    for (const url of urls) {
        try {
            return new URL(url).hostname.replace(/^www\./, '');
        } catch {
            // Tenta a proxima URL.
        }
    }
    return 'Fonte externa';
}

function normalizePathname(pathname: string) {
    return pathname.replace(/\/+$/, '').toLowerCase();
}

function filterItemsByPortalPath(items: FeedItem[], portalUrl: string) {
    let portalPath = '';
    try {
        portalPath = normalizePathname(new URL(portalUrl).pathname);
    } catch {
        return items;
    }

    if (!portalPath || portalPath === '/') return items;

    const filtered = items.filter(item => {
        try {
            const itemPath = normalizePathname(new URL(item.link).pathname);
            return itemPath === portalPath || itemPath.startsWith(`${portalPath}/`);
        } catch {
            return false;
        }
    });

    return filtered;
}

function getBlockedTitleKeywords(value: any) {
    const configured = Array.isArray(value)
        ? value.map(item => String(item || '').trim()).filter(Boolean)
        : [];
    return configured.length ? configured : DEFAULT_BLOCKED_TITLE_KEYWORDS;
}

function findBlockedTitleKeyword(title: string, keywords: string[]) {
    const normalizedTitle = normalizeText(title);
    const titleWords = new Set(normalizedTitle.split(' ').filter(Boolean));

    for (const keyword of keywords) {
        const normalizedKeyword = normalizeText(keyword);
        if (!normalizedKeyword) continue;
        if (normalizedKeyword === 'uti') {
            if (titleWords.has('uti')) return keyword;
            continue;
        }
        if (normalizedTitle.includes(normalizedKeyword)) return keyword;
    }

    return '';
}

function asDate(value?: string) {
    if (!value) return new Date();
    const ptMonths: Record<string, string> = {
        janeiro: 'January',
        jan: 'January',
        fevereiro: 'February',
        fev: 'February',
        marco: 'March',
        março: 'March',
        mar: 'March',
        abril: 'April',
        abr: 'April',
        maio: 'May',
        mai: 'May',
        junho: 'June',
        jun: 'June',
        julho: 'July',
        jul: 'July',
        agosto: 'August',
        ago: 'August',
        setembro: 'September',
        set: 'September',
        outubro: 'October',
        out: 'October',
        novembro: 'November',
        nov: 'November',
        dezembro: 'December',
        dez: 'December',
    };
    const normalizedValue = value
        .replace(/^(seg|ter|qua|qui|sex|sab|sáb|dom),?\s*/i, '')
        .replace(/\b(janeiro|jan|fevereiro|fev|marco|março|mar|abril|abr|maio|mai|junho|jun|julho|jul|agosto|ago|setembro|set|outubro|out|novembro|nov|dezembro|dez)\b/gi, month => ptMonths[month.toLowerCase()] || month);
    const normalizedDate = new Date(normalizedValue);
    if (!Number.isNaN(normalizedDate.getTime())) return normalizedDate;
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? new Date() : date;
}

function dateFromUrl(url: string) {
    const match = url.match(/\/(20\d{2})\/(\d{2})\/(\d{2})(?:\/|$)/);
    return match ? `${match[1]}-${match[2]}-${match[3]}` : '';
}

function toDateInput(value?: string, fallbackUrl = '') {
    return asDate(value || dateFromUrl(fallbackUrl)).toISOString().split('T')[0];
}

export function getDefaultNewsConfig(rawConfig?: any): AINewsConfig {
    const authors = readDataFile<any[]>('authors.json', []);
    const categories = readDataFile<any[]>('categories.json', []);
    const firstAuthor = authors[0]?.name || authors[0]?.slug || authors[0]?.id || 'Redação JC Tocantins';
    const firstCategory = categories[0]?.slug || categories[0]?.name || 'cidades';
    const aiNews = rawConfig?.aiNews || {};
    const validAuthors = new Set(
        authors.flatMap(author => [author?.name, author?.slug, author?.id].filter(Boolean))
    );
    const configuredAuthor = aiNews.author && validAuthors.has(aiNews.author) ? aiNews.author : firstAuthor;

    return {
        enabled: Boolean(aiNews.enabled),
        feedUrl: aiNews.feedUrl || DEFAULT_FEED_URL,
        portalUrl: aiNews.portalUrl || DEFAULT_PORTAL_URL,
        author: configuredAuthor,
        category: aiNews.category || firstCategory,
        blockedTitleKeywords: getBlockedTitleKeywords(aiNews.blockedTitleKeywords),
        reporterImages: Array.isArray(aiNews.reporterImages) && aiNews.reporterImages.length
            ? aiNews.reporterImages.filter(Boolean)
            : DEFAULT_REPORTER_IMAGES,
        maxItemsPerRun: Math.min(Math.max(Number(aiNews.maxItemsPerRun) || 3, 1), 10),
        importedSources: Array.isArray(aiNews.importedSources) ? aiNews.importedSources.filter(Boolean) : [],
        importedGuids: Array.isArray(aiNews.importedGuids) ? aiNews.importedGuids.filter(Boolean) : [],
        lastRunAt: aiNews.lastRunAt || '',
    };
}

async function fetchText(url: string) {
    let res: Response;
    try {
        res = await fetch(url, {
            headers: {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36',
                'Accept': 'text/html,application/rss+xml,application/xml;q=0.9,*/*;q=0.8',
                'Accept-Language': 'pt-BR,pt;q=0.9,en;q=0.8',
            },
        });
    } catch (err: any) {
        const cause = err?.cause?.code || err?.cause?.message || err?.message || 'erro desconhecido';
        throw new Error(`Falha ao acessar ${url}: ${cause}`);
    }
    if (!res.ok) throw new Error(`Falha ao acessar ${url}: HTTP ${res.status}`);
    return res.text();
}

function parseFeed(xml: string): FeedItem[] {
    const parser = new XMLParser({
        ignoreAttributes: false,
        attributeNamePrefix: '',
        textNodeName: '#text',
        cdataPropName: '#text',
    });
    const parsed = parser.parse(xml);
    const rssItems = parsed?.rss?.channel?.item || parsed?.channel?.item || parsed?.feed?.entry || [];
    const items = Array.isArray(rssItems) ? rssItems : [rssItems];

    return items
        .map((item: any) => {
            const link = firstValue(item.link?.href ? item.link.href : item.link);
            const guid = firstValue(item.guid || item.id || link);
            return {
                title: stripHtml(firstValue(item.title)),
                link: ensureAbsoluteUrl(link),
                guid,
                pubDate: firstValue(item.pubDate || item.published || item.updated),
                description: stripHtml(firstValue(item['content:encoded'] || item.content || item.description || item.summary)),
            };
        })
        .filter((item: FeedItem) => item.title && item.link);
}

function parsePortalFallback(html: string, portalUrl: string): FeedItem[] {
    const seen = new Set<string>();
    const items: FeedItem[] = [];
    let basePath = '/';
    try {
        basePath = new URL(portalUrl).pathname.replace(/\/?$/, '/');
    } catch {
        basePath = '/';
    }
    const escapedPath = basePath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const linkRegex = new RegExp(`<a[^>]+href=["']([^"']*(?:${escapedPath}|/portal/noticias/)[^"']+)["'][^>]*>([\\s\\S]*?)<\\/a>`, 'gi');
    let match: RegExpExecArray | null;

    while ((match = linkRegex.exec(html))) {
        const link = normalizeUrl(ensureAbsoluteUrl(match[1], portalUrl));
        if (seen.has(link)) continue;
        seen.add(link);
        const text = stripHtml(match[2]);
        const titleMatch = text.match(/([A-ZÀ-Ú0-9][^.!?]{12,}?:\s*[^.!?]+|[A-ZÀ-Ú0-9][^.!?]{30,})/);
        const title = (titleMatch?.[1] || text).replace(/\s+/g, ' ').trim().slice(0, 180);
        if (title.length < 15) continue;
        items.push({ title, link, guid: link, description: text.slice(0, 260) });
        if (items.length >= 10) break;
    }

    return items;
}

async function fetchFeedItems(config: AINewsConfig) {
    try {
        const xml = await fetchText(config.feedUrl);
        const items = filterItemsByPortalPath(parseFeed(xml), config.portalUrl);
        if (items.length) return items;
    } catch {
        // Fallback abaixo.
    }

    const html = await fetchText(config.portalUrl);
    return parsePortalFallback(html, config.portalUrl);
}

function textFromHtml(html: string) {
    return decodeEntities(
        html
            .replace(/<script[\s\S]*?<\/script>/gi, ' ')
            .replace(/<style[\s\S]*?<\/style>/gi, ' ')
            .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
            .replace(/<svg[\s\S]*?<\/svg>/gi, ' ')
            .replace(/<br\s*\/?>/gi, '\n')
            .replace(/<\/(p|div|li|h1|h2|h3|h4|section|article)>/gi, '\n')
            .replace(/<li[^>]*>/gi, '\n- ')
            .replace(/<h[1-4][^>]*>/gi, '\n## ')
            .replace(/<[^>]*>/g, ' ')
    )
        .replace(/\r/g, '')
        .replace(/[ \t]+/g, ' ')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}

function getNestedArticleBody(value: any): string {
    if (!value) return '';
    if (Array.isArray(value)) {
        for (const item of value) {
            const found = getNestedArticleBody(item);
            if (found) return found;
        }
        return '';
    }
    if (typeof value !== 'object') return '';

    const type = value['@type'];
    const types = Array.isArray(type) ? type : [type];
    if (types.some((item: string) => /NewsArticle|Article|BlogPosting/i.test(String(item))) && value.articleBody) {
        return String(value.articleBody);
    }
    return getNestedArticleBody(value['@graph']);
}

function extractArticleBodyFromJsonLd(html: string) {
    const scripts = html.match(/<script[^>]+type=["']application\/ld\+json["'][^>]*>[\s\S]*?<\/script>/gi) || [];
    for (const script of scripts) {
        const raw = script
            .replace(/^<script[^>]*>/i, '')
            .replace(/<\/script>$/i, '')
            .trim();
        if (!raw) continue;
        try {
            const parsed = JSON.parse(decodeEntities(raw));
            const articleBody = getNestedArticleBody(parsed);
            if (articleBody && articleBody.length > 120) return articleBody;
        } catch {
            const bodyMatch = raw.match(/"articleBody"\s*:\s*"((?:\\.|[^"\\])*)"/);
            if (bodyMatch) {
                try {
                    const value = JSON.parse(`"${bodyMatch[1]}"`);
                    if (value && value.length > 120) return String(value);
                } catch {
                    // Continua para o proximo script.
                }
            }
        }
    }
    return '';
}

function extractConexaoToArticleText(html: string) {
    const articleBodyStart = html.search(/<div[^>]+itemprop=["']articleBody["'][^>]*>/i);
    if (articleBodyStart < 0) return '';

    const bodyTagEnd = html.indexOf('>', articleBodyStart);
    if (bodyTagEnd < 0) return '';

    const rest = html.slice(bodyTagEnd + 1);
    const endMarker = rest.search(/<!--\s*(out news|section share|section tags|section buying guides|section latest news)\b/i);
    const bodyHtml = endMarker >= 0 ? rest.slice(0, endMarker) : rest;
    const skipPattern = /^(imagem da noticia|imagem da notícia|publicidade|compartilhar|whatsapp|facebook|telegram|x)$/i;
    const stopPattern = /^(dicas de compras|veja tambem|veja também|comentarios|comentários|tags)$/i;

    const lines = textFromHtml(bodyHtml)
        .split('\n')
        .map(line => line.trim())
        .filter(Boolean);
    const selected: string[] = [];

    for (const line of lines) {
        const normalized = normalizeText(line);
        if (stopPattern.test(normalized)) break;
        if (skipPattern.test(normalized)) continue;
        selected.push(line);
    }

    const article = selected.join('\n').trim();
    return article.length > 120 ? article : '';
}

function extractArticleText(html: string, title: string, feedDescription = '') {
    const jsonLdArticle = extractArticleBodyFromJsonLd(html);
    if (jsonLdArticle) return decodeEntities(jsonLdArticle).replace(/\s+/g, ' ').trim();

    const conexaoToArticle = extractConexaoToArticleText(html);
    if (conexaoToArticle) return conexaoToArticle;

    const lines = textFromHtml(html)
        .split('\n')
        .map(line => line.trim())
        .filter(Boolean);
    const titleNorm = normalizeText(title);
    const titleWords = new Set(titleNorm.split(' ').filter(word => word.length > 3));
    const titleIndex = lines.findIndex(line => {
        const normalized = normalizeText(line);
        if (normalized.includes(titleNorm.slice(0, 45))) return true;
        const words = normalized.split(' ').filter(word => titleWords.has(word));
        return titleWords.size > 0 && words.length / titleWords.size >= 0.55;
    });

    const start = titleIndex >= 0 ? titleIndex + 1 : 0;
    const selected: string[] = [];
    const skipPattern = /^(aceitar|personalizar|politica de cookies|login|cadastro|principal|noticias|busca|categorias|receba noticias|compartilhar|velocidade de leitura|tom de voz|volume|menu|acompanhe-nos|fale com a prefeitura|ir para o conteudo)$/i;
    const stopPattern = /^(tags|tags:|dicas de compras|veja tambem|veja também|comentarios|comentários|deixe seu comentario|deixe seu comentário)$/i;

    for (const line of lines.slice(start)) {
        const normalized = normalizeText(line);
        if (/^(fonte|autor):/.test(normalized)) break;
        if (stopPattern.test(normalized)) break;
        if (skipPattern.test(normalized)) continue;
        if (/^(mai|abr|mar|fev|jan|jun|jul|ago|set|out|nov|dez)\s+\d{1,2}$/i.test(normalized)) continue;
        if (line.length < 3) continue;
        selected.push(line);
        if (selected.join('\n').length > 7000) break;
    }

    const article = selected.join('\n').trim();
    return article.length > 120 ? article : feedDescription;
}

function buildRewritePrompt(item: FeedItem, sourceText: string) {
    return `Reescreva a notícia abaixo de forma autoral para um portal brasileiro chamado JC Tocantins.

Regras obrigatórias:
- Use somente os fatos presentes no texto original.
- Não copie frases longas do original; reformule com linguagem jornalística natural.
- Mantenha datas, horários, locais, nomes e serviços importantes.
- Quando o texto original for opinativo ou analítico, transforme em matéria informativa de contexto, sem endossar opiniões.
- Atribua informações sensíveis, acusações, levantamentos e declarações à fonte original quando necessário.
- Não mencione que o texto foi reescrito por IA.
- Não inclua imagem, legenda de imagem, créditos de foto ou HTML.
- Retorne apenas um JSON válido, sem markdown e sem cercas de código, neste formato:
{"title":"título novo","description":"meta description com até 155 caracteres","content":"texto em Markdown com parágrafos e subtítulos quando fizer sentido"}

Titulo original: ${item.title}
Link original: ${item.link}

Texto original:
${sourceText}`;
}

function parseAIJson(raw: string) {
    const cleaned = raw.trim().replace(/^```(?:json)?/i, '').replace(/```$/i, '').trim();
    const jsonMatch = cleaned.match(/\{[\s\S]*\}/);
    if (!jsonMatch) throw new Error('A IA nao retornou um JSON valido.');
    const parsed = JSON.parse(jsonMatch[0]);
    if (!parsed.title || !parsed.content) throw new Error('A IA retornou dados incompletos.');
    return {
        title: String(parsed.title).trim(),
        description: String(parsed.description || parsed.title).trim().slice(0, 180),
        content: String(parsed.content).trim(),
    };
}

async function listExistingPostPaths(options: RepoOptions) {
    if (!hasRepoOptions(options)) {
        const dir = path.resolve(process.cwd(), BLOG_DIR);
        const files = await fs.readdir(dir).catch(() => []);
        return files.filter(name => name.endsWith('.md')).map(name => `${BLOG_DIR}/${name}`);
    }

    const res = await fetch(`https://api.github.com/repos/${options.owner}/${options.repo}/contents/${BLOG_DIR}`, {
        headers: {
            Authorization: `Bearer ${options.token}`,
            Accept: 'application/vnd.github+json',
        },
    });
    if (!res.ok) return [];
    const data = await res.json();
    return Array.isArray(data)
        ? data.filter((item: any) => item.type === 'file' && item.name.endsWith('.md')).map((item: any) => item.path as string)
        : [];
}

async function collectExistingSources(options: RepoOptions) {
    const paths = await listExistingPostPaths(options);
    const sources = new Set<string>();
    const guids = new Set<string>();
    const slugs = new Set(paths.map(filePath => path.basename(filePath, '.md')));

    for (const filePath of paths) {
        const markdown = await readFileFromRepo(filePath, options);
        if (!markdown) continue;
        const source = markdown.match(/^sourceUrl:\s*(?:"([^"]*)"|'([^']*)'|([^\n\r]+))/m);
        const guid = markdown.match(/^sourceGuid:\s*(?:"([^"]*)"|'([^']*)'|([^\n\r]+))/m);
        if (source) sources.add(normalizeUrl(source[1] || source[2] || source[3] || ''));
        if (guid) guids.add((guid[1] || guid[2] || guid[3] || '').trim());
    }

    return { sources, guids, slugs };
}

function chooseReporterImage(images: string[]) {
    return images[Math.floor(Math.random() * images.length)] || '';
}

async function resolveAvailableSlug(baseTitle: string, slugs: Set<string>) {
    const baseSlug = slugify(baseTitle);
    for (let index = 0; index < 50; index++) {
        const slug = index === 0 ? baseSlug : `${baseSlug}-${index + 1}`;
        if (!slugs.has(slug)) {
            slugs.add(slug);
            return slug;
        }
    }
    throw new Error(`Nao foi possivel criar slug para ${baseTitle}`);
}

function serializeNewsPost(input: {
    title: string;
    description: string;
    content: string;
    slug: string;
    image: string;
    author: string;
    category: string;
    pubDate: string;
    sourceUrl: string;
    sourceGuid: string;
    sourceSite: string;
}) {
    const noticeData = readDataFile<any>('aiEditorialNotice.json', {});
    const noticeTitle = noticeData.title || 'Aviso Editorial';
    const noticeSection = Array.isArray(noticeData.content) ? noticeData.content[0] : null;
    const noticeText = Array.isArray(noticeSection?.paragraphs)
        ? noticeSection.paragraphs.join('\n\n')
        : 'Este conteúdo foi estruturado com o auxílio de Inteligência Artificial e submetido a rigorosa curadoria, checagem de fatos e revisão final por editor humano.';
    const editorialNotice = `\n\n<strong>${noticeTitle}</strong>\n\n${noticeText}\n\n<a href="${input.sourceUrl}" target="_blank" rel="nofollow noopener noreferrer">Fonte</a>`;

    return `---\ntitle: ${yamlQuote(input.title)}\ndescription: ${yamlQuote(input.description)}\npubDate: ${yamlQuote(input.pubDate)}\nimage: ${yamlQuote(input.image)}\nimageAlt: ${yamlQuote('Repórter do JC Tocantins em pauta jornalística')}\ncategory: ${yamlQuote(input.category)}\nauthor: ${yamlQuote(input.author)}\ndraft: false\nsourceUrl: ${yamlQuote(input.sourceUrl)}\nsourceGuid: ${yamlQuote(input.sourceGuid)}\nsourceSite: ${yamlQuote(input.sourceSite)}\n---\n${input.content.trim()}${editorialNotice}\n`;
}

export async function importAINews(options: ImportOptions = {}) {
    const fullConfig = readPluginsConfig();
    const newsConfig = getDefaultNewsConfig(fullConfig);

    if (!options.force && !newsConfig.enabled) {
        return { success: true, enabled: false, generated: 0, skipped: 0, errors: [], message: 'Importacao desativada.' };
    }

    if (!newsConfig.reporterImages.length) {
        throw new Error('Cadastre pelo menos uma imagem de repórter antes de gerar notícias.');
    }

    const aiSettings = loadAISettings();
    const apiKey = resolveApiKey(aiSettings);
    if (!apiKey) {
        throw new Error('Configure uma API Key de OpenAI ou Gemini em /admin/ai antes de gerar notícias.');
    }

    const repoOptions = getRepoOptions();
    const existing = await collectExistingSources(repoOptions);
    for (const source of newsConfig.importedSources) existing.sources.add(normalizeUrl(source));
    for (const guid of newsConfig.importedGuids) existing.guids.add(guid);

    const feedItems = await fetchFeedItems(newsConfig);
    const limit = Math.min(Math.max(options.maxItems || newsConfig.maxItemsPerRun, 1), 10);
    const generated: Array<{ title: string; slug: string; sourceUrl: string }> = [];
    const skipped: Array<{ title: string; reason: string }> = [];
    const errors: Array<{ title: string; error: string }> = [];
    const importedSources = new Set(newsConfig.importedSources.map(normalizeUrl));
    const importedGuids = new Set(newsConfig.importedGuids);

    for (const item of feedItems) {
        if (generated.length >= limit) break;
        const blockedKeyword = findBlockedTitleKeyword(item.title, newsConfig.blockedTitleKeywords);
        if (blockedKeyword) {
            skipped.push({ title: item.title, reason: `título contém "${blockedKeyword}"` });
            continue;
        }

        const sourceUrl = normalizeUrl(item.link);
        const sourceGuid = item.guid || sourceUrl;

        if (existing.sources.has(sourceUrl) || existing.guids.has(sourceGuid)) {
            skipped.push({ title: item.title, reason: 'duplicada' });
            continue;
        }

        try {
            const articleHtml = await fetchText(item.link);
            const articleText = extractArticleText(articleHtml, item.title, item.description || '');
            const sourceText = (item.description || '').length > articleText.length ? item.description || '' : articleText;
            if (!sourceText || sourceText.length < 80) {
                skipped.push({ title: item.title, reason: 'texto insuficiente' });
                continue;
            }

            const aiResponse = await callAI(
                buildRewritePrompt(item, sourceText),
                aiSettings,
                apiKey,
                {
                    maxTokens: 2400,
                    responseFormat: aiSettings.provider === 'openai' ? 'json_object' : undefined,
                    systemPrompt: 'Você é um jornalista experiente do JC Tocantins. Escreva em português do Brasil, com apuração cuidadosa, texto autoral, tom informativo e sem copiar a fonte.',
                }
            );
            const rewritten = parseAIJson(aiResponse);
            const slug = await resolveAvailableSlug(rewritten.title || item.title, existing.slugs);
            const markdown = serializeNewsPost({
                title: rewritten.title,
                description: rewritten.description,
                content: rewritten.content,
                slug,
                image: chooseReporterImage(newsConfig.reporterImages),
                author: newsConfig.author,
                category: newsConfig.category,
                pubDate: toDateInput(item.pubDate, item.link),
                sourceUrl,
                sourceGuid,
                sourceSite: inferSourceSite(item.link, newsConfig.feedUrl, newsConfig.portalUrl),
            });

            const ok = await writeFileToRepo(`${BLOG_DIR}/${slug}.md`, markdown, {
                ...repoOptions,
                message: `CMS: noticia importada ${slug}`,
            });
            if (!ok) throw new Error('Falha ao salvar post no repositorio.');

            existing.sources.add(sourceUrl);
            existing.guids.add(sourceGuid);
            importedSources.add(sourceUrl);
            importedGuids.add(sourceGuid);
            generated.push({ title: rewritten.title, slug, sourceUrl });
        } catch (err: any) {
            errors.push({ title: item.title, error: err.message || 'Erro desconhecido' });
        }
    }

    const updatedConfig = {
        ...fullConfig,
        aiNews: {
            ...newsConfig,
            importedSources: Array.from(importedSources).slice(-500),
            importedGuids: Array.from(importedGuids).slice(-500),
            lastRunAt: new Date().toISOString(),
        },
    };

    await writeFileToRepo(CONFIG_PATH, JSON.stringify(updatedConfig, null, 4), {
        ...repoOptions,
        message: 'CMS: atualiza histórico de notícias importadas',
    });

    return {
        success: true,
        enabled: newsConfig.enabled,
        checked: feedItems.length,
        generated: generated.length,
        generatedPosts: generated,
        skipped: skipped.length,
        skippedItems: skipped,
        errors,
        lastRunAt: updatedConfig.aiNews.lastRunAt,
    };
}
