import { useEffect, useState } from 'react';
import { AlertCircle, CheckCircle, Image as ImageIcon, Loader2, Play, Save, Trash2, Upload, Zap } from 'lucide-react';
import { githubApi } from '../../lib/adminApi';
import { triggerToast } from '../../components/admin/CmsToaster';

type Option = {
    slug: string;
    name: string;
};

type Props = {
    authors: Option[];
    categories: Option[];
};

type AINewsConfig = {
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

const CONFIG_PATH = 'src/data/pluginsConfig.json';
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

const defaultNews = (authors: Option[], categories: Option[]): AINewsConfig => ({
    enabled: false,
    feedUrl: DEFAULT_FEED_URL,
    portalUrl: DEFAULT_PORTAL_URL,
    author: authors[0]?.name || authors[0]?.slug || 'Redação JC Tocantins',
    category: categories.find(category => category.slug === 'cidades')?.slug || categories[0]?.slug || categories[0]?.name || 'cidades',
    blockedTitleKeywords: DEFAULT_BLOCKED_TITLE_KEYWORDS,
    reporterImages: DEFAULT_REPORTER_IMAGES,
    maxItemsPerRun: 3,
    importedSources: [],
    importedGuids: [],
    lastRunAt: '',
});

function fileToBase64(file: File): Promise<string> {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || '').split(',')[1] || '');
        reader.onerror = reject;
        reader.readAsDataURL(file);
    });
}

function slugify(value: string) {
    return value
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '') || 'reporter';
}

export default function AINewsGenerator({ authors, categories }: Props) {
    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);
    const [uploading, setUploading] = useState(false);
    const [running, setRunning] = useState(false);
    const [fileSha, setFileSha] = useState('');
    const [fullConfig, setFullConfig] = useState<any>({});
    const [news, setNews] = useState<AINewsConfig>(() => defaultNews(authors, categories));
    const [result, setResult] = useState<any>(null);
    const [error, setError] = useState('');

    useEffect(() => {
        githubApi('read', CONFIG_PATH)
            .then(data => {
                const config = JSON.parse(data.content || '{}');
                const defaults = defaultNews(authors, categories);
                const merged = { ...defaults, ...(config.aiNews || {}) };
                const validAuthors = new Set(authors.flatMap(author => [author.name, author.slug].filter(Boolean)));
                if (!validAuthors.has(merged.author)) merged.author = defaults.author;
                setFullConfig(config);
                setFileSha(data.sha);
                setNews({
                    ...merged,
                    blockedTitleKeywords: Array.isArray(merged.blockedTitleKeywords) && merged.blockedTitleKeywords.length ? merged.blockedTitleKeywords : DEFAULT_BLOCKED_TITLE_KEYWORDS,
                    reporterImages: Array.isArray(merged.reporterImages) && merged.reporterImages.length ? merged.reporterImages : DEFAULT_REPORTER_IMAGES,
                    importedSources: Array.isArray(merged.importedSources) ? merged.importedSources : [],
                    importedGuids: Array.isArray(merged.importedGuids) ? merged.importedGuids : [],
                    maxItemsPerRun: Math.min(Math.max(Number(merged.maxItemsPerRun) || 3, 1), 10),
                });
            })
            .catch(err => setError(err.message || 'Erro ao carregar configuração.'))
            .finally(() => setLoading(false));
    }, [authors, categories]);

    const setField = <K extends keyof AINewsConfig>(key: K, value: AINewsConfig[K]) => {
        setNews(prev => ({ ...prev, [key]: value }));
    };

    const saveConfig = async (nextNews = news) => {
        setSaving(true);
        setError('');
        triggerToast('Salvando configuração de notícias...', 'progress', 30);
        try {
            const updated = { ...fullConfig, aiNews: nextNews };
            const response = await githubApi('write', CONFIG_PATH, {
                content: JSON.stringify(updated, null, 4),
                sha: fileSha || undefined,
                message: 'CMS: Update AI news settings',
            });
            setFullConfig(updated);
            if (response.sha) setFileSha(response.sha);
            triggerToast('Configuração de notícias salva!', 'success', 100);
        } catch (err: any) {
            setError(err.message || 'Erro ao salvar configuração.');
            triggerToast(`Erro: ${err.message}`, 'error');
        } finally {
            setSaving(false);
        }
    };

    const uploadReporterImages = async (event: React.ChangeEvent<HTMLInputElement>) => {
        const files = Array.from(event.target.files || []);
        event.target.value = '';
        if (!files.length) return;

        setUploading(true);
        setError('');
        triggerToast('Enviando imagens de repórter...', 'progress', 40);
        try {
            const uploaded: string[] = [];
            for (const file of files) {
                const ext = file.name.split('.').pop()?.toLowerCase() || 'jpg';
                const base64 = await fileToBase64(file);
                const safeName = slugify(file.name.replace(/\.[^.]+$/, ''));
                const ghPath = `public/uploads/reporters/${Date.now()}-${safeName}.${ext}`;
                await githubApi('write', ghPath, {
                    content: base64,
                    isBase64: true,
                    message: `Upload reporter ${ghPath}`,
                });
                uploaded.push(ghPath.replace('public', ''));
            }
            const nextNews = { ...news, reporterImages: [...news.reporterImages, ...uploaded] };
            setNews(nextNews);
            await saveConfig(nextNews);
            triggerToast('Imagens adicionadas!', 'success', 100);
        } catch (err: any) {
            setError(err.message || 'Erro ao enviar imagens.');
            triggerToast(`Erro: ${err.message}`, 'error');
        } finally {
            setUploading(false);
        }
    };

    const removeImage = async (image: string) => {
        const nextNews = { ...news, reporterImages: news.reporterImages.filter(item => item !== image) };
        setNews(nextNews);
        await saveConfig(nextNews);
    };

    const runNow = async () => {
        setRunning(true);
        setError('');
        setResult(null);
        triggerToast('Buscando feed e gerando notícias...', 'progress', 30);
        try {
            const res = await fetch('/api/admin/plugins/ai/import-news', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ maxItems: news.maxItemsPerRun }),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok || !data.success) throw new Error(data.error || 'Erro ao gerar notícias.');
            setResult(data);
            if (data.lastRunAt) setNews(prev => ({ ...prev, lastRunAt: data.lastRunAt }));
            if ((data.generated || 0) === 0 && data.errors?.length) {
                triggerToast(`Nenhuma notícia gerada. Veja os erros da execução.`, 'error');
            } else if ((data.generated || 0) === 0 && data.skippedItems?.length) {
                triggerToast(`Nenhuma notícia nova encontrada. Veja as ignoradas.`, 'success', 100);
            } else {
                triggerToast(`${data.generated || 0} notícia(s) gerada(s).`, 'success', 100);
            }
        } catch (err: any) {
            setError(err.message || 'Erro ao gerar notícias.');
            triggerToast(`Erro: ${err.message}`, 'error');
        } finally {
            setRunning(false);
        }
    };

    const inputClass = 'w-full bg-white border border-slate-200 rounded-xl px-4 py-3 text-sm font-medium text-slate-800 focus:outline-none focus:border-violet-500 focus:ring-2 focus:ring-violet-500/20 transition-all shadow-sm';
    const labelClass = 'block text-sm font-bold text-slate-500 uppercase tracking-wider mb-2 ml-1';

    if (loading) {
        return (
            <div className="flex flex-col items-center justify-center p-20 text-slate-400 bg-white rounded-3xl border border-slate-200">
                <Loader2 className="w-8 h-8 animate-spin mb-4 text-violet-500" />
                <p className="font-medium animate-pulse">Carregando notícias automáticas...</p>
            </div>
        );
    }

    return (
        <div className="max-w-5xl space-y-6">
            <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-6">
                <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
                    <div>
                        <h2 className="text-lg font-bold text-slate-800">Notícias automáticas do JC Tocantins</h2>
                        <p className="text-sm text-slate-500 mt-1">Importa o RSS do Conexão Tocantins, abre cada link, extrai o texto da notícia, reescreve com IA e usa imagens aleatórias do repórter.</p>
                    </div>
                    <label className="flex items-center gap-3 cursor-pointer rounded-xl border border-slate-200 bg-slate-50 px-4 py-3">
                        <input
                            type="checkbox"
                            checked={news.enabled}
                            onChange={event => setField('enabled', event.target.checked)}
                            className="rounded border-slate-300 text-violet-600 focus:ring-violet-500"
                        />
                        <span className="text-sm font-bold text-slate-700">{news.enabled ? 'Rotina ativa' : 'Rotina desativada'}</span>
                    </label>
                </div>
            </div>

            {error && (
                <div className="p-4 bg-red-50 text-red-700 border-l-4 border-red-500 text-sm font-medium rounded-r-xl flex gap-2">
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />{error}
                </div>
            )}

            <div className="grid gap-6 lg:grid-cols-[1fr_340px]">
                <div className="space-y-6">
                    <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-6">
                        <h3 className="font-bold text-slate-800 mb-4">Fonte e publicação</h3>
                        <div className="grid gap-4">
                            <div>
                                <label className={labelClass}>URL do feed RSS</label>
                                <input className={inputClass} value={news.feedUrl} onChange={event => setField('feedUrl', event.target.value)} />
                            </div>
                            <div>
                                <label className={labelClass}>Fallback da página do portal</label>
                                <input className={inputClass} value={news.portalUrl} onChange={event => setField('portalUrl', event.target.value)} />
                            </div>
                            <div className="grid gap-4 md:grid-cols-3">
                                <div>
                                    <label className={labelClass}>Autor</label>
                                    <select className={inputClass} value={news.author} onChange={event => setField('author', event.target.value)}>
                                        {authors.map(author => <option key={author.slug} value={author.name}>{author.name}</option>)}
                                    </select>
                                </div>
                                <div>
                                    <label className={labelClass}>Categoria</label>
                                    <select className={inputClass} value={news.category} onChange={event => setField('category', event.target.value)}>
                                        {categories.map(category => <option key={category.slug} value={category.slug}>{category.name}</option>)}
                                    </select>
                                </div>
                                <div>
                                    <label className={labelClass}>Máximo por execução</label>
                                    <input
                                        type="number"
                                        min={1}
                                        max={10}
                                        className={inputClass}
                                        value={news.maxItemsPerRun}
                                        onChange={event => setField('maxItemsPerRun', Math.min(Math.max(Number(event.target.value) || 1, 1), 10))}
                                    />
                                </div>
                            </div>
                            <div>
                                <label className={labelClass}>Palavras bloqueadas no título</label>
                                <textarea
                                    rows={3}
                                    className={`${inputClass} resize-none`}
                                    value={news.blockedTitleKeywords.join(', ')}
                                    onChange={event => setField('blockedTitleKeywords', event.target.value.split(',').map(item => item.trim()).filter(Boolean))}
                                />
                                <p className="mt-2 text-xs text-slate-500">Notícias com essas palavras no título serão ignoradas antes da geração.</p>
                            </div>
                        </div>
                    </div>

                    <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-6">
                        <div className="flex items-center justify-between gap-4 mb-4">
                            <div>
                                <h3 className="font-bold text-slate-800">Imagens padrão do repórter</h3>
                                <p className="text-sm text-slate-500 mt-1">A importação não usa imagens do site original nos posts gerados.</p>
                            </div>
                            <label className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-slate-900 text-white text-sm font-bold cursor-pointer hover:bg-slate-800 transition-colors">
                                {uploading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" />}
                                Enviar
                                <input type="file" accept="image/*" multiple className="hidden" onChange={uploadReporterImages} disabled={uploading} />
                            </label>
                        </div>

                        {news.reporterImages.length ? (
                            <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
                                {news.reporterImages.map(image => (
                                    <div key={image} className="relative overflow-hidden rounded-xl border border-slate-200 bg-slate-50 aspect-[4/3]">
                                        <img src={image} alt="Reporter" className="h-full w-full object-cover" />
                                        <button
                                            type="button"
                                            title="Remover imagem"
                                            onClick={() => removeImage(image)}
                                            className="absolute right-2 top-2 rounded-lg bg-white/90 p-2 text-red-500 shadow-sm hover:bg-red-50"
                                        >
                                            <Trash2 className="w-4 h-4" />
                                        </button>
                                    </div>
                                ))}
                            </div>
                        ) : (
                            <div className="rounded-xl border-2 border-dashed border-slate-200 bg-slate-50 p-10 text-center text-slate-400">
                                <ImageIcon className="w-8 h-8 mx-auto mb-2" />
                                <p className="text-sm font-medium">Envie pelo menos uma imagem para liberar a geração.</p>
                            </div>
                        )}
                    </div>
                </div>

                <div className="space-y-4">
                    <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-5">
                        <h3 className="font-bold text-slate-800 mb-4">Controle</h3>
                        <div className="space-y-3 text-sm">
                            <div className="flex justify-between gap-4">
                                <span className="text-slate-500">Status</span>
                                <span className={news.enabled ? 'font-bold text-green-600' : 'font-bold text-slate-400'}>{news.enabled ? 'Ativo' : 'Inativo'}</span>
                            </div>
                            <div className="flex justify-between gap-4">
                                <span className="text-slate-500">Imagens</span>
                                <span className="font-bold text-slate-700">{news.reporterImages.length}</span>
                            </div>
                            <div className="flex justify-between gap-4">
                                <span className="text-slate-500">Duplicadas conhecidas</span>
                                <span className="font-bold text-slate-700">{news.importedSources.length}</span>
                            </div>
                            <div>
                                <span className="text-slate-500 block mb-1">Última execução</span>
                                <span className="font-mono text-xs text-slate-600">{news.lastRunAt || 'Nunca'}</span>
                            </div>
                        </div>
                    </div>

                    <div className="grid gap-3">
                        <button
                            type="button"
                            onClick={() => saveConfig()}
                            disabled={saving}
                            className="inline-flex items-center justify-center gap-2 rounded-xl bg-violet-600 px-5 py-3 text-sm font-bold text-white shadow-sm shadow-violet-600/20 hover:bg-violet-700 disabled:opacity-50"
                        >
                            {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                            Salvar configuração
                        </button>
                        <button
                            type="button"
                            onClick={runNow}
                            disabled={running || !news.reporterImages.length}
                            className="inline-flex items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-5 py-3 text-sm font-bold text-slate-800 hover:bg-slate-50 disabled:opacity-50"
                        >
                            {running ? <Loader2 className="w-4 h-4 animate-spin" /> : <Play className="w-4 h-4" />}
                            Gerar notícias agora
                        </button>
                    </div>

                    <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800">
                        <div className="flex gap-2">
                            <Zap className="w-4 h-4 shrink-0 mt-0.5" />
                            <p>Na Vercel, o cron está configurado para 17:00 UTC, equivalente a 14:00 em America/Sao_Paulo.</p>
                        </div>
                    </div>
                </div>
            </div>

            {result && (
                <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-6">
                    <div className="flex items-center gap-2 mb-4">
                        <CheckCircle className="w-5 h-5 text-green-600" />
                        <h3 className="font-bold text-slate-800">Resultado da execução</h3>
                    </div>
                    <div className="grid gap-3 text-sm md:grid-cols-3">
                        <div className="rounded-xl bg-slate-50 p-4">
                            <span className="block text-slate-500">Geradas</span>
                            <strong className="text-2xl text-slate-900">{result.generated || 0}</strong>
                        </div>
                        <div className="rounded-xl bg-slate-50 p-4">
                            <span className="block text-slate-500">Ignoradas</span>
                            <strong className="text-2xl text-slate-900">{result.skipped || 0}</strong>
                        </div>
                        <div className="rounded-xl bg-slate-50 p-4">
                            <span className="block text-slate-500">Erros</span>
                            <strong className="text-2xl text-slate-900">{result.errors?.length || 0}</strong>
                        </div>
                    </div>
                    {!!result.generatedPosts?.length && (
                        <div className="mt-4 space-y-2">
                            {result.generatedPosts.map((post: any) => (
                                <a key={post.slug} href={`/admin/posts/edit?file=${encodeURIComponent(`src/content/blog/${post.slug}.md`)}`} className="block rounded-xl border border-slate-200 p-3 text-sm font-medium text-slate-700 hover:bg-slate-50">
                                    {post.title}
                                </a>
                            ))}
                        </div>
                    )}
                    {!!result.errors?.length && (
                        <div className="mt-4 rounded-xl border border-red-200 bg-red-50 p-4">
                            <div className="mb-3 flex items-center gap-2 text-sm font-bold text-red-700">
                                <AlertCircle className="h-4 w-4" />
                                Erros encontrados
                            </div>
                            <div className="space-y-2">
                                {result.errors.map((item: any, index: number) => (
                                    <div key={`${item.title}-${index}`} className="rounded-lg bg-white/70 p-3 text-sm text-red-700">
                                        <p className="font-semibold text-red-800">{item.title || 'Notícia'}</p>
                                        <p className="mt-1 break-words">{item.error || 'Erro desconhecido'}</p>
                                    </div>
                                ))}
                            </div>
                        </div>
                    )}
                    {!!result.skippedItems?.length && (
                        <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50 p-4">
                            <div className="mb-3 flex items-center gap-2 text-sm font-bold text-amber-800">
                                <AlertCircle className="h-4 w-4" />
                                Notícias ignoradas
                            </div>
                            <div className="space-y-2">
                                {result.skippedItems.map((item: any, index: number) => (
                                    <div key={`${item.title}-${index}`} className="rounded-lg bg-white/70 p-3 text-sm text-amber-800">
                                        <p className="font-semibold">{item.title || 'Notícia'}</p>
                                        <p className="mt-1">Motivo: {item.reason || 'ignorada'}</p>
                                    </div>
                                ))}
                            </div>
                        </div>
                    )}
                </div>
            )}
        </div>
    );
}
