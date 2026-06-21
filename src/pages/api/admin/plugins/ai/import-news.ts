import type { APIRoute } from 'astro';
import { validateSession } from '../../../../../lib/auth';
import { importAINews } from '../../../../../plugins/ai-generator/news-importer';

export const prerender = false;

export const POST: APIRoute = async ({ request }) => {
    const json = (data: any, status = 200) =>
        new Response(JSON.stringify(data), {
            status,
            headers: { 'Content-Type': 'application/json' },
        });

    try {
        const cookieHeader = request.headers.get('cookie') || '';
        const cookies = Object.fromEntries(
            cookieHeader.split(';').map(c => {
                const [key, ...value] = c.trim().split('=');
                return [key, decodeURIComponent(value.join('='))];
            })
        );

        if (!await validateSession(cookies['admin_session'])) {
            return json({ success: false, error: 'Nao autorizado' }, 401);
        }

        const body = await request.json().catch(() => ({}));
        const result = await importAINews({
            force: true,
            maxItems: Number(body.maxItems) || undefined,
        });

        return json(result);
    } catch (err: any) {
        return json({ success: false, error: err.message || 'Erro ao importar noticias.' }, 500);
    }
};
