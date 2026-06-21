import type { APIRoute } from 'astro';
import { importAINews } from '../../../plugins/ai-generator/news-importer';

export const prerender = false;

export const GET: APIRoute = async ({ request }) => {
    const json = (data: any, status = 200) =>
        new Response(JSON.stringify(data), {
            status,
            headers: { 'Content-Type': 'application/json' },
        });

    const cronSecret = process.env.CRON_SECRET || import.meta.env.CRON_SECRET;
    const authHeader = request.headers.get('authorization') || '';
    if (!cronSecret || authHeader !== `Bearer ${cronSecret}`) {
        return json({ success: false, message: 'Nao autorizado.' }, 401);
    }

    try {
        const result = await importAINews({ force: false });
        return json(result);
    } catch (err: any) {
        return json({ success: false, message: err.message || 'Erro ao importar noticias.' }, 500);
    }
};
