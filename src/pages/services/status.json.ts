import { getCollection } from 'astro:content';
import { statusServices } from '../../lib/status-services';
import { idToSlug } from '../../lib/utils';

// Read once a minute by the status prober (ELIXIR-NO/elixir-no-status): it only
// ever checks the hosts on this list.
export async function GET() {
    const list = statusServices(await getCollection('services'))
        .map(s => ({ slug: idToSlug(s.id), website: s.data.website }))
        .sort((a, b) => a.slug.localeCompare(b.slug));

    return new Response(JSON.stringify(list), {
        headers: { 'Content-Type': 'application/json' },
    });
}
